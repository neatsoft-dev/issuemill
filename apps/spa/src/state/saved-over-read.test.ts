/**
 * Every writer of the overview and projects stores, against a read sent before its save that
 * answers after it: the saved value stays, and the store reads again.
 */
import { expect } from "@std/expect"
import { afterEach, beforeEach, describe, it } from "@std/testing/bdd"
import { engineAnswersHttp } from "./engine-answers.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import { groupLimitHttp } from "./group-limit-actions.ts"
import { limitsEngineHttp, limitsLeadLimitHttp } from "./limits-actions.ts"
import { prioritiesHttp } from "./priorities-actions.ts"
import { projectAccountHttp } from "./project-account.ts"
import { projectActionsHttp } from "./project-actions.ts"
import { projectReviewHttp } from "./project-review.ts"
import { selectionStore } from "./selection.ts"

const realFetch = globalThis.fetch
/** The reads sent and not yet answered, in order; calling one answers it. */
let pending: ((body: unknown) => void)[] = []

/** Lets a read reach `fetch`, and an answer reach the store. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const ASK = `01a1cc62-8ac8-75b4-ba95-0229c4530fc3`
const ANSWER = { id: `01a1cc62-8ac8-75b4-ba95-0229c4530fc4`, kind: `done` } as const

/** A project's page, with the values the writers change. */
const page = (account: string, leadLimit: number, review: boolean) => ({
  account: { name: account, offered: [`personal`, `work`], signedIn: true, problem: null },
  leadLimit,
  review,
  waiting: { rows: [{ askId: ASK, answer: null }] },
})

/** Now's overview, with the one waiting row's answer. */
const waiting = (answer: unknown) => ({ waiting: { rows: [{ askId: ASK, answer }] } })

/** The projects read, with the values the writers change. */
const list = (value: number) => ({
  projects: [{ name: `shop`, leadLimit: value }],
  pause: null,
  ceiling: value,
  priorities: { value },
  groupLimits: [{ id: `shop-group`, limitUsd: value, todayMicros: 0 }],
})

/** One writer: the store it writes, what is read before and after its save, and what it shows. */
interface Writer {
  name: string
  store: { refresh(): Promise<void>; reset(): void }
  open: () => () => void
  save: () => void
  before: unknown
  after: unknown
  shown: () => unknown
  old: unknown
  saved: unknown
  last: unknown
}

const shop = () => engineOverviewStore.open(`shop`)
const overviewPage = { store: engineOverviewStore, open: shop }
const projectsPage = { store: engineProjectsStore, open: () => engineProjectsStore.open() }
const projectValues = {
  before: page(`personal`, 1, false),
  after: page(`other`, 3, false),
}

const WRITERS: Writer[] = [
  {
    ...overviewPage,
    ...projectValues,
    name: `the project's account`,
    save: () => projectAccountHttp.applied(`shop`, `work`),
    shown: () => engineOverviewStore.overview.value?.account?.name,
    old: `personal`,
    saved: `work`,
    last: `other`,
  },
  {
    ...overviewPage,
    ...projectValues,
    name: `the project's lead limit`,
    save: () => projectActionsHttp.applied(`shop`, 2),
    shown: () => engineOverviewStore.overview.value?.leadLimit,
    old: 1,
    saved: 2,
    last: 3,
  },
  {
    ...overviewPage,
    name: `the project's daily review`,
    save: () => projectReviewHttp.applied(`shop`, true),
    before: page(`personal`, 1, false),
    after: page(`personal`, 1, false),
    shown: () => engineOverviewStore.overview.value?.review,
    old: false,
    saved: true,
    last: false,
  },
  ...([[`a project's page`, engineOverviewStore, shop], [
    `Now`,
    needsYouStore,
    () => needsYouStore.open(),
  ]] as const).map(([where, store, open]): Writer => ({
    name: `an answer on ${where}`,
    store,
    open,
    save: () => engineAnswersHttp.patch(ASK, ANSWER as never),
    before: waiting(null),
    after: waiting(`from the server`),
    shown: () => store.overview.value?.waiting.rows[0].answer,
    old: null,
    saved: ANSWER,
    last: `from the server`,
  })),
  {
    ...projectsPage,
    name: `a lead limit on Limits`,
    save: () => limitsLeadLimitHttp.applied(`shop`, 2),
    before: list(1),
    after: list(3),
    shown: () => engineProjectsStore.projects.value?.[0].leadLimit,
    old: 1,
    saved: 2,
    last: 3,
  },
  {
    ...projectsPage,
    name: `an engine setting on Limits`,
    save: () => limitsEngineHttp.applied({ ceiling: 2 }),
    before: list(1),
    after: list(3),
    shown: () => engineProjectsStore.engine.value?.ceiling,
    old: 1,
    saved: 2,
    last: 3,
  },
  {
    ...projectsPage,
    name: `the priorities`,
    save: () => prioritiesHttp.applied({ value: 2 } as never),
    before: list(1),
    after: list(3),
    shown: () => engineProjectsStore.engine.value?.priorities,
    old: { value: 1 },
    saved: { value: 2 },
    last: { value: 3 },
  },
  {
    ...projectsPage,
    name: `a group's limit`,
    save: () => groupLimitHttp.applied(`shop-group`, 2),
    before: list(1),
    after: list(3),
    shown: () => engineProjectsStore.groupLimits.value[0]?.limitUsd,
    old: 1,
    saved: 2,
    last: 3,
  },
]

describe(`a save shown over a read already on its way`, () => {
  let close: () => void = () => {}

  beforeEach(() => {
    selectionStore.known.value = true
    pending = []
    globalThis.fetch = () =>
      new Promise<Response>((resolve) => pending.push((body) => resolve(Response.json(body))))
  })

  afterEach(() => {
    close()
    selectionStore.reset()
    for (const store of [engineOverviewStore, needsYouStore, engineProjectsStore]) store.reset()
    globalThis.fetch = realFetch
  })

  for (const writer of WRITERS) {
    it(`keeps ${writer.name} when the older answer arrives, and reads again`, async () => {
      close = writer.open()
      await settle()
      pending[0](writer.before)
      await settle()
      expect(writer.shown()).toEqual(writer.old)
      void writer.store.refresh()
      await settle()
      writer.save()
      pending[1](writer.before)
      await settle()
      expect(writer.shown()).toEqual(writer.saved)
      expect(pending).toHaveLength(3)
      pending[2](writer.after)
      await settle()
      expect(writer.shown()).toEqual(writer.last)
    })
  }

  // A save can answer while the page it changed is still reading for the first time.
  for (const writer of WRITERS.filter((each) => each.store !== engineProjectsStore)) {
    it(`reads again after ${writer.name} saved before the first answer`, async () => {
      close = writer.open()
      await settle()
      writer.save()
      pending[0](writer.before)
      await settle()
      expect(writer.shown()).toBeUndefined()
      expect(pending).toHaveLength(2)
    })
  }

  it(`reads nothing again for a save of another project`, async () => {
    close = shop()
    await settle()
    projectAccountHttp.applied(`blog`, `work`)
    projectActionsHttp.applied(`blog`, 2)
    projectReviewHttp.applied(`blog`, true)
    pending[0](page(`personal`, 1, false))
    await settle()
    expect(engineOverviewStore.overview.value?.leadLimit).toBe(1)
    expect(pending).toHaveLength(1)
  })
})
