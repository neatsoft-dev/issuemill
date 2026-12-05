/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { PushKind, type PushOutcome } from "./push.ts"
import {
  pushState,
  type PushStateNow,
  pushStatePoll,
  type PushStateStore,
  safeDetail,
  TEST_PUSH,
} from "./state.ts"
import { ACCOUNTS, envOf } from "./testing/fake-ntfy.ts"

const off = (reason: string): PushStateNow => ({
  on: false,
  host: null,
  topic: null,
  live: false,
  reason,
})

const on = (host: string, topic: string, live = false): PushStateNow => ({
  on: true,
  host,
  topic,
  live,
  reason: null,
})

Deno.test(`with no push setting the state is off, and the reason names ENGINE_NTFY_TOPIC`, () => {
  for (const accounts of [ACCOUNTS, null]) {
    expect(pushState(envOf({}), accounts)).toEqual(off(`ENGINE_NTFY_TOPIC is not set`))
  }
})

Deno.test(`an invalid ENGINE_NTFY_URL is off, and the reason names that key`, () => {
  const env = envOf({ ENGINE_NTFY_URL: `ftp://ntfy.example.org`, ENGINE_NTFY_TOPIC: `t1` })
  expect(pushState(env, ACCOUNTS)).toEqual(off(`ENGINE_NTFY_URL is invalid`))
})

Deno.test(`ENGINE_NTFY_URL with a token is on, with the URL's host and the topic, never the token`, () => {
  const env = envOf({
    ENGINE_NTFY_URL: `https://ntfy.example.org:8443/base`,
    ENGINE_NTFY_TOKEN: `tk_engine_secret`,
    ENGINE_NTFY_TOPIC: `my-topic`,
  })
  const state = pushState(env, null)
  expect(state).toEqual(on(`ntfy.example.org:8443`, `my-topic`))
  expect(JSON.stringify(state)).not.toContain(`tk_engine_secret`)
  expect(JSON.stringify(state)).not.toContain(`https://`)
})

Deno.test(`ENGINE_NTFY_URL with user:pass@ is on with the host only, no credentials`, () => {
  const env = envOf({
    ENGINE_NTFY_URL: `https://alice:hunter2@ntfy.example.org/`,
    ENGINE_NTFY_TOPIC: `my-topic`,
  })
  const state = pushState(env, ACCOUNTS)
  expect(state).toEqual(on(`ntfy.example.org`, `my-topic`))
  expect(JSON.stringify(state)).not.toContain(`hunter2`)
  expect(JSON.stringify(state)).not.toContain(`alice`)
})

Deno.test(`without ENGINE_NTFY_URL an unreadable accounts file is off with the guard's reason`, () => {
  expect(pushState(envOf({ ENGINE_NTFY_TOPIC: `engine-test` }), null)).toEqual(
    off(`the account tokens file cannot be read, so the real topic is unknown`),
  )
})

Deno.test(`the owner's real topic while not live is off with the real-topic reason`, () => {
  expect(pushState(envOf({ ENGINE_NTFY_TOPIC: `real-topic` }), ACCOUNTS)).toEqual(
    off(`ENGINE_NTFY_TOPIC is the owner's real topic, and ENGINE_PUSHES_LIVE is not true`),
  )
})

Deno.test(`another topic on the owner's server is on, with the account URL's host`, () => {
  const state = pushState(envOf({ ENGINE_NTFY_TOPIC: `engine-test` }), ACCOUNTS)
  expect(state).toEqual(on(`ntfy.example.com`, `engine-test`))
  expect(JSON.stringify(state)).not.toContain(`tk_sample`)
})

Deno.test(`ENGINE_PUSHES_LIVE=true is on and live`, () => {
  const env = envOf({ ENGINE_NTFY_TOPIC: `engine-test`, ENGINE_PUSHES_LIVE: `true` })
  expect(pushState(env, ACCOUNTS)).toEqual(on(`ntfy.example.com`, `engine-test`, true))
})

Deno.test(`a detail loses URL credentials and the token, and is cut to 500 characters`, () => {
  const text = `error sending request for url (https://alice:hunter2@ntfy.example.org/t): tk_x`
  expect(safeDetail(text, [`tk_x`])).toBe(
    `error sending request for url (https://ntfy.example.org/t): <REDACTED:TOKEN>`,
  )
  expect(safeDetail(`x`.repeat(600), [])).toHaveLength(500)
})

