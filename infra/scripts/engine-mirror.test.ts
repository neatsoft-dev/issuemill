import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { mirrorEngine } from "../../libs/server/engine-mirror/mirror.ts"
import {
  createOldEngine,
  insertSample,
} from "../../libs/server/engine-mirror/testing/old-engine.ts"
import { engineSqlitePath, main, mirrorCheckouts, openEngineSqlite, pass } from "./engine-mirror.ts"

/** A Postgres stand-in that accepts every statement and holds nothing. */
function emptyPostgres(): postgres.Sql {
  const answer = (rows: unknown[]) => Promise.resolve(Object.assign(rows, { count: 0 }))
  const tx = Object.assign(() => answer([]), {
    unsafe: (query: string) => answer(query.startsWith(`SELECT count`) ? [{ count: 0 }] : []),
  })
  return { begin: (body: (tx: unknown) => unknown) => body(tx) } as unknown as postgres.Sql
}

/** The SHA-256 of each file, in hex, so a changed byte shows as a short difference. */
async function digests(paths: string[]): Promise<string[]> {
  return await Promise.all(paths.map(async (path) => {
    const hash = await crypto.subtle.digest(`SHA-256`, await Deno.readFile(path))
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, `0`)).join(``)
  }))
}

/** A file like the old engine's: WAL mode, with a writer still holding it open. */
async function withOldEngineFile(body: (path: string) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir()
  const path = `${dir}/runs.sqlite`
  const writer = createOldEngine(path)
  try {
    writer.exec(`PRAGMA journal_mode = WAL`)
    insertSample(writer)
    await body(path)
  } finally {
    writer.close()
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test("the entry point opens the old file so that SQLite refuses a write", async () => {
  await withOldEngineFile(async (path) => {
    const db = openEngineSqlite(path)
    try {
      expect(() => db.exec(`DELETE FROM meta`)).toThrow(`attempt to write a readonly database`)
    } finally {
      db.close()
    }
  })
})

Deno.test("a pass leaves the old file and its write-ahead log byte for byte as they were", async () => {
  await withOldEngineFile(async (path) => {
    const files = [path, `${path}-wal`]
    const before = await digests(files)
    const db = openEngineSqlite(path)
    try {
      const result = await mirrorEngine(db, emptyPostgres())
      expect(result.error).toBeUndefined()
      expect(result.output.find((line) => line.table === `runs`)?.source).toBe(1)
    } finally {
      db.close()
    }
    expect(await digests(files)).toEqual(before)
  })
})

Deno.test("a missing ENGINE_SQLITE_PATH is an error, never a guessed file", () => {
  expect(() => engineSqlitePath({ get: () => undefined })).toThrow(
    `Missing environment variable: ENGINE_SQLITE_PATH`,
  )
  expect(engineSqlitePath({ get: () => `/srv/runs.sqlite` })).toBe(`/srv/runs.sqlite`)
})

/** A Postgres stand-in that fails the test if anything reaches it. */
const untouchedPostgres = new Proxy({}, {
  get: () => {
    throw new Error(`Postgres was reached`)
  },
}) as postgres.Sql

Deno.test("without ENGINE_CODE_ROOT the checkouts are skipped and the last list stays", async () => {
  const env = { get: (name: string) => name === `ENGINE_CODE_ROOT` ? undefined : `x` }
  expect(await mirrorCheckouts(env, untouchedPostgres)).toBe(true)
})

Deno.test("a code root that does not exist fails the checkouts and writes nothing", async () => {
  const dir = await Deno.makeTempDir()
  try {
    const env = { get: (name: string) => name === `ENGINE_CODE_ROOT` ? `${dir}/gone` : undefined }
    expect(await mirrorCheckouts(env, untouchedPostgres)).toBe(false)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

/** A Postgres stand-in that keeps the values of every statement in `values` and holds nothing. */
function recordingPostgres(values: unknown[][]): postgres.Sql {
  const tx = Object.assign((_query: TemplateStringsArray, ...args: unknown[]) => {
    values.push(args)
    return Promise.resolve(Object.assign([], { count: 0 }))
  }, { array: (items: unknown[]) => items })
  return { begin: (body: (tx: unknown) => unknown) => body(tx) } as unknown as postgres.Sql
}

Deno.test("an installation with no old engine file skips the copy, records the checkouts and exits with 0", async () => {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.mkdir(`${dir}/code/shop/.git`, { recursive: true })
    await Deno.writeTextFile(
      `${dir}/code/shop/.git/config`,
      `[remote "origin"]\n\turl = git@github.com:acme/shop.git\n`,
    )
    const settings: Record<string, string> = {
      ENGINE_SQLITE_PATH: `${dir}/runs.sqlite`,
      ENGINE_CODE_ROOT: `${dir}/code`,
    }
    const values: unknown[][] = []
    expect(await pass({ get: (name) => settings[name] }, recordingPostgres(values))).toBe(0)
    expect(values.flat()).toContainEqual([`shop`])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("an installation that names no old engine file skips the copy, records the checkouts and exits with 0", async () => {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.mkdir(`${dir}/code/shop/.git`, { recursive: true })
    await Deno.writeTextFile(
      `${dir}/code/shop/.git/config`,
      `[remote "origin"]\n\turl = git@github.com:acme/shop.git\n`,
    )
    // Unset, and empty as infra/envs/.env.example leaves it.
    for (const path of [undefined, ` `]) {
      const settings: Record<string, string | undefined> = {
        ENGINE_SQLITE_PATH: path,
        ENGINE_CODE_ROOT: `${dir}/code`,
      }
      const values: unknown[][] = []
      expect(await pass({ get: (name) => settings[name] }, recordingPostgres(values))).toBe(0)
      expect(values.flat()).toContainEqual([`shop`])
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("a run without DB_HOST exits with 1", async () => {
  expect(await main({ get: () => undefined })).toBe(1)
})
