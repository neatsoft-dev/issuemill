/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { accountValues, pushesLive, pushTarget } from "./settings.ts"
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

Deno.test(`pushes are live only when ENGINE_PUSHES_LIVE is true`, () => {
  expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: `true` }))).toBe(true)
  expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: ` true ` }))).toBe(true)
  for (const value of [undefined, ``, `false`, `TRUE`, `1`, `yes`]) {
    expect(pushesLive(envOf({ ENGINE_PUSHES_LIVE: value }))).toBe(false)
  }
})
