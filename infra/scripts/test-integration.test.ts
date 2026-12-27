import { expect } from "@std/expect"
import { integrationArgs, READS } from "./test-integration.ts"
import { runsAll } from "./test.ts"

const BASE = [
  `test`,
  `--no-prompt`,
  `-E`,
  `-N`,
  `--allow-run=sh,deno`,
  `--allow-write=/tmp`,
  `-R=./libs/server/db/migrations,./libs/server/db/schema.sql,./libs/server/blog/seed-posts`,
]
const FILE = `tests/integration/notes.integration.test.ts`
const RELATED = [`--related=libs/server/notes/note-changes.ts`]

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