/** A store and sender that record every call; `fail` names the store calls that throw. */
function world(
  env: Record<string, string>,
  pending: string[] = [],
  fail: (`record` | `claim` | `finish`)[] = [],
  outcome: PushOutcome = { sent: true, detail: `sent to ENGINE_NTFY_TOPIC` },
) {
  const calls: unknown[][] = []
  const logged: string[] = []
  const at = new Date(`2026-12-05T06:00:00.000Z`)
  const store: PushStateStore = {
    record: (state, when) => {
      calls.push([`record`, state, when])
      return fail.includes(`record`) ? Promise.reject(new Error(`no table`)) : Promise.resolve()
    },
    claim: (when) => {
      calls.push([`claim`, when])
      if (fail.includes(`claim`)) return Promise.reject(new Error(`no table`))
      // Each id is handed out once, as the claim's `done_at IS NULL` guard does.
      return Promise.resolve(pending.splice(0))
    },
    finish: (id, result, when) => {
      calls.push([`finish`, id, result, when])
      return fail.includes(`finish`) ? Promise.reject(new Error(`lost`)) : Promise.resolve()
    },
  }
  const deps = {
    env: envOf(env),
    readAccounts: () => Promise.resolve(ACCOUNTS),
    store,
    send: (push: typeof TEST_PUSH) => {
      calls.push([`send`, push])
      return Promise.resolve(outcome)
    },
    now: () => at,
    log: (text: string) => logged.push(text),
  }
  return { deps, calls, logged, at }
}

const ID = `019aee5c-0000-7000-8000-000000000001`

Deno.test(`a poll records the state and, with nothing pending, sends nothing`, async () => {
  const { deps, calls, at } = world({ ENGINE_NTFY_TOPIC: `engine-test` })
  await pushStatePoll(deps)
  expect(calls).toEqual([[`record`, on(`ntfy.example.com`, `engine-test`), at], [`claim`, at]])
})

Deno.test(`a pending request is sent once as a test push, and its outcome recorded`, async () => {
  const { deps, calls, at } = world({ ENGINE_NTFY_TOPIC: `engine-test` }, [ID])
  await pushStatePoll(deps)
  await pushStatePoll(deps)
  expect(TEST_PUSH.kind).toBe(PushKind.Test)
  expect(calls.filter(([name]) => name === `send`)).toEqual([[`send`, TEST_PUSH]])
  expect(calls.filter(([name]) => name === `finish`)).toEqual([
    [`finish`, ID, { sent: true, detail: `sent to ENGINE_NTFY_TOPIC` }, at],
  ])
})

Deno.test(`a request while pushes are off records the guard's reason as not sent`, async () => {
  const reason = `ENGINE_NTFY_TOPIC is not set`
  const { deps, calls, at } = world({}, [ID], [], { sent: false, detail: reason })
  await pushStatePoll(deps)
  expect(calls).toContainEqual([`record`, off(reason), at])
  expect(calls).toContainEqual([`finish`, ID, { sent: false, detail: reason }, at])
})

Deno.test(`an outcome's detail is recorded without the token`, async () => {
  const env = {
    ENGINE_NTFY_URL: `https://ntfy.example.org`,
    ENGINE_NTFY_TOKEN: `tk_engine_secret`,
    ENGINE_NTFY_TOPIC: `engine-test`,
  }
  const { deps, calls } = world(env, [ID], [], {
    sent: false,
    detail: `the push failed: bad header tk_engine_secret`,
  })
  await pushStatePoll(deps)
  expect(JSON.stringify(calls)).not.toContain(`tk_engine_secret`)
})

Deno.test(`a failed state write is logged, and the poll still sends what is pending`, async () => {
  const { deps, calls, logged } = world({ ENGINE_NTFY_TOPIC: `engine-test` }, [ID], [`record`])
  await pushStatePoll(deps)
  expect(logged).toEqual([`dispatcher: push state not recorded: no table`])
  expect(calls.some(([name]) => name === `send`)).toBe(true)
})

Deno.test(`a failed claim is logged and sends nothing`, async () => {
  const { deps, calls, logged } = world({ ENGINE_NTFY_TOPIC: `engine-test` }, [ID], [`claim`])
  await pushStatePoll(deps)
  expect(logged).toEqual([`dispatcher: test pushes not read: no table`])
  expect(calls.some(([name]) => name === `send`)).toBe(false)
})

Deno.test(`a failed outcome write is logged and the poll ends without throwing`, async () => {
  const { deps, logged } = world({ ENGINE_NTFY_TOPIC: `engine-test` }, [ID], [`finish`])
  await pushStatePoll(deps)
  expect(logged).toEqual([`dispatcher: test push ${ID} outcome not recorded: lost`])
})

Deno.test(`an accounts file that cannot be read is the guard's off state, not a failure`, async () => {
  const { deps, calls, logged, at } = world({ ENGINE_NTFY_TOPIC: `engine-test` })
  deps.readAccounts = () => Promise.reject(new Error(`EACCES`))
  await pushStatePoll(deps)
  expect(calls[0]).toEqual([
    `record`,
    off(`the account tokens file cannot be read, so the real topic is unknown`),
    at,
  ])
  expect(logged).toEqual([])
})
