import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createHostSql, HOST_LOCK_POOL_MAX } from "./host-sql.ts"

const POOLED = {
  DB_HOST: "example-pgbouncer",
  DB_PORT: "6432",
  DB_USER: "app",
  DB_PASS: "app",
  DB_NAME: "app",
}

describe("a host process's Postgres pool", () => {
  const reader = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

  it("holds one connection, so each host process counts once against max_connections", async () => {
    // postgres.js connects on the first query, so this opens no connection.
    const sql = createHostSql(reader(POOLED))!
    expect(sql.options.max).toBe(1)
    await sql.end()
  })

  it("holds two connections for a pass that keeps a session lock on a reserved one", async () => {
    const sql = createHostSql(reader(POOLED), HOST_LOCK_POOL_MAX)!
    expect(sql.options.max).toBe(2)
    await sql.end()
  })

  it("is undefined without DB_HOST", () => {
    expect(createHostSql(reader({}))).toBeUndefined()
  })
})
