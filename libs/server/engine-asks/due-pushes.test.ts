import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { envOf } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { pushDueAsks } from "./due-pushes.ts"

Deno.test(`a claim the database refuses is one log line, not a throw`, async () => {
  const logged: string[] = []
  await pushDueAsks({
    sql: (() => {
      throw new Error(`the database is gone`)
    }) as unknown as postgres.Sql,
    push: () => Promise.reject(new Error(`a push was sent`)),
    env: envOf({ ENGINE_NTFY_TOPIC: `engine-test`, ENGINE_NTFY_URL: `https://ntfy.example.com` }),
    readAccounts: () => Promise.reject(new Error(`no file`)),
    now: () => new Date(`2026-11-12T03:00:00.000Z`),
    log: (line) => logged.push(line),
  })
  expect(logged).toEqual([`dispatcher: due decision pushes not read: the database is gone`])
})
