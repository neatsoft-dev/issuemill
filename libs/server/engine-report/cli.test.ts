/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { NTFY_MAX_BYTES, type Push, PushKind } from "@server/engine-pushes/push.ts"
import { envOf } from "@server/engine-pushes/testing/fake-ntfy.ts"
import { DIGEST_TITLE, main, type ReportCliDeps, SHADOW_SKIP } from "./cli.ts"
import { FULL, NOW, QUIET, RUNS } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

interface World {
  deps: ReportCliDeps
  reads: { since: Date; now: Date }[]
  pushes: Push[]
}

function world(env: Record<string, string | undefined> = {}, facts = FULL): World {
  const reads: World[`reads`] = []
  const pushes: Push[] = []
  const { obstacles, ...rest } = facts
  return {
    reads,
    pushes,
    deps: {
      now: () => NOW,
      read: (since, now) => {
        reads.push({ since, now })
        return Promise.resolve({ ...rest, since })
      },
      obstacles: () => Promise.resolve(obstacles),
      env: envOf(env),
      push: (push) => {
        pushes.push(push)
        return Promise.resolve({ sent: true, detail: `sent to the live topic` })
      },
    },
  }
}

Deno.test(`the report of the last 24 hours is printed by default`, async () => {
  const w = world({}, QUIET)
  const outcome = await main([], w.deps)
  expect(w.reads).toEqual([{ since: new Date(NOW.getTime() - 86_400_000), now: NOW }])
  expect(outcome).toEqual({
    code: 0,
    text: QUIET_TEXT.replace(`2026-11-11 21:00`, `2026-11-11 03:00`),
  })
})

Deno.test(`--since sets the window`, async () => {
  const w = world()
  expect(await main([`--since`, `6h`], w.deps)).toEqual({ code: 0, text: FULL_TEXT })
  expect(w.reads[0].since).toEqual(new Date(NOW.getTime() - 6 * 3_600_000))
})

Deno.test(`--ntfy before the handover pushes nothing and says it was skipped`, async () => {
  for (const env of [{}, { ENGINE_PUSHES_LIVE: `false` }, { ENGINE_PUSHES_LIVE: `yes` }]) {
    const w = world(env)
    const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
    expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\n${SHADOW_SKIP}` })
    expect(w.pushes).toEqual([])
  }
})

Deno.test(`--ntfy when live pushes the report as a digest, cut to a push's size`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  const outcome = await main([`--ntfy`, `--since`, `6h`], w.deps)
  expect(outcome).toEqual({ code: 0, text: `${FULL_TEXT}\n\nPush: sent to the live topic.` })
  expect(w.pushes).toEqual([{ kind: PushKind.Digest, title: DIGEST_TITLE, body: FULL_TEXT }])

  const long = world({ ENGINE_PUSHES_LIVE: `true` }, {
    ...FULL,
    runs: Array.from({ length: 40 }, (_, n) => ({ ...RUNS[1], id: `run-${n}` })),
  })
  await main([`--ntfy`, `--since`, `2h`], long.deps)
  const body = long.pushes[0].body
  expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(NTFY_MAX_BYTES)
  expect(body).toMatch(/\d+ items left out\. All of them: deno task engine:report --since 2h$/)
})

Deno.test(`a push that was not sent leaves the report's exit code 0 and says why`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.push = () => Promise.resolve({ sent: false, detail: `ENGINE_NTFY_TOPIC is not set` })
  const outcome = await main([`--since`, `6h`, `--ntfy`], w.deps)
  expect(outcome).toEqual({
    code: 0,
    text: `${FULL_TEXT}\n\nPush not sent: ENGINE_NTFY_TOPIC is not set.`,
  })
})

Deno.test(`a bad argument exits with 2 and reads nothing`, async () => {
  const cases: [string[], string][] = [
    [[`--since`, `soon`], `not a duration: soon`],
    [[`--since`, `0`], `a duration is 1 second to 7 days`],
    [[`--since`, `8d`], `a duration is 1 second to 7 days`],
    [[`--since`], `--since needs a duration`],
    [[`--since`, `1h`, `--since`, `2h`], `--since is given twice`],
    [[`--ntfy`, `--ntfy`], `--ntfy is given twice`],
    [[`--push`], `unknown argument --push`],
    [[`24h`], `unknown argument 24h`],
  ]
  for (const [args, error] of cases) {
    const w = world()
    const outcome = await main(args, w.deps)
    expect(outcome.code).toBe(2)
    expect(outcome.text).toContain(error)
    expect(outcome.text).toContain(`usage: engine:report`)
    expect(w.reads).toEqual([])
  }
})

Deno.test(`a failed read exits with 1 and pushes nothing`, async () => {
  const w = world({ ENGINE_PUSHES_LIVE: `true` })
  w.deps.read = () => Promise.reject(new Error(`engine_runs rows are unreadable`))
  expect(await main([`--ntfy`], w.deps)).toEqual({
    code: 1,
    text: `the report could not be read: engine_runs rows are unreadable`,
  })
  expect(w.pushes).toEqual([])
})

Deno.test(`the memory checkout's state reaches the report's obstacles`, async () => {
  const w = world({}, QUIET)
  w.deps.memory = () => Promise.resolve({ dirty: 2, behind: 0 })
  const outcome = await main([], w.deps)
  expect(outcome.text).toContain(
    `- the memory checkout ~/sync/code/ai-memory has 2 uncommitted changes`,
  )
})
