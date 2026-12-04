/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { GOOD_PER_DAY } from "@server/engine-pushes/push.ts"
import { DIGEST_TITLE } from "@server/engine-report/cli.ts"
import { type EndedRun, type OldPush, pushesSection, type PushInputs } from "./pushes.ts"

const DAY = `2026-11-16`
const at = (time: string, day = DAY) => new Date(`${day}T${time}:00.000Z`)

const old = (time: string, kind: string, title: string, over: Partial<OldPush> = {}): OldPush => ({
  at: at(time),
  kind,
  title,
  runId: null,
  runName: null,
  ...over,
})

const DIGEST = old(`02:00`, `digest`, DIGEST_TITLE)

const ended = (id: string, endedAt: Date, result: Record<string, unknown>, name = `tick`) =>
  ({
    id,
    name,
    costMicros: 1_500_000,
    result,
    endedAt,
  }) satisfies EndedRun

const inputs = (over: Partial<PushInputs> = {}): PushInputs => ({
  day: DAY,
  old: [DIGEST],
  runs: [],
  over: [],
  asks: [],
  alerts: [],
  ...over,
})

const differences = (input: PushInputs) =>
  pushesSection(input).lines.map((line) => [line.only, line.title, line.explained, line.cause])

Deno.test(`an empty day still owes the digest: the new side's digest is unexplained`, () => {
  const section = pushesSection(inputs({ old: [] }))
  expect(section.clean).toBe(false)
  expect(differences(inputs({ old: [] }))).toEqual([
    [`new`, DIGEST_TITLE, false, `the old engine did not send it`],
  ])
  expect(section.kinds).toEqual([
    { kind: `urgent`, old: 0, new: 0 },
    { kind: `good`, old: 0, new: 0 },
    { kind: `ask`, old: 0, new: 0 },
    { kind: `digest`, old: 0, new: 1 },
  ])
})

Deno.test(`pushes with the same kind and title match whatever their times`, () => {
  const run = ended(`r1`, at(`10:00`), { alert: `CI red`, injection: `x`, good_news: `merged` })
  const input = inputs({
    old: [
      DIGEST,
      old(`10:30`, `urgent`, `tick: injection reported`, { runId: `r1`, runName: `tick` }),
      old(`10:01`, `urgent`, `tick: alert`, { runId: `r1`, runName: `tick` }),
      old(`23:00`, `good`, `tick: good news`, { runId: `r1`, runName: `tick` }),
    ],
    runs: [run],
  })
  const section = pushesSection(input)
  expect([section.clean, section.matched, section.lines]).toEqual([true, 4, []])
  expect(section.kinds.find((kind) => kind.kind === `urgent`)).toEqual({
    kind: `urgent`,
    old: 2,
    new: 2,
  })
})

Deno.test(`the over-$100 event and a decision ask are pushes of the new side`, () => {
  const input = inputs({
    over: [{ at: at(`04:00`), runId: `r1`, runName: `retro` }],
    asks: [{ at: at(`05:00`), project: `seed`, runId: null }],
  })
  expect(differences(input)).toEqual([
    [`new`, `retro: over $100`, false, `the old engine did not send it`],
    [`new`, `seed: decision needed`, false, `the old engine did not send it`],
  ])
  const both = {
    ...input,
    old: [
      DIGEST,
      old(`04:01`, `urgent`, `retro: over $100`),
      old(`05:00`, `ask`, `seed: decision needed`),
    ],
  }
  expect(pushesSection(both).clean).toBe(true)
})

Deno.test(`an old decision-needed push that names a run is a rule's push, not the run's own`, () => {
  const input = inputs({
    old: [DIGEST, old(`10:00`, `ask`, `seed: decision needed`, { runId: `r1`, runName: `tick` })],
  })
  expect(differences(input)).toEqual([
    [`old`, `seed: decision needed`, false, `the new engine would not have sent it`],
  ])
})

Deno.test(`an unmatched push near an edge is explained by its partner just across it`, () => {
  const input = inputs({
    old: [DIGEST, old(`23:55`, `urgent`, `tick: alert`, { runId: `r1`, runName: `tick` })],
    runs: [ended(`r1`, at(`00:03`, `2026-11-17`), { alert: `CI red` })],
  })
  expect(differences(input)).toEqual([
    [`old`, `tick: alert`, true, `its partner lies just across the window's edge`],
  ])
  const start = inputs({
    old: [DIGEST, old(`23:58`, `urgent`, `tick: alert`, { at: at(`23:58`, `2026-11-15`) })],
    runs: [ended(`r1`, at(`00:04`), { alert: `CI red` })],
  })
  expect(differences(start)).toEqual([
    [`new`, `tick: alert`, true, `its partner lies just across the window's edge`],
  ])
  // Past the margin, or more than 10 minutes inside the window, the partner does not count.
  const far = inputs({
    old: [DIGEST, old(`23:45`, `urgent`, `tick: alert`, { runId: `r1`, runName: `tick` })],
    runs: [ended(`r1`, at(`00:03`, `2026-11-17`), { alert: `CI red` })],
  })
  expect(differences(far).map(([, , explained]) => explained)).toEqual([false])
})

