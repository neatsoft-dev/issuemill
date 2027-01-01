/**
 * The one {@link EngineDeps} the tests build from: a new required member gets its default here,
 * so no test that does not use it changes.
 *
 * @module
 */
import type postgres from "postgres"
import type { EngineDeps } from "../lifecycle.ts"
import { fakeFiles } from "./fake-files.ts"
import { fakeRunner } from "./fake-runner.ts"

/**
 * The engine over fakes on `sql`, with `over` in place of the defaults: it runs no `claude`, sends
 * no push, logs nothing, settles nothing, and its clock stands at 2026-11-12 10:00 UTC.
 */
export function fakeEngineDeps(sql: postgres.Sql, over: Partial<EngineDeps> = {}): EngineDeps {
  return {
    accountFiles: {
      readFrom: () => Promise.resolve(null),
      list: () => Promise.resolve([]),
      size: () => Promise.resolve(null),
    },
    binDir: `/repo/infra/bin`,
    bootedAt: () => Promise.resolve(null),
    docker: () => Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` }),
    engineEnv: {},
    projectDirections: () => Promise.resolve(``),
    env: { get: () => undefined },
    exec: () => Promise.reject(new Error(`no claude in these tests`)),
    files: fakeFiles(),
    harness: () => Promise.resolve(null),
    log: () => {},
    now: () => new Date(`2026-11-12T10:00:00.000Z`),
    push: () => Promise.reject(new Error(`no push in these tests`)),
    runner: fakeRunner(),
    runsDir: `/state/runs`,
    self: [`/usr/bin/deno`, `run`, `engine-run.ts`],
    settle: () => Promise.resolve(),
    shuttingDown: () => Promise.resolve(false),
    signIn: () => Promise.resolve({ signIn: `fake-token` }),
    sleep: () => Promise.resolve(),
    sql,
    ...over,
  }
}
