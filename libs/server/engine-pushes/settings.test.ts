import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { accountValues, ntfyHost, pushesLive, pushTarget } from "./settings.ts"
import { ACCOUNTS, envOf } from "./testing/fake-ntfy.ts"

Deno.test(`only the three ntfy lines of the account tokens file are read, unquoted`, () => {
  const text = `GITHUB_TOKEN=x\nexport NTFY_URL="https://n.example.com"\nNTFY_TOPIC='t' \n` +
    `NTFY_TOKEN=\nNTFY_PASSWORD=secret\n`
  expect(accountValues(text)).toEqual({ NTFY_URL: `https://n.example.com`, NTFY_TOPIC: `t` })
})

Deno.test(`the engine's test topic gets the owner's server and token, not live`, () => {
  expect(pushTarget(envOf({ ENGINE_NTFY_TOPIC: `engine-test` }), ACCOUNTS)).toEqual({
    ok: true,
    target: {
      baseUrl: `https://ntfy.example.com`,
      token: `tk_sample`,
      topic: `engine-test`,
      live: false,
    },
  })
})

Deno.test(`while pushes are not live the real topic is refused, in any case`, () => {
  for (const topic of [`real-topic`, `REAL-topic`]) {
    for (const live of [{}, { ENGINE_PUSHES_LIVE: `false` }]) {
      const result = pushTarget(envOf({ ENGINE_NTFY_TOPIC: topic, ...live }), ACCOUNTS)
      expect(result).toEqual({
        ok: false,
        reason: `ENGINE_NTFY_TOPIC is the owner's real topic, and ENGINE_PUSHES_LIVE is not true`,
      })
    }
  }
})

Deno.test(`ENGINE_PUSHES_LIVE=true lets the real topic through`, () => {
  const result = pushTarget(
    envOf({ ENGINE_NTFY_TOPIC: `real-topic`, ENGINE_PUSHES_LIVE: `true` }),
    ACCOUNTS,
  )
  expect(result.ok && result.target).toMatchObject({ topic: `real-topic`, live: true })
})

Deno.test(`a push goes nowhere when the guard cannot prove the topic is safe`, () => {
  const engine = envOf({ ENGINE_NTFY_TOPIC: `engine-test` })
  const cases: [ReturnType<typeof envOf>, string | null, string][] = [
    [envOf({}), ACCOUNTS, `ENGINE_NTFY_TOPIC is not set`],
    [envOf({ ENGINE_NTFY_TOPIC: `  ` }), ACCOUNTS, `ENGINE_NTFY_TOPIC is not set`],
    [engine, null, `the account tokens file cannot be read, so the real topic is unknown`],
    [engine, `NTFY_URL=https://n.example.com`, `the account tokens file lacks a valid NTFY_TOPIC`],
    [engine, `NTFY_TOPIC=real`, `the account tokens file lacks a valid NTFY_URL`],
    [envOf({ ENGINE_NTFY_TOPIC: `a/b` }), ACCOUNTS, `ENGINE_NTFY_TOPIC is invalid`],
    [
      envOf({ ENGINE_NTFY_TOPIC: `engine-test`, ENGINE_PUSHES_LIVE: `yes` }),
      ACCOUNTS,
      `ENGINE_PUSHES_LIVE is invalid`,
    ],
  ]
  for (const [env, accounts, reason] of cases) {
    expect(pushTarget(env, accounts)).toEqual({ ok: false, reason })
  }
})

Deno.test(`a refusal never repeats a setting's value`, () => {
  const result = pushTarget(
    envOf({ ENGINE_NTFY_TOPIC: `engine-test` }),
    `NTFY_URL=https://n.example.com\nNTFY_TOPIC=real\nNTFY_TOKEN=tk secret with spaces`,
  )
  expect(result).toEqual({ ok: false, reason: `the account tokens file lacks a valid NTFY_TOKEN` })
})

const OWN = { ENGINE_NTFY_URL: `https://own.example.org`, ENGINE_NTFY_TOPIC: `mine` }
const OWN_TARGET = { baseUrl: `https://own.example.org`, topic: `mine`, live: false }

Deno.test(`ENGINE_NTFY_URL without ENGINE_NTFY_TOPIC sends nothing`, () => {
  for (const accounts of [ACCOUNTS, null]) {
    expect(pushTarget(envOf({ ENGINE_NTFY_URL: OWN.ENGINE_NTFY_URL }), accounts)).toEqual({
      ok: false,
      reason: `ENGINE_NTFY_TOPIC is not set`,
    })
  }
})

