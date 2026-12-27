import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createHostSql, directDbEnv, HOST_LOCK_POOL_MAX, listenPostgresEnv } from "./db-direct.ts"
import { postgresEnv } from "../../../libs/server/db/postgres-env.ts"

const POOLED = {
  DB_HOST: "example-pgbouncer",
  DB_PORT: "6432",
  DB_USER: "app",
  DB_PASS: "app",
  DB_NAME: "app",
}

describe("the API's direct Postgres connection", () => {
  it("goes to DB_DIRECT_HOST and DB_DIRECT_PORT instead of the pooler", () => {
    const env = directDbEnv({ ...POOLED, DB_DIRECT_HOST: "example-db", DB_DIRECT_PORT: "5433" })
    expect(env).toMatchObject({ DB_HOST: "example-db", DB_PORT: "5433", DB_NAME: "app" })
  })

  it("uses Postgres' own port when DB_DIRECT_PORT is unset", () => {
    const env = directDbEnv({ ...POOLED, DB_DIRECT_HOST: "example-db" })
    expect(env).toMatchObject({ DB_HOST: "example-db", DB_PORT: "5432" })
  })

  it("is DB_HOST and DB_PORT when no pooler stands between", () => {
    expect(directDbEnv(POOLED)).toEqual(POOLED)
  })
})

describe("the environment the API and worker connections read", () => {
  const reader = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

  it("points the LISTEN connection at DB_DIRECT_HOST and DB_DIRECT_PORT", () => {
    const env = listenPostgresEnv(
      reader({ ...POOLED, DB_DIRECT_HOST: "example-db", DB_DIRECT_PORT: "5433" }),
    )
    expect(env).toMatchObject({ DB_HOST: "example-db", DB_PORT: "5433", DB_NAME: "app" })
  })

  it("keeps the pooled connection on DB_HOST and reads every Postgres variable", () => {
    const env = postgresEnv(reader({ ...POOLED, DB_DIRECT_HOST: "example-db" }))
    expect(env).toMatchObject(POOLED)
    expect(env.DB_DIRECT_HOST).toBeUndefined()
  })
})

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
