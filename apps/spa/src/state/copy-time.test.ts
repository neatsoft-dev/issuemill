/**
 * A change made on this device over a saved copy shows at once and keeps the time the copy was
 * taken (`readAt`): the rest of the copy is still that old.
 */
import { expect } from "@std/expect"
import { afterEach, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import type {
  EngineOverview,
  EngineRunPage,
  Priorities,
  ProjectListRow,
  WaitingAnswer,
  WaitingRow,
} from "@domain/engine"
import { engineAnswersHttp } from "./engine-answers.ts"
import { createEngineOverviewStore, engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import {
  createEngineProjectsStore,
  engineProjectsStore,
  type EngineSettings,
} from "./engine-projects.ts"
import { createEngineRunStore, engineRunStore } from "./engine-run.ts"
import { groupLimitHttp } from "./group-limit-actions.ts"
import { limitsEngineHttp, limitsLeadLimitHttp } from "./limits-actions.ts"
import { memoryDevice } from "./memory-reads.ts"
import { PAUSE_END_SLACK_MS } from "./pause-end.ts"
import { prioritiesHttp } from "./priorities-actions.ts"
import { projectGroupHttp } from "./project-account.ts"
import { projectActionsHttp } from "./project-actions.ts"
import { projectReviewHttp } from "./project-review.ts"
import { READ_KEYS } from "./read-keys.ts"

const COPIED = `2026-11-12T09:00:00.000Z`
const NOW = Date.parse(`2026-11-30T10:00:00.000Z`)
const END = `2026-11-30T10:30:00.000Z`
const BAD_GATEWAY = { ok: false, status: 502, error: `Bad gateway` } as const
const RUN_ID = `01a1cd00-0000-7000-8000-00000000000a`
const ROW = { askId: `ask-1`, issue: null, since: COPIED, answer: null } as WaitingRow
const ANSWER = { id: `answer-1` } as WaitingAnswer
const PROJECT = { name: `shop`, leadLimit: 2, live: false } as ProjectListRow

/** Lets a settled read, and the device's copy, reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

/** A device keeping `value` under `key`, saved at {@link COPIED}. */
function deviceWith(key: string, value: unknown) {
  const { device, save } = memoryDevice()
  save(key, value, Date.parse(COPIED))
  return device
}

/** A read the test settles itself, and every one asked for so far. */
function reads<T>() {
  const pending: ((answer: T) => void)[] = []
  const read = () => new Promise<T>((settle) => pending.push(settle))
  return { read, pending }
}

describe(`a local write over a run page's saved copy`, () => {
  async function shownCopy() {
    const { read, pending } = reads<typeof BAD_GATEWAY>()
    const run = { id: RUN_ID, needsYou: [ROW] } as EngineRunPage
    const data = createEngineRunStore({ read }, deviceWith(READ_KEYS.engineRun(RUN_ID), run))
    data.open(RUN_ID)
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).toBe(COPIED)
    return data
  }

  it(`shows a stop and keeps the copy's time`, async () => {
    const data = await shownCopy()
    const stop = { now: true } as NonNullable<EngineRunPage[`stop`]>
    data.applyStop(RUN_ID, stop)
    expect(data.run.value?.stop).toEqual(stop)
    expect(data.readAt.value).toBe(COPIED)
  })

  it(`shows an answer and keeps the copy's time`, async () => {
    const data = await shownCopy()
    data.applyAnswer(`ask-1`, ANSWER)
    expect(data.run.value?.needsYou[0].answer).toEqual(ANSWER)
    expect(data.readAt.value).toBe(COPIED)
  })
})

describe(`a pause that ends over a saved copy`, () => {
  it(`shows the overview's pause ended and keeps the copy's time`, async () => {
    using time = new FakeTime(NOW)
    const { read, pending } = reads<typeof BAD_GATEWAY>()
    const overview = { banner: { paused: `until night`, pausedUntil: END } } as EngineOverview
    const data = createEngineOverviewStore(
      { read },
      deviceWith(READ_KEYS.engineOverview(null, null), overview),
    )
    const close = data.open()
    pending[0](BAD_GATEWAY)
    await time.tickAsync(0)
    await time.tickAsync(Date.parse(END) - NOW + PAUSE_END_SLACK_MS)
    // The read that follows the end stays unanswered: what shows is the local write.
    expect(pending).toHaveLength(2)
    expect(data.overview.value?.banner).toMatchObject({ paused: null, pausedUntil: null })
    expect(data.readAt.value).toBe(COPIED)
    close()
  })

  it(`shows the projects' pause ended and keeps the copy's time`, async () => {
    using time = new FakeTime(NOW)
    const { read, pending } = reads<typeof BAD_GATEWAY>()
    const list = { projects: [PROJECT], pause: `until night`, pauseUntil: END, ceiling: 0 }
    const data = createEngineProjectsStore(
      { read },
      undefined,
      deviceWith(READ_KEYS.engineProjects(null), list),
    )
    const close = data.open()
    pending[0](BAD_GATEWAY)
    await time.tickAsync(0)
    await time.tickAsync(Date.parse(END) - NOW + PAUSE_END_SLACK_MS)
    expect(pending).toHaveLength(2)
    expect(data.engine.value).toMatchObject({ pause: null, pauseUntil: null })
    expect(data.readAt.value).toBe(COPIED)
    close()
  })
})

describe(`a confirmed change over the app's saved copies`, () => {
  afterEach(() => {
    engineOverviewStore.reset()
    engineOverviewStore.scope.value = null
    needsYouStore.reset()
    engineRunStore.reset()
    engineProjectsStore.reset()
  })

  /** The open project's page showing a saved copy of its overview. */
  function projectCopy() {
    engineOverviewStore.scope.value = `shop`
    engineOverviewStore.overview.value = {
      leadLimit: 2,
      review: false,
      account: {
        name: null,
        signedIn: false,
        group: { id: `group-a`, name: `Personal` },
        deletedGroup: null,
        offered: [],
        problem: null,
        groups: [
          { id: `group-a`, name: `Personal`, accounts: [`personal`] },
          { id: `group-b`, name: `Work`, accounts: [] },
        ],
      },
    } as unknown as EngineOverview
    engineOverviewStore.readAt.value = COPIED
  }

  /** The Limits and Priorities pages' read showing a saved copy. */
  function limitsCopy() {
    engineProjectsStore.projects.value = [PROJECT]
    engineProjectsStore.engine.value = { ceiling: 1 } as EngineSettings
    engineProjectsStore.groupLimits.value = [
      { id: `group-1`, limitUsd: 5, todayMicros: 0 },
    ] as typeof engineProjectsStore.groupLimits.value
    engineProjectsStore.readAt.value = COPIED
  }

  it(`shows an answer in both overviews and the run page, each keeping its copy's time`, () => {
    for (const store of [engineOverviewStore, needsYouStore]) {
      store.overview.value = { waiting: { rows: [ROW] } } as EngineOverview
      store.readAt.value = COPIED
    }
    engineRunStore.run.value = { needsYou: [ROW] } as EngineRunPage
    engineRunStore.readAt.value = COPIED
    engineAnswersHttp.patch(`ask-1`, ANSWER)
    for (const store of [engineOverviewStore, needsYouStore]) {
      expect(store.overview.value?.waiting.rows[0].answer).toEqual(ANSWER)
      expect(store.readAt.value).toBe(COPIED)
    }
    expect(engineRunStore.run.value?.needsYou[0].answer).toEqual(ANSWER)
    expect(engineRunStore.readAt.value).toBe(COPIED)
  })

  it(`shows a row's lead limit and keeps the copy's time`, () => {
    limitsCopy()
    limitsLeadLimitHttp.applied(`shop`, 4)
    expect(engineProjectsStore.projects.value?.[0].leadLimit).toBe(4)
    expect(engineProjectsStore.readAt.value).toBe(COPIED)
  })

  it(`shows an engine setting and keeps the copy's time`, () => {
    limitsCopy()
    limitsEngineHttp.applied({ ceiling: 3 })
    expect(engineProjectsStore.engine.value?.ceiling).toBe(3)
    expect(engineProjectsStore.readAt.value).toBe(COPIED)
  })

  it(`shows a row's live switch and keeps the copy's time`, () => {
    limitsCopy()
    limitsEngineHttp.applied({ name: `shop`, live: true })
    expect(engineProjectsStore.projects.value?.[0].live).toBe(true)
    expect(engineProjectsStore.readAt.value).toBe(COPIED)
  })

  it(`shows a group's daily limit and keeps the copy's time`, () => {
    limitsCopy()
    groupLimitHttp.applied(`group-1`, 9)
    expect(engineProjectsStore.groupLimits.value[0].limitUsd).toBe(9)
    expect(engineProjectsStore.readAt.value).toBe(COPIED)
  })

  it(`shows saved priorities and keeps the copy's time`, () => {
    limitsCopy()
    const priorities = { order: [`shop`] } as Priorities
    prioritiesHttp.applied(priorities)
    expect(engineProjectsStore.engine.value?.priorities).toEqual(priorities)
    expect(engineProjectsStore.readAt.value).toBe(COPIED)
  })

  it(`shows a project's group and keeps the copy's time`, () => {
    projectCopy()
    projectGroupHttp.applied(`shop`, `group-b`)
    expect(engineOverviewStore.overview.value?.account?.group?.id).toBe(`group-b`)
    expect(engineOverviewStore.readAt.value).toBe(COPIED)
  })

  it(`shows a project's lead limit and keeps the copy's time`, () => {
    projectCopy()
    projectActionsHttp.applied(`shop`, 4)
    expect(engineOverviewStore.overview.value?.leadLimit).toBe(4)
    expect(engineOverviewStore.readAt.value).toBe(COPIED)
  })

  it(`shows a project's daily review switch and keeps the copy's time`, () => {
    projectCopy()
    projectReviewHttp.applied(`shop`, true)
    expect(engineOverviewStore.overview.value?.review).toBe(true)
    expect(engineOverviewStore.readAt.value).toBe(COPIED)
  })
})
