import { expect } from "@std/expect"
import { type MigrationDriver, runMigrations } from "@spy4x/server/db"
import { trackMigrations } from "./migration-run.ts"

const postgres = () => Object.assign(new Error(`syntax error`), { name: `PostgresError` })

/** The exit code of a run over `files`, where `failures` names the files whose apply throws. */
async function failureCode(files: string[], failures: Record<string, Error> = {}): Promise<number> {
  const apply = ({ fileName }: { fileName: string }) =>
    failures[fileName] ? Promise.reject(failures[fileName]) : Promise.resolve()
  const driver: MigrationDriver = {
    withLock: (run) => run(),
    createHistoryTable: () => Promise.resolve(),
    appliedMigrations: () => Promise.resolve([]),
    applyInTransaction: apply,
    applyWithoutTransaction: apply,
  }
  const tracked = trackMigrations(driver)
  await expect(runMigrations(tracked.driver, {
    folder: `migrations`,
    reader: {
      list: () => Promise.resolve(files),
      readText: (_folder, name) => Promise.resolve(`-- ${name}`),
    },
  })).rejects.toThrow()
  return tracked.failureCode()
}

Deno.test(`a first migration that fails in its transaction applied nothing: exit 3`, async () => {
  expect(await failureCode([`1.sql`, `2.sql`], { "1.sql": postgres() })).toBe(3)
})

Deno.test(`a failure after a migration that passed may have changed the database: exit 1`, async () => {
  expect(await failureCode([`1.sql`, `2.sql`], { "2.sql": postgres() })).toBe(1)
})

Deno.test(`a failed migration outside a transaction may have stopped halfway: exit 1`, async () => {
  const file = `1.no_transaction.sql`
  expect(await failureCode([file], { [file]: postgres() })).toBe(1)
})

Deno.test(`a connection lost during a migration leaves it unknown: exit 1`, async () => {
  expect(await failureCode([`1.sql`], { "1.sql": new Error(`CONNECTION_CLOSED`) })).toBe(1)
})
