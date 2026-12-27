import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { EngineRowError } from "@server/engine-import/+lib.ts"
import { readSnapshot } from "./read-snapshot.ts"
import { ENGINE_TABLES, OLD_ENGINE_TABLES } from "./tables.ts"
import { createOldEngine, insertRow, insertSample } from "./testing/old-engine.ts"
import { RUN_ID, SAMPLE_ROWS } from "@server/engine-overview/testing/sample.ts"

const byTable = (name: string) => ENGINE_TABLES.filter((spec) => spec.source === name)

Deno.test("every table of the old file is read and mapped from a database of the old shape", async () => {
  const db = createOldEngine()
  insertSample(db)
  const snapshot = await readSnapshot(db, OLD_ENGINE_TABLES)
  expect(Object.fromEntries(snapshot.map(({ spec, rows }) => [spec.source, rows.length]))).toEqual(
    Object.fromEntries(Object.entries(SAMPLE_ROWS).map(([table, rows]) => [table, rows.length])),
  )
  const runs = snapshot.find(({ spec }) => spec.source === `runs`)!.rows
  expect(runs[0].budget_micros).toBe(19_990_000)
  expect(runs[0]).not.toHaveProperty(`budget_usd`)
  const queue = snapshot.find(({ spec }) => spec.source === `queue`)!.rows
  expect(queue[0].exclusive).toBe(true)
  db.close()
})

Deno.test("events are keyed by their SQLite rowid", async () => {
  const db = createOldEngine()
  insertSample(db)
  db.exec(`DELETE FROM events WHERE rowid = 1`)
  const [{ rows }] = await readSnapshot(db, byTable(`events`))
  expect(rows.map((row) => row.source_rowid)).toEqual([2])
  db.close()
})

Deno.test("a row that does not validate fails the read, naming its table and key", async () => {
  const db = createOldEngine()
  insertRow(db, `runs`, { ...SAMPLE_ROWS.runs[0], started_at: `not a time` })
  const read = readSnapshot(db, byTable(`runs`))
  await expect(read).rejects.toThrow(EngineRowError)
  await expect(read).rejects.toThrow(`runs row id="${RUN_ID}": started_at`)
  db.close()
})

Deno.test("a file without one of the tables fails the read", async () => {
  const db = createOldEngine()
  db.exec(`DROP TABLE meta`)
  await expect(readSnapshot(db, ENGINE_TABLES)).rejects.toThrow(`no such table: meta`)
  db.close()
})

Deno.test("the read transaction is closed after a read and after a failed one", async () => {
  const db = createOldEngine()
  insertSample(db)
  await readSnapshot(db, ENGINE_TABLES)
  expect(db.isTransaction).toBe(false)
  insertRow(db, `pushes`, { ...SAMPLE_ROWS.pushes[0], id: `not-a-uuid` })
  await expect(readSnapshot(db, byTable(`pushes`))).rejects.toThrow(EngineRowError)
  expect(db.isTransaction).toBe(false)
  db.close()
})
