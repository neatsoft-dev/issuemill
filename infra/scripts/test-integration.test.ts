import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import { integrationArgs, READS, runIntegration } from "./test-integration.ts"
import { runsAll } from "./test.ts"

const BASE = [
  `test`,
  `--no-prompt`,
  `-E`,
  `-N`,
  `--allow-run=sh,deno`,
  `--allow-write=/tmp`,
  `-R=./libs/server/db/migrations,./libs/server/engine-lessons/retro-brief.md,./infra/backup/end-access.sql,./libs/server/blog/seed-posts`,
]
const FILE = `tests/integration/notes.integration.test.ts`
const RELATED = [`--related=libs/server/notes/note-changes.ts`]

const suite = Array.from({ length: 237 }, (_, i) => `tests/integration/${i}.test.ts`)
const inventory = async () => [`tests/unit/example.test.ts`, ...suite]
const result = (code: number, output = ``) => ({
  success: !code,
  code,
  output,
  timeoutOutput: undefined,
})
const RAN_TWO =
  `running 1 test from ./tests/integration/0.test.ts\nrunning 2 tests from ./tests/integration/1.test.ts`

Deno.test("a sharded related run keeps one invocation and reports the shard instead of skipped files", async () => {
  for (
    const [flags, expected] of [
      [[`--shard=1/3`], `1/3`],
      [[`--shard`, `2/3`], `2/3`],
      [[`--shard=1/3`, `--shard=3/3`], `3/3`],
    ] as const
  ) {
    const lines: string[] = []
    const calls: string[][] = []
    using _log = stub(console, `log`, (line) => void lines.push(line))
    const code = await runIntegration(
      [...flags],
      RELATED,
      inventory,
      async (command, mode) => {
        expect(mode).toBe(`related`)
        calls.push(command)
        return result(0, RAN_TWO)
      },
    )
    expect(code).toBe(0)
    expect(calls).toEqual([integrationArgs([...flags], RELATED)])
    expect(lines).toEqual([`test:integration: 2 of 237 test files ran (shard ${expected})`])
  }
})

Deno.test("a sharded full run keeps one invocation without the 50-file batch loop or filesLine", async () => {
  const lines: string[] = []
  const calls: string[][] = []
  using _log = stub(console, `log`, (line) => void lines.push(line))
  const code = await runIntegration(
    [`--parallel`, `--no-check`, `--shard=1/3`],
    [],
    inventory,
    async (command, mode) => {
      expect(mode).toBe(`integration`)
      calls.push(command)
      return result(0, RAN_TWO)
    },
  )
  expect(code).toBe(0)
  expect(calls).toEqual([integrationArgs([`--parallel`, `--no-check`, `--shard=1/3`])])
  expect(lines).toEqual([])
})

Deno.test("a sharded dry run prints no summary line", async () => {
  const lines: string[] = []
  using _log = stub(console, `log`, (line) => void lines.push(line))
  const code = await runIntegration(
    [`--shard=1/3`, `--no-run`],
    RELATED,
    inventory,
    async () => result(0, RAN_TWO),
  )
  expect(code).toBe(0)
  expect(lines).toEqual([])
})

Deno.test("an unsharded related run and malformed or empty --shard values keep the filesLine summary", async () => {
  for (const flags of [[], [`--shard=`], [`--shard`]]) {
    const lines: string[] = []
    using _log = stub(console, `log`, (line) => void lines.push(line))
    const code = await runIntegration(
      flags,
      RELATED,
      inventory,
      async () => result(0, RAN_TWO),
    )
    expect(code).toBe(0)
    expect(lines).toEqual([
      `test:integration: 2 of 237 test files ran; 235 skipped, their imports reach no change`,
    ])
  }
})

Deno.test("a full integration run gives each 50 files a fresh deadline in sequence", async () => {
  for (const flags of [[], [`--parallel`, `--no-check`]]) {
    const groups: string[][] = []
    const lines: string[] = []
    using _log = stub(console, `log`, (line) => void lines.push(line))
    let running = false
    const code = await runIntegration(flags, [], inventory, async (args, mode) => {
      expect(mode).toBe(`integration`)
      expect(running).toBe(false)
      running = true
      await Promise.resolve()
      groups.push(args.slice(BASE.length + flags.length))
      expect(args.slice(0, BASE.length + flags.length)).toEqual([...BASE, ...flags])
      running = false
      return result(0)
    })
    expect(code).toBe(0)
    expect(groups.map((group) => group.length)).toEqual([50, 50, 50, 50, 37])
    expect(groups.flat()).toEqual(suite)
    expect(lines.at(-1)).toContain(`5 groups passed, 0 failed`)
  }
})

