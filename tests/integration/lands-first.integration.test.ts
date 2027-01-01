import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { landsFirst } from "./lands-first.ts"

/** A pool whose connections carry `name`, as each test file's pools carry its schema's. */
const pool = (name: string) =>
  postgres({
    ...buildPostgresOptions(requireDbConnection()),
    connection: { application_name: name },
    max: 3,
  })

Deno.test(`a stranger waiting for the write is not taken for the step`, async () => {
  const name = `test_${uuidV7()}`
  const sql = pool(name)
  const stranger = pool(`${name}_x`)
  let waited: Promise<unknown> | undefined
  try {
    const lock = (on: postgres.ISql) =>
      on`SELECT pg_advisory_xact_lock(hashtextextended(${name}, 0))`
    const step = async () => {
      waited = lock(stranger).execute()
      return await Promise.resolve(`never waited`)
    }
    await expect(landsFirst(sql, lock, step)).rejects.toThrow(`the step never waited for the write`)
    await waited
  } finally {
    await Promise.all([sql.end({ timeout: 5 }), stranger.end({ timeout: 5 })])
  }
})
