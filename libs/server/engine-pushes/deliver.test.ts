/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { deliver, type DeliverDeps } from "./deliver.ts"
import { HELD_BACK, NTFY_MAX_BYTES, PushKind } from "./push.ts"
import { ACCOUNTS, envOf, type FakeNtfy, fakeNtfy } from "./testing/fake-ntfy.ts"

const PUSH = { kind: PushKind.Urgent, title: `seed: alert`, body: `CI is red` }

function deps(
  env: Record<string, string | undefined>,
  ntfy: FakeNtfy,
  accounts: string | null = ACCOUNTS,
) {
  const scanned: string[] = []
  const d: DeliverDeps = {
    env: envOf(env),
    readAccounts: () =>
      accounts === null ? Promise.reject(new Error(`EACCES`)) : Promise.resolve(accounts),
    scan: (text) => {
      scanned.push(text)
      return Promise.resolve(true)
    },
    fetch: ntfy.fetch,
    sleep: () => Promise.resolve(),
  }
  return { deps: d, scanned }
}

Deno.test(`no request reaches the owner's real topic while pushes are not live`, async () => {
  const ntfy = fakeNtfy()
  const settings: [Record<string, string | undefined>, string | null][] = [
    [{ ENGINE_NTFY_TOPIC: `real-topic` }, ACCOUNTS],
    [{ ENGINE_NTFY_TOPIC: `Real-Topic`, ENGINE_PUSHES_LIVE: `false` }, ACCOUNTS],
    [{ ENGINE_NTFY_TOPIC: `real-topic`, ENGINE_PUSHES_LIVE: `TRUE` }, ACCOUNTS],
    [{ ENGINE_NTFY_TOPIC: `real-topic` }, null],
    [{ ENGINE_NTFY_TOPIC: `engine-test` }, null],
    [{ ENGINE_NTFY_TOPIC: `engine-test` }, `NTFY_URL=https://ntfy.example.com`],
    [{}, ACCOUNTS],
  ]
  for (const [env, accounts] of settings) {
    const w = deps(env, ntfy, accounts)
    expect((await deliver(w.deps, PUSH)).sent).toBe(false)
    expect(w.scanned).toEqual([])
  }
  expect(ntfy.taken).toEqual([])
})

Deno.test(`with ENGINE_NTFY_URL and no account tokens file, the push goes to that server with its token`, async () => {
  const ntfy = fakeNtfy()
  const auth: (string | null)[] = []
  const w = deps(
    {
      ENGINE_NTFY_URL: `https://own.example.org`,
      ENGINE_NTFY_TOKEN: `tk_own`,
      ENGINE_NTFY_TOPIC: `mine`,
    },
    ntfy,
    null,
  )
  w.deps.fetch = (input, init) => {
    auth.push(new Request(input, init).headers.get(`Authorization`))
    return ntfy.fetch(input, init)
  }
  expect((await deliver(w.deps, PUSH)).sent).toBe(true)
  expect(ntfy.taken.map((taken) => taken.url)).toEqual([`https://own.example.org/mine`])
  expect(auth).toEqual([`Bearer tk_own`])
})

Deno.test(`a push goes to the engine's test topic with the owner's token and its priority`, async () => {
  const ntfy = fakeNtfy()
  const w = deps({ ENGINE_NTFY_TOPIC: `engine-test` }, ntfy)
  expect(await deliver(w.deps, PUSH)).toEqual({
    sent: true,
    title: `seed: alert`,
    live: false,
    heldBack: false,
  })
  expect(ntfy.taken).toEqual([{
    url: `https://ntfy.example.com/engine-test`,
    title: `seed: alert`,
    priority: `5`,
    body: `CI is red`,
  }])
  expect(w.scanned).toEqual([`seed: alert\nCI is red`])
  await deliver(w.deps, { ...PUSH, kind: PushKind.Good })
  await deliver(w.deps, { ...PUSH, kind: PushKind.Ask })
  expect(ntfy.taken.map((taken) => taken.priority)).toEqual([`5`, `3`, `3`])
})

Deno.test(`with ENGINE_PUSHES_LIVE=true the real topic is used`, async () => {
  const ntfy = fakeNtfy()
  const w = deps({ ENGINE_NTFY_TOPIC: `real-topic`, ENGINE_PUSHES_LIVE: `true` }, ntfy)
  expect(await deliver(w.deps, PUSH)).toMatchObject({ sent: true, live: true })
  expect(ntfy.taken.map((taken) => taken.url)).toEqual([`https://ntfy.example.com/real-topic`])
})

Deno.test(`a flagged text is replaced by the held-back push`, async () => {
  const ntfy = fakeNtfy()
  const w = deps({ ENGINE_NTFY_TOPIC: `engine-test` }, ntfy)
  w.deps.scan = () => Promise.resolve(false)
  expect(await deliver(w.deps, PUSH)).toMatchObject({
    sent: true,
    heldBack: true,
    title: HELD_BACK.title,
  })
  expect(ntfy.taken[0]).toMatchObject({ title: HELD_BACK.title, body: HELD_BACK.body })
  w.deps.scan = () => Promise.reject(new Error(`scan broke`))
  await deliver(w.deps, PUSH)
  expect(ntfy.taken[1].body).toBe(HELD_BACK.body)
})

Deno.test(`a non-ASCII title is header-safe, and a long body is cut to ntfy's size`, async () => {
  const ntfy = fakeNtfy()
  const w = deps({ ENGINE_NTFY_TOPIC: `engine-test` }, ntfy)
  await deliver(w.deps, { kind: PushKind.Good, title: `Café ☕`, body: `é`.repeat(NTFY_MAX_BYTES) })
  expect(ntfy.taken[0].title).toMatch(/^[\x20-\x7e]+$/)
  expect(new TextEncoder().encode(ntfy.taken[0].body).length).toBe(NTFY_MAX_BYTES)
})

Deno.test(`a push ntfy refuses is reported, never thrown`, async () => {
  const ntfy = fakeNtfy()
  ntfy.status = 403
  const w = deps({ ENGINE_NTFY_TOPIC: `engine-test` }, ntfy)
  expect(await deliver(w.deps, PUSH)).toEqual({
    sent: false,
    reason: `the push failed: http_error 403`,
  })
  w.deps.fetch = () => Promise.reject(new TypeError(`connection refused`))
  expect(await deliver(w.deps, PUSH)).toEqual({
    sent: false,
    reason: `the push failed: network_error`,
  })
})
