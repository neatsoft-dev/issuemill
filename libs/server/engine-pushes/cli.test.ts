import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { main, pushArgs, type PushCliDeps } from "./cli.ts"
import { NTFY_MAX_BYTES, type Push, PushKind } from "./push.ts"
import { envOf } from "./testing/fake-ntfy.ts"

const RUN_ID = `0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`

function world(env: Record<string, string> = {}, stdin = ``) {
  const sent: { push: Push; runId: string | null }[] = []
  const deps: PushCliDeps = {
    env: envOf(env),
    push: (push, runId) => {
      sent.push({ push, runId })
      return Promise.resolve({ sent: true, detail: `sent to ENGINE_NTFY_TOPIC` })
    },
    readStdin: (max) => {
      const bytes = new TextEncoder().encode(stdin)
      return bytes.length > max
        ? Promise.reject(new Error(`more than ${max} bytes`))
        : Promise.resolve(bytes)
    },
  }
  return { deps, sent }
}

Deno.test(`#1612: missing, repeated, conflicting or unknown push kinds exit 2 without sending`, async () => {
  const w = world()
  for (const flags of [[], [`--good`, `--good`], [`--notice`, `--urgent`], [`--now`]]) {
    const outcome = await main([...flags, `--title`, `Report`, `body`], w.deps)
    expect(outcome.code).toBe(2)
    expect(w.sent).toEqual([])
  }
})

for (
  const [flag, kind] of [
    [`--good`, PushKind.Good],
    [`--urgent`, PushKind.Urgent],
    [`--notice`, PushKind.Notice],
  ] as const
) {
  Deno.test(`${flag} sends the selected kind about the current run`, async () => {
    const w = world({ ENGINE_RUN_ID: RUN_ID.toUpperCase() })
    expect(await main([flag, `--title`, `Report`, `body`], w.deps)).toEqual({
      code: 0,
      body: { success: true, output: `sent to ENGINE_NTFY_TOPIC` },
    })
    expect(w.sent).toEqual([{ push: { kind, title: `Report`, body: `body` }, runId: RUN_ID }])
  })
}

Deno.test(`the body comes from stdin for -, and a run id that is not one is ignored`, async () => {
  const w = world({ ENGINE_RUN_ID: `not-a-run` }, `line one\nline two`)
  expect((await main([`--good`, `--title`, `Report`, `-`], w.deps)).code).toBe(0)
  expect(w.sent).toEqual([{
    push: { kind: PushKind.Good, title: `Report`, body: `line one\nline two` },
    runId: null,
  }])
})

Deno.test(`bad arguments exit 2 and send nothing`, async () => {
  const w = world({}, ` \n`)
  const bad = [
    [],
    [`body`],
    [`--title`],
    [`--title`, ` `, `body`],
    [`--title`, `a\nb`, `body`],
    [`--title`, `x`.repeat(201), `body`],
    [`--title`, `t`],
    [`--title`, `t`, `one`, `two`],
    [`--title`, `t`, `--now`, `body`],
    [`--title`, `t`, `-`],
    [`--title`, `t`, `é`.repeat(NTFY_MAX_BYTES)],
  ]
  for (const args of bad) {
    const outcome = await main([`--good`, ...args], w.deps)
    expect(outcome.code).toBe(2)
    expect(outcome.body.success).toBe(false)
  }
  const big = world({}, `x`.repeat(NTFY_MAX_BYTES + 1))
  expect((await main([`--good`, `--title`, `t`, `-`], big.deps)).code).toBe(2)
  expect([...w.sent, ...big.sent]).toEqual([])
})

Deno.test(`the title value and the body after -- are literal even when they name kinds`, async () => {
  const w = world()
  await main([`--title`, `--good`, `--notice`, `--`, `--urgent`], w.deps)
  expect(w.sent).toEqual([{
    push: { title: `--good`, kind: PushKind.Notice, body: `--urgent` },
    runId: null,
  }])
  expect(() => pushArgs([`--title`, `t`, `--now`, `--`, `body`])).toThrow(`unknown flag --now`)
})

Deno.test(`a push that was not sent exits 1 with the reason`, async () => {
  const w = world()
  w.deps.push = () => Promise.resolve({ sent: false, detail: `ENGINE_NTFY_TOPIC is not set` })
  expect(await main([`--good`, `--title`, `t`, `b`], w.deps)).toEqual({
    code: 1,
    body: { success: false, error: `ENGINE_NTFY_TOPIC is not set` },
  })
})
