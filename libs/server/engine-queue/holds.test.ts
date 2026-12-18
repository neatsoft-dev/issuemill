import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import {
  emptyPark,
  emptyParkHeld,
  emptyParkHold,
  type EndedRun,
  HOLD_UNTIL_UNPAUSED,
  idleHold,
  projectHeld,
  projectStopped,
} from "./holds.ts"

const NOW = new Date(`2026-11-17T12:00:00.000Z`)
const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const HEAD = `a`.repeat(40)
const PIPELINE = `https://ci.example.com/repos/7/pipeline/42`

/** A run that parked with nothing done and ended 10 minutes ago, with `over` laid over it. */
const park = (over: Partial<EndedRun> = {}): EndedRun => ({
  status: `parked`,
  startedAt: minutesAgo(30),
  endedAt: minutesAgo(10),
  result: { summary: `Waiting for the owner.`, handoff: `Next: ask again tomorrow.` },
  ...over,
})
const parks = (n: number) => Array.from({ length: n }, () => park())
const after = (minutes: number) => new Date(minutesAgo(10).getTime() + minutes * 60_000)

Deno.test(`one empty park holds the issue 1 hour after it ended`, () => {
  expect(emptyParkHold(parks(1), NOW)).toEqual(after(60))
})

Deno.test(`two empty parks in a row hold it 2 hours`, () => {
  expect(emptyParkHold(parks(2), NOW)).toEqual(after(120))
})

Deno.test(`seven empty parks in a row hold it 24 hours: only six are read, and the cap holds`, () => {
  expect(emptyParkHold(parks(7), NOW)).toEqual(after(24 * 60))
  expect(emptyParkHold(parks(6), NOW)).toEqual(after(24 * 60))
  // Five read 16 hours: the sixth row is what reaches the cap.
  expect(emptyParkHold(parks(5), NOW)).toEqual(after(16 * 60))
})

Deno.test(`a run that is not an empty park breaks the streak, and a newest one holds nothing`, () => {
  const done = park({ status: `done` })
  expect(emptyParkHold([park(), done, park(), park()], NOW)).toEqual(after(60))
  expect(emptyParkHold([done, park(), park()], NOW)).toBe(null)
  expect(emptyParkHold([], NOW)).toBe(null)
})

Deno.test(`a hold that has ended holds nothing`, () => {
  expect(emptyParkHold([park({ endedAt: minutesAgo(61) })], NOW)).toBe(null)
  expect(emptyParkHold([park({ endedAt: minutesAgo(60) })], NOW)).toBe(null)
  expect(emptyParkHold([park({ endedAt: minutesAgo(59) })], NOW)).toEqual(
    new Date(NOW.getTime() + 60_000),
  )
})

Deno.test(`a run with no end counts from its start`, () => {
  expect(emptyParkHold([park({ endedAt: null, startedAt: minutesAgo(30) })], NOW)).toEqual(
    new Date(NOW.getTime() + 30 * 60_000),
  )
})

Deno.test(`a park with a PR is not empty and holds nothing`, () => {
  const run = park({ result: { prs: [`acme/shop#12`] } })
  expect(emptyPark(run)).toBe(false)
  expect(emptyParkHold([run], NOW)).toBe(null)
  expect(emptyPark(park({ result: { prs: [] } }))).toBe(true)
})

const MERGED_PR = `https://github.com/acme/shop/pull/1434`
const parkNaming = (...prs: string[]) => park({ result: { prs } })

Deno.test(`parks in a row that each name the same PR, with no merge or watch, hold the issue`, () => {
  // The shape of the runs that looped on one issue: the PR had merged before they started.
  const runs = Array.from({ length: 5 }, () => parkNaming(MERGED_PR))
  expect(emptyParkHold(runs, NOW)).toEqual(after(8 * 60))
})

Deno.test(`a park naming a PR its previous run did not name is not empty`, () => {
  expect(emptyParkHold([parkNaming(MERGED_PR, `${MERGED_PR}0`), parkNaming(MERGED_PR)], NOW))
    .toBe(null)
  expect(emptyParkHold([parkNaming(`${MERGED_PR}0`), parkNaming(MERGED_PR)], NOW)).toBe(null)
})

