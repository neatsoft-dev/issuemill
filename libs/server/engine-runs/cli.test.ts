import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type CliDeps, main } from "./cli.ts"
import { runView } from "./lifecycle.ts"
import { RUN } from "./testing/sample.ts"
import { RunMode } from "@domain/engine"

/** Deps that fail the test when anything but `readBrief` is touched. */
function untouched(reads: string[] = []): CliDeps {
  const deps = new Proxy({} as CliDeps, {
    get(_, name) {
      if (name === `readBrief`) {
        return (source: string) => {
          reads.push(source)
          return Promise.resolve(new TextEncoder().encode(`Brief.`))
        }
      }
      if (name === `then`) return undefined
      throw new Error(`touched ${String(name)}`)
    },
  })
  return deps
}

Deno.test(`a run prints its mode as read, write, lead or plan`, () => {
  const printed = [RunMode.Read, RunMode.Write, RunMode.Lead, RunMode.Plan]
    .map((mode) => runView({ ...RUN, mode }).mode)
  expect(printed).toEqual([`read`, `write`, `lead`, `plan`])
})

Deno.test(`a bad command or argument exits 2 with the usage and runs nothing`, async () => {
  const cases = [
    [],
    [`launch`],
    [`start`, `--mode`, `lead`],
    [`stop`],
    [`stop`, RUN.id, `--all`],
    [`wait`, RUN.id, `--timeout`, `forever`],
    [`status`, `nope`],
    [`finish`, RUN.id, `--name`],
    [`supervise`, RUN.id, `--now`],
    [`supervise`, RUN.id, `--no-tools`, `--tools`, `none`],
    [`stop`, RUN.id, `--no-tools`],
  ]
  for (const args of cases) {
    const outcome = await main(args, untouched())
    expect(outcome.code).toBe(2)
    expect(outcome.body.success).toBe(false)
    if (!outcome.body.success) expect(outcome.body.error).toContain(`start --mode read|write`)
  }
})

Deno.test(`start reads the brief only once its flags are valid`, async () => {
  const reads: string[] = []
  await main([`start`, `--mode`, `read`, `--brief`, `/tmp/b.md`], untouched(reads))
  expect(reads).toEqual([])
})

Deno.test(`supervise takes a bare --no-tools after its run id and runs`, async () => {
  const outcome = await main([`supervise`, RUN.id, `--no-tools`], untouched())
  expect(outcome).toEqual({ code: 1, body: { success: false, error: `touched sql` } })
})

Deno.test(`a failure while a command runs exits 1 with the reason`, async () => {
  const outcome = await main([`status`, RUN.id], untouched())
  expect(outcome).toEqual({ code: 1, body: { success: false, error: `touched sql` } })
})

Deno.test(`#1782 a projectless start needs an explicit account before reading a brief`, async () => {
  const outcome = await main([
    `start`,
    `--mode`,
    `read`,
    `--model`,
    `haiku`,
    `--cwd`,
    `/work`,
    `--brief`,
    `-`,
  ], untouched())
  expect(outcome.code).toBe(2)
  if (!outcome.body.success) expect(outcome.body.error).toContain(`--account`)
})

Deno.test(`start rejects --no-tools with write mode or --allow before reading a brief`, async () => {
  const reads: string[] = []
  for (
    const [extra, expected] of [
      [[`--mode`, `write`, `--no-tools`], `--no-tools needs --mode read`],
      [[`--mode`, `read`, `--no-tools`, `--allow`, `WebFetch`], `--no-tools takes no --allow`],
    ] as const
  ) {
    const outcome = await main(
      [
        `start`,
        `--account`,
        `team`,
        `--model`,
        `haiku`,
        `--cwd`,
        `/work`,
        `--brief`,
        `-`,
        ...extra,
      ],
      untouched(reads),
    )
    expect(outcome.code).toBe(2)
    if (!outcome.body.success) expect(outcome.body.error).toContain(expected)
  }
  expect(reads).toEqual([])
})
