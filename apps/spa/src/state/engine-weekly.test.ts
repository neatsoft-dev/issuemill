import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { WeeklyIdea, WeeklyMessageList, WeeklyMessagePage } from "@domain/engine"
import { appText } from "../i18n.ts"
import type { AnswerCall } from "./engine-answers.ts"
import type { HistoryPageRead } from "./engine-history.ts"
import {
  createWeeklyListStore,
  createWeeklyStore,
  engineWeeklyListPath,
  engineWeeklyPath,
  type WeeklyDependencies,
} from "./engine-weekly.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

const WEEK = `01a1cd00-0000-7000-8000-000000000001`
const idea = (n: number, over: Partial<WeeklyIdea> = {}): WeeklyIdea => ({
  id: `idea-${n}`,
  position: n,
  issue: `spy4x/seed#${n}`,
  project: `seed`,
  title: `Idea ${n}`,
  excerpt: ``,
  url: `https://github.com/spy4x/seed/issues/${n}`,
  priority: `p4-low`,
  decision: null,
  decidedAt: null,
  skipUntil: null,
  syncStatus: null,
  syncAction: null,
  syncError: null,
  syncedAt: null,
  ...over,
})
const page = (...ideas: WeeklyIdea[]): WeeklyMessagePage => ({
  id: WEEK,
  weekStart: `2026-12-21`,
  weekEnd: `2026-12-27`,
  shippedCount: 0,
  ideaCount: ideas.length,
  openCount: ideas.filter((one) => one.decision === null).length,
  shipped: [],
  checkTimes: [],
  ideas,
  previousId: null,
  previousWeekStart: null,
  nextId: null,
  nextWeekStart: null,
})

/** A page store whose answers wait until the test settles them, over the page the test holds. */
function harness(first = page(idea(1), idea(2))) {
  const server: { read: HistoryPageRead<WeeklyMessagePage> } = { read: { ok: true, page: first } }
  const calls: {
    call: string[]
    settle: (answer: AnswerCall<WeeklyIdea>) => void
    fail: (cause: Error) => void
  }[] = []
  let reads = 0
  const wait = (...call: string[]) =>
    new Promise<AnswerCall<WeeklyIdea>>((settle, fail) => calls.push({ call, settle, fail }))
  const dependencies: WeeklyDependencies = {
    list: () => Promise.reject(new Error(`not read here`)),
    read: () => {
      reads++
      return Promise.resolve(server.read)
    },
    answer: (id, decision) => wait(id, decision),
    undo: (id) => wait(id, `undo`),
  }
  const { device, copies } = memoryDevice()
  return {
    store: createWeeklyStore(dependencies, device),
    server,
    calls,
    copies,
    reads: () => reads,
  }
}

it(`asks for the newest page, the page before an id, or one message`, () => {
  expect(engineWeeklyListPath(null)).toBe(`/api/engine/weekly`)
  expect(engineWeeklyListPath(WEEK)).toBe(`/api/engine/weekly?before=${WEEK}`)
  expect(engineWeeklyPath(`a/b`)).toBe(`/api/engine/weekly/a%2Fb`)
})

it(`lists the messages and keeps the newest page on the device`, async () => {
  const list: WeeklyMessageList = { messages: [page()], next: null }
  const { device, copies } = memoryDevice()
  const unused = () => Promise.reject(new Error(`not called here`))
  const store = createWeeklyListStore({
    list: () => Promise.resolve({ ok: true, list }),
    read: unused,
    answer: unused,
    undo: unused,
  }, device)
  await store.open()
  expect(store.rows.value).toEqual(list.messages)
  expect(copies.get(READ_KEYS.engineWeeklyList)?.value).toEqual(list)
  store.reset()
  expect(store.rows.value).toBeNull()
})

describe(`answers on a weekly message`, () => {
  it(`marks the idea as saving, then puts the saved answer on the page`, async () => {
    const { store, calls } = harness()
    await store.open(WEEK)
    const saved = idea(1, { decision: `approve`, syncStatus: `pending`, syncAction: `approve` })

    const done = store.act(`idea-1`, `approve`)
    expect(store.acting.value.get(`idea-1`)).toEqual({ pending: `approve`, error: null })
    expect(calls.map(({ call }) => call)).toEqual([[`idea-1`, `approve`]])

    calls[0].settle({ ok: true, data: saved })
    await done
    expect(store.page.value?.ideas).toEqual([saved, idea(2)])
    expect(store.page.value?.openCount).toBe(1)
    expect(store.acting.value.size).toBe(0)
  })

  it(`answers two ideas side by side, and ignores a second press on one still saving`, async () => {
    const { store, calls } = harness()
    await store.open(WEEK)
    void store.act(`idea-1`, `approve`)
    void store.act(`idea-1`, `skip`)
    void store.act(`idea-2`, `skip`)
    expect(calls.map(({ call }) => call)).toEqual([[`idea-1`, `approve`], [`idea-2`, `skip`]])
    expect([...store.acting.value.keys()]).toEqual([`idea-1`, `idea-2`])
  })

  it(`shows why an answer was refused and what the idea became elsewhere, and can be retried`, async () => {
    const { store, server, calls } = harness()
    await store.open(WEEK)
    const elsewhere = idea(1, { decision: `approve` })
    server.read = { ok: true, page: page(elsewhere, idea(2)) }
    const done = store.act(`idea-1`, `skip`)
    calls[0].settle({ ok: false, code: `WEEKLY_IDEA_ANSWERED`, message: `Undo it first.` })
    await done
    expect(store.acting.value.get(`idea-1`)).toEqual({ pending: null, error: `Undo it first.` })
    expect(store.page.value?.ideas[0]).toEqual(elsewhere)

    void store.act(`idea-1`, `undo`)
    expect(calls[1].call).toEqual([`idea-1`, `undo`])
    expect(store.acting.value.get(`idea-1`)).toEqual({ pending: `undo`, error: null })
  })

  it(`says in plain words that an answer or an Undo could not be sent`, async () => {
    const { store, calls } = harness()
    await store.open(WEEK)
    const lost = new Error(`connection is not usable: engine.weekly_idea.answer (Failed to fetch)`)
    const failed = { pending: null, error: appText(`AnswerPanel.answerFailed`) }
    const answer = store.act(`idea-1`, `approve`)
    calls[0].fail(lost)
    await answer
    expect(store.acting.value.get(`idea-1`)).toEqual(failed)

    const undo = store.act(`idea-1`, `undo`)
    calls[1].fail(lost)
    await undo
    expect(store.acting.value.get(`idea-1`))
      .toEqual({ pending: null, error: appText(`AnswerPanel.undoFailed`) })
  })

  it(`drops a refusal that arrives after signing out`, async () => {
    const { store, calls, reads } = harness()
    await store.open(WEEK)
    const done = store.act(`idea-1`, `approve`)
    store.reset()
    calls[0].settle({ ok: false, message: `Undo it first.` })
    await done
    expect(store.page.value).toBeNull()
    expect(store.acting.value.size).toBe(0)
    expect(reads()).toBe(1)
  })
})
