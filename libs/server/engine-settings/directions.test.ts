import { expect } from "@std/expect"
import { projectDirections } from "./directions.ts"

const commit = `d`.repeat(40)
const index = [
  `directions/README.md:repos: acme/*`,
  `directions/shop.md:repos: acme/shop, team/site`,
  `directions/clients/group.md:repos: Acme/*`,
  `directions/unrelated.md:repos: acme/tools, shop/*`,
].map((line) => `${commit}:${line}`).join(`\n`)

Deno.test(`only exact or owner-wide directions from one revision reach the assigned project`, async () => {
  const shown: string[] = []
  const git = (args: string[]) => {
    const word = args[0]
    if (word === `show`) shown.push(args[1])
    const stdout = word === `grep` ? index : word === `rev-parse` ? commit : args[1]
    return Promise.resolve({ success: true, stdout, code: 0, stderr: `` })
  }
  const text = await projectDirections(`ACME/Shop`, git)
  expect(shown).toEqual([
    `${commit}:directions/shop.md`,
    `${commit}:directions/clients/group.md`,
  ])
  expect(text).toContain(`directions/shop.md`)
  expect(text).toContain(`directions/clients/group.md`)
  expect(await projectDirections(`elsewhere/shop`, git)).toBe(``)
  expect(shown).toHaveLength(2)
})

const commands = [
  [`fetch`, `-q`, `origin`, `main`],
  [`rev-parse`, `origin/main`],
  [`grep`, `^repos:`, commit, `--`, `directions/`],
  [`show`, `${commit}:directions/shop.md`],
  [`show`, `${commit}:directions/clients/group.md`],
]
const outputs = [``, `${commit}\n`, index, `private shop`, `private group`]

for (const step of [0, 1, 2, 4]) {
  const operation = commands[step][0]
  for (const failure of [`rejection`, `error result`]) {
    for (const persistent of [false, true]) {
      const outcome = persistent ? `refuses launch safely` : `recovers both directions`
      Deno.test(`${operation} ${failure} retries only that command once and ${outcome}`, async () => {
        const calls: string[][] = []
        let position = 0
        const git = (args: string[]) => {
          calls.push([...args])
          if (position === step && (persistent || calls.length === step + 1)) {
            if (failure === `rejection`) return Promise.reject(new Error(`private diagnostic`))
            return Promise.resolve({
              success: false,
              code: 1,
              stderr: `private diagnostic`,
              stdout: `private`,
            })
          }
          return Promise.resolve({
            success: true,
            code: 0,
            stderr: ``,
            stdout: outputs[position++],
          })
        }
        const result = projectDirections(`acme/shop`, git)
        if (persistent) {
          await expect(result).rejects.toThrow(
            new RegExp(`^Could not read the project direction: git ${operation} failed$`),
          )
        } else {
          expect(await result).toBe(`private shop\n\nprivate group`)
        }
        const expected = commands.slice(0, persistent ? step + 1 : commands.length)
        expected.splice(step, 0, commands[step])
        expect(calls).toEqual(expected)
      })
    }
  }
}

Deno.test(`grep exit 1 without diagnostics needs no retry`, async () => {
  const calls: string[][] = []
  const result = await projectDirections(`acme/shop`, (args) => {
    calls.push(args)
    const success = args[0] !== `grep`
    return Promise.resolve({ success, code: success ? 0 : 1, stderr: ``, stdout: commit })
  })
  expect(result).toBe(``)
  expect(calls).toEqual(commands.slice(0, 3))
})

Deno.test(`invalid repos header refuses launch without retry or private details`, async () => {
  const calls: string[][] = []
  const result = projectDirections(`acme/shop`, (args) => {
    calls.push(args)
    const stdout = args[0] === `grep` ? `${commit}:directions/private.md:repos: invalid` : commit
    return Promise.resolve({ success: true, code: 0, stderr: ``, stdout })
  })
  await expect(result).rejects.toThrow(
    /^Could not read the project direction: invalid repos header$/,
  )
  expect(calls).toEqual(commands.slice(0, 3))
})