Deno.test(`a park that names the same PR as its previous run but stores a merge is not empty`, () => {
  const merge = [{ pr: `acme/shop#12`, head: HEAD }]
  const run = park({ result: { prs: [MERGED_PR], merge } })
  expect(emptyParkHold([run, parkNaming(MERGED_PR)], NOW)).toBe(null)
})

Deno.test(`a park with a valid merge entry is not empty; an invalid one still is`, () => {
  expect(emptyPark(park({ result: { merge: [{ pr: `acme/shop#12`, head: HEAD }] } })))
    .toBe(false)
  for (
    const merge of [
      [{ pr: `someone/shop#12`, head: HEAD }],
      [{ pr: `acme/shop#12`, head: `abc123` }],
      [{ pr: `acme/shop`, head: HEAD }],
      [null, `acme/shop#12`],
      { pr: `acme/shop#12`, head: HEAD },
    ]
  ) {
    expect(emptyPark(park({ result: { merge } }))).toBe(true)
  }
})

Deno.test(`a park watching a pipeline is not empty; a bad watch still is`, () => {
  expect(emptyPark(park({ result: { watch: [{ pipeline: PIPELINE, after: `merge it` }] } })))
    .toBe(false)
  for (
    const watch of [
      [{ pipeline: PIPELINE, after: `  ` }],
      [{ pipeline: `https://ci.example.org/repos/7/pipeline/42`, after: `merge it` }],
      [{ pipeline: PIPELINE }],
    ]
  ) {
    expect(emptyPark(park({ result: { watch } }))).toBe(true)
  }
})

Deno.test(`without a Woodpecker a park watching a pipeline is empty`, () => {
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    const watch = [{ pipeline: PIPELINE, after: `merge it` }]
    expect(emptyPark(park({ result: { watch } }))).toBe(true)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`a park naming a tag or release in its summary or handoff is not empty`, () => {
  expect(emptyPark(park({ result: { summary: `Tagged v1.2.3, CI publishes it.` } }))).toBe(false)
  expect(emptyPark(park({ result: { handoff: `Next: check the release went out.` } }))).toBe(
    false,
  )
  expect(emptyPark(park({ result: { summary: `Retagging nothing; stage set.` } }))).toBe(true)
})

Deno.test(`a null or non-object result of a park is an empty park, as the old JSON.parse reads it`, () => {
  for (const result of [null, `released`, 5, []]) {
    expect(emptyPark(park({ result }))).toBe(true)
  }
  expect(emptyPark(park({ status: `done`, result: null }))).toBe(false)
})

Deno.test(`an idle hold holds its project until its time, or until unpaused`, () => {
  const holds = new Map([
    [`shop`, new Date(NOW.getTime() + 60_000).toISOString()],
    [`seed`, minutesAgo(1).toISOString()],
    [`rostok`, HOLD_UNTIL_UNPAUSED],
    [`oko`, `not a time`],
  ])
  expect(idleHold(holds, `shop`, NOW)).toBe(`2026-11-17T12:01:00.000Z`)
  expect(idleHold(holds, `seed`, NOW)).toBe(null)
  expect(idleHold(holds, `rostok`, NOW)).toBe(HOLD_UNTIL_UNPAUSED)
  expect(idleHold(holds, `oko`, NOW)).toBe(null)
  expect(idleHold(holds, `zond`, NOW)).toBe(null)
})

Deno.test(`the reasons name the stop's reason, the hold's end, or that it waits for an unpause`, () => {
  expect(projectStopped(`broken CI`)).toBe(`its project is stopped: broken CI`)
  expect(projectHeld(HOLD_UNTIL_UNPAUSED)).toBe(`its project is held until unpaused`)
  expect(projectHeld(`2026-11-17T12:01:00.000Z`)).toBe(
    `its project is held until 2026-11-17T12:01:00.000Z`,
  )
  expect(emptyParkHeld(new Date(`2026-11-17T14:33:00.000Z`))).toBe(
    `parked with nothing done, held until 2026-11-17T14:33:00.000Z`,
  )
})