Deno.test("a failed or timed out group names its files and later success cannot hide it", async () => {
  for (const failure of [1, 137]) {
    const errors: string[] = []
    using _error = stub(console, `error`, (line) => void errors.push(line))
    let calls = 0
    const code = await runIntegration(
      [],
      [],
      inventory,
      async () => result(++calls === 2 ? failure : 0),
    )
    expect(code).toBe(failure)
    expect(calls).toBe(5)
    for (const file of suite.slice(50, 100)) expect(errors.join(`\n`)).toContain(file)
    expect(errors.at(-1)).toContain(`4 groups passed, 1 failed`)
  }
})

Deno.test("an empty integration inventory fails before running unrelated tests", async () => {
  await expect(runIntegration([], [], async () => [`unit.test.ts`], async () => result(0)))
    .rejects.toThrow(/tests\/integration/)
})

Deno.test("focused runs, dry runs and single reports keep one invocation", async () => {
  for (
    const args of [
      [FILE],
      [`tests/integration`],
      [`--no-run`],
      [`--filter`, `held`],
      [`--reporter=tap`],
      [`--junit-path=report.xml`],
      [],
    ]
  ) {
    const related = args.length ? [] : RELATED
    const calls: string[][] = []
    const code = await runIntegration(args, related, inventory, async (command, mode) => {
      expect(mode).toBe(related.length ? `related` : `integration`)
      calls.push(command)
      return result(1)
    })
    expect(code).toBe(1)
    expect(calls).toEqual([integrationArgs(args, related)])
  }
})

Deno.test("runs the whole integration folder when given no arguments", () => {
  expect(integrationArgs([])).toEqual([...BASE, `tests/integration`])
})

Deno.test("runs only the path it is given", () => {
  expect(integrationArgs([FILE])).toEqual([...BASE, FILE])
})

Deno.test("passes a flag alone to deno test and still runs the whole folder", () => {
  expect(integrationArgs([`--parallel`])).toEqual([...BASE, `--parallel`, `tests/integration`])
})

Deno.test("passes a flag through and runs only the path given with it", () => {
  expect(integrationArgs([FILE, `--filter=x`])).toEqual([...BASE, `--filter=x`, FILE])
})

Deno.test("passes a filter's separate value to deno test, not as a path", () => {
  expect(integrationArgs([FILE, `--filter`, `held`])).toEqual([...BASE, `--filter`, `held`, FILE])
  expect(integrationArgs([`--filter`, `held`])).toEqual([
    ...BASE,
    `--filter`,
    `held`,
    `tests/integration`,
  ])
})

Deno.test("limits the folder to the files a change reaches, never a path it is given", () => {
  expect(integrationArgs([], RELATED)).toEqual([...BASE, ...RELATED, `tests/integration`])
  expect(integrationArgs([FILE], RELATED)).toEqual([...BASE, FILE])
})

Deno.test("runs every integration test when a file they read from disk changes", () => {
  for (const path of READS) expect(runsAll(path)).toBe(true)
})

Deno.test("runs every integration test when a file of the account shim's run changes", () => {
  for (
    const path of [
      `infra/bin/claude-as`,
      `infra/scripts/account-shim.sh`,
      `infra/scripts/engine-db-env.sh`,
      `tests/engine-systemd/checkout.sh`,
    ]
  ) expect(runsAll(path)).toBe(true)
})

Deno.test("runs every integration test when a database or rollback script changes", () => {
  for (
    const path of [
      `infra/scripts/db-schema.ts`,
      `infra/scripts/db-migrate.ts`,
      `infra/scripts/migration-run.ts`,
      `infra/scripts/rollback-newsletter.sh`,
    ]
  ) expect(runsAll(path)).toBe(true)
})