Deno.test(`an old push from a rule the new engine lacks is unexplained and names the rule`, () => {
  const titles = [
    `Background lead paused`,
    `ringmaster: nothing the lead can start`,
    `Background lead: nothing to start`,
    `Milestone done: Shop 6: Launch`,
    `antonshubin.com: milestone "Shop 6: Launch" stuck on spy4x/seed#1`,
    `Background lead: gh failed in plan`,
  ]
  const input = inputs({
    old: [
      DIGEST,
      ...titles.map((title, i) =>
        old(`1${i}:00`, `urgent`, title, { runId: `r1`, runName: `tick` })
      ),
    ],
  })
  expect(differences(input).map(([, , explained, cause]) => [explained, cause])).toEqual([
    [false, `the new engine has no pause after failed ticks push`],
    [false, `the new engine has no idle-project hold push`],
    [false, `the new engine has no empty-queue push`],
    [false, `the new engine has no milestone-done push`],
    [false, `the new engine has no milestone-stuck push`],
    [false, `the new engine has no gh-failure push`],
  ])
})

Deno.test(`an old push of a run under its own title is explained; a rule's title is not`, () => {
  const input = inputs({
    old: [
      DIGEST,
      old(`08:00`, `good`, `Decided: ship v2`, { runId: `r1`, runName: `tick` }),
      old(`09:00`, `urgent`, `tick: alert`, { runId: `r1`, runName: `tick` }),
      old(`10:00`, `urgent`, `Something odd`),
    ],
  })
  expect(differences(input)).toEqual([
    [
      `old`,
      `Decided: ship v2`,
      true,
      `a run's own push; engine:push sends it once runs move to the new engine`,
    ],
    [`old`, `tick: alert`, false, `the new engine would not have sent it`],
    [`old`, `Something odd`, false, `the new engine would not have sent it`],
  ])
})

Deno.test(`good news is capped per engine day, counting runs that ended before the UTC day`, () => {
  // 2026-11-15 17:00Z starts the engine day (Asia/Ho_Chi_Minh) that holds 2026-11-16 00:00Z.
  const before = Array.from(
    { length: GOOD_PER_DAY },
    (_, i) => ended(`b${i}`, at(`2${i}:00`, `2026-11-15`), { good_news: `yes` }),
  )
  const input = inputs({
    runs: [
      ...before,
      ended(`r1`, at(`03:00`), { good_news: `yes` }),
      ended(`r2`, at(`18:00`), { good_news: `yes` }),
    ],
  })
  // r1 is capped; r2 ended in the next engine day, which starts at 17:00Z.
  expect(differences(input).map(([only, title]) => [only, title])).toEqual([
    [`new`, `tick: good news`],
  ])
  expect(pushesSection(input).kinds.find((kind) => kind.kind === `good`)?.new).toBe(1)
})

Deno.test(`an old red-main push matches the new engine's alert for that streak`, () => {
  const section = pushesSection(inputs({
    old: [DIGEST, old(`05:00`, `urgent`, `Red main: spy4x/seed`)],
    alerts: [{ at: at(`05:07`), repo: `spy4x/seed` }],
  }))
  expect([section.clean, section.matched, section.lines]).toEqual([true, 2, []])
})

Deno.test(`an old red-main push with no alert of the new engine is unexplained`, () => {
  const input = inputs({ old: [DIGEST, old(`05:00`, `urgent`, `Red main: spy4x/seed`)] })
  expect(differences(input)).toEqual([
    [`old`, `Red main: spy4x/seed`, false, `the new engine would not have sent it`],
  ])
})

Deno.test(`an alert of the new engine with no old red-main push is unexplained`, () => {
  const input = inputs({ alerts: [{ at: at(`05:07`), repo: `spy4x/seed` }] })
  expect(differences(input)).toEqual([
    [`new`, `Red main: spy4x/seed`, false, `the old engine did not send it`],
  ])
})

Deno.test(`an alert for another repository does not match the old red-main push`, () => {
  const input = inputs({
    old: [DIGEST, old(`05:00`, `urgent`, `Red main: spy4x/seed`)],
    alerts: [{ at: at(`05:07`), repo: `acme/shop` }],
  })
  expect(differences(input).map(([only, title]) => [only, title])).toEqual([
    [`old`, `Red main: spy4x/seed`],
    [`new`, `Red main: acme/shop`],
  ])
})

Deno.test(`an alert just past midnight explains the old red-main push just before it`, () => {
  const input = inputs({
    old: [DIGEST, old(`23:58`, `urgent`, `Red main: spy4x/seed`)],
    alerts: [{ at: at(`00:03`, `2026-11-17`), repo: `spy4x/seed` }],
  })
  expect(differences(input)).toEqual([
    [`old`, `Red main: spy4x/seed`, true, `its partner lies just across the window's edge`],
  ])
})

Deno.test(`new good news is explained when the old engine had sent its day's cap before it`, () => {
  const manual = Array.from(
    { length: GOOD_PER_DAY },
    (_, i) => old(`2${i}:00`, `good`, `Decided: ${i}`, { at: at(`2${i}:00`, `2026-11-15`) }),
  )
  const input = inputs({
    old: [DIGEST, ...manual],
    runs: [ended(`r1`, at(`03:00`), { good_news: `yes` })],
  })
  expect(differences(input)).toEqual([
    [
      `new`,
      `tick: good news`,
      true,
      `the old engine had sent ${GOOD_PER_DAY} good-news pushes that engine day, counting manual ones`,
    ],
  ])
  const fewer = { ...input, old: [DIGEST, ...manual.slice(1)] }
  expect(differences(fewer).map(([, , explained]) => explained)).toEqual([false])
})