Deno.test(`an invalid ENGINE_NTFY_URL or ENGINE_NTFY_TOKEN is refused by its name alone`, () => {
  const cases: [Record<string, string>, string][] = [
    [{ ...OWN, ENGINE_NTFY_URL: `ftp://secret-host.example.org` }, `ENGINE_NTFY_URL`],
    [{ ...OWN, ENGINE_NTFY_URL: `own.example.org` }, `ENGINE_NTFY_URL`],
    [{ ...OWN, ENGINE_NTFY_TOKEN: `tk secret with spaces` }, `ENGINE_NTFY_TOKEN`],
  ]
  for (const [env, name] of cases) {
    for (const accounts of [ACCOUNTS, null]) {
      expect(pushTarget(envOf(env), accounts)).toEqual({ ok: false, reason: `${name} is invalid` })
    }
  }
})

Deno.test(`with ENGINE_NTFY_URL and no account tokens file, the push goes to that server`, () => {
  expect(pushTarget(envOf(OWN), null)).toEqual({ ok: true, target: OWN_TARGET })
  expect(pushTarget(envOf({ ...OWN, ENGINE_NTFY_TOKEN: `tk_own` }), null)).toEqual({
    ok: true,
    target: { ...OWN_TARGET, token: `tk_own` },
  })
})

Deno.test(`with ENGINE_NTFY_URL, an account tokens file without a valid real topic does not block`, () => {
  for (const accounts of [``, `NTFY_URL=https://ntfy.example.com`, `NTFY_TOPIC=a/b`]) {
    expect(pushTarget(envOf(OWN), accounts)).toEqual({ ok: true, target: OWN_TARGET })
  }
})

Deno.test(`ENGINE_NTFY_URL wins over the account's server and token`, () => {
  expect(pushTarget(envOf(OWN), ACCOUNTS)).toEqual({ ok: true, target: OWN_TARGET })
})

Deno.test(`with ENGINE_NTFY_URL the owner's real topic is still refused while not live`, () => {
  for (const topic of [`real-topic`, `REAL-topic`]) {
    expect(pushTarget(envOf({ ...OWN, ENGINE_NTFY_TOPIC: topic }), ACCOUNTS)).toEqual({
      ok: false,
      reason: `ENGINE_NTFY_TOPIC is the owner's real topic, and ENGINE_PUSHES_LIVE is not true`,
    })
  }
})

Deno.test(`with ENGINE_NTFY_URL, ENGINE_PUSHES_LIVE=true lets the real topic through`, () => {
  const env = envOf({ ...OWN, ENGINE_NTFY_TOPIC: `real-topic`, ENGINE_PUSHES_LIVE: `true` })
  expect(pushTarget(env, ACCOUNTS)).toEqual({
    ok: true,
    target: { ...OWN_TARGET, topic: `real-topic`, live: true },
  })
})

Deno.test(`the dispatcher's extra host is that of a valid ENGINE_NTFY_URL, and only one host`, () => {
  const cases: [string | undefined, string | null][] = [
    [`https://ntfy.example.org/`, `ntfy.example.org`],
    [`http://127.0.0.1:8080`, `127.0.0.1:8080`],
    [`https://NTFY.example.org:443`, `ntfy.example.org`],
    [undefined, null],
    [`ntfy.example.org`, null],
    [`https://a.example.org,b.example.org`, null],
  ]
  for (const [url, host] of cases) {
    expect(ntfyHost(envOf({ ENGINE_NTFY_URL: url }), null)).toBe(host)
  }
})

Deno.test(`without ENGINE_NTFY_URL the dispatcher's extra host is that of the account tokens file's NTFY_URL, as pushTarget sends there`, () => {
  expect(ntfyHost(envOf({}), `NTFY_URL='https://ntfy.example.net:8443'\n`))
    .toBe(`ntfy.example.net:8443`)
  expect(ntfyHost(envOf({}), `NTFY_URL=https://a.example.net,b.example.net\n`)).toBe(null)
  expect(ntfyHost(envOf({}), null)).toBe(null)
  // An invalid ENGINE_NTFY_URL refuses every push, so it never falls back to the file.
  expect(ntfyHost(envOf({ ENGINE_NTFY_URL: `nope` }), `NTFY_URL=https://ntfy.example.net\n`))
    .toBe(null)
})

Deno.test(`pushes are live only when ENGINE_PUSHES_LIVE is true`, () => {
  expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: `true` }))).toBe(true)
  expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: ` true ` }))).toBe(true)
  for (const value of [undefined, ``, `false`, `TRUE`, `1`, `yes`]) {
    expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: value }))).toBe(false)
  }
})
