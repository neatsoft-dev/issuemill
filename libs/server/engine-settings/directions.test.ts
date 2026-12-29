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

Deno.test(`a private direction read failure refuses launch without exposing git output`, async () => {
  const git = (args: string[]) =>
    Promise.resolve({
      success: args[0] !== `show`,
      stdout: args[0] === `grep` ? index : commit,
      stderr: `private`,
      code: args[0] === `show` ? 128 : 0,
    })
  await expect(projectDirections(`acme/shop`, git)).rejects.toThrow(
    `Could not read the project direction`,
  )
})
