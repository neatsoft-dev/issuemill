import { signal } from "@preact/signals"
import type {
  WeeklyDecision,
  WeeklyIdea,
  WeeklyMessageList,
  WeeklyMessagePage,
  WeeklyMessageRow,
} from "@domain/engine"
import type { WeeklyIdeaAction, WeeklyIdeaState } from "@ui/weekly-screen.tsx"
import { appText } from "../i18n.ts"
import { callCommand, type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { type AnswerCall, answerCall } from "./engine-answers.ts"
import {
  createHistoryListStore,
  createHistoryPageStore,
  type HistoryListRead,
  type HistoryPageRead,
} from "./engine-history.ts"
import { readFailure } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"
import { apiFetch } from "./api.ts"

/** The API path of the weekly messages, from the newest or after the message `before`. */
export const engineWeeklyListPath = (before: string | null): string =>
  before === null ? `/api/engine/weekly` : `/api/engine/weekly?${new URLSearchParams({ before })}`

/** The API path of one weekly message's page. */
export const engineWeeklyPath = (id: string): string =>
  `/api/engine/weekly/${encodeURIComponent(id)}`

/** What the stores call. Injected so tests need no network. */
export interface WeeklyDependencies {
  list(before: string | null): Promise<HistoryListRead<WeeklyMessageList>>
  read(id: string): Promise<HistoryPageRead<WeeklyMessagePage>>
  /** `engine.weekly_idea.answer` (docs/weekly-message.md). */
  answer(id: string, decision: WeeklyDecision): Promise<AnswerCall<WeeklyIdea>>
  /** `engine.weekly_idea.undo`. */
  undo(id: string): Promise<AnswerCall<WeeklyIdea>>
}

/** The weekly routes and commands of the API. */
export const weeklyHttp: WeeklyDependencies = {
  list: async (before) => {
    const result = await apiFetch<WeeklyMessageList>(engineWeeklyListPath(before), {})
    return result.ok ? { ok: true, list: result.data } : readFailure(result)
  },
  read: async (id) => {
    const result = await apiFetch<WeeklyMessagePage>(engineWeeklyPath(id), {})
    return result.ok ? { ok: true, page: result.data } : readFailure(result)
  },
  answer: (id, decision) =>
    answerCall(callCommand<WeeklyIdea>(`engine.weekly_idea.answer`, { id, decision })),
  undo: (id) => answerCall(callCommand<WeeklyIdea>(`engine.weekly_idea.undo`, { id })),
}

/** The state of the list of weekly messages ({@link createHistoryListStore}). */
export function createWeeklyListStore(
  dependencies: WeeklyDependencies = weeklyHttp,
  device: LocalReads = noLocalReads,
) {
  return createHistoryListStore<WeeklyMessageRow, WeeklyMessageList>({
    key: READ_KEYS.engineWeeklyList,
    read: (before) => dependencies.list(before),
    rowsOf: (list) => list.messages,
  }, device)
}

/**
 * One weekly message's state ({@link createHistoryPageStore}), and the answers to its ideas.
 * `acting` holds, by idea id, the action in flight or why the last one failed; ideas are answered
 * side by side, and only a second action on one still saving is ignored. A saved answer goes onto
 * the page at once, and the API's change hint reads the page again. After a failed
 * action, `act` reads it here, to show what the idea became elsewhere. An outcome that arrives
 * after the page closed or the person signed out is dropped.
 */
export function createWeeklyStore(
  dependencies: WeeklyDependencies = weeklyHttp,
  device: LocalReads = noLocalReads,
) {
  const store = createHistoryPageStore<WeeklyMessagePage>(
    READ_KEYS.engineWeekly,
    (id) => dependencies.read(id),
    device,
  )
  const acting = signal<ReadonlyMap<string, WeeklyIdeaState>>(new Map())
  let session = 0

  function track(id: string, state: WeeklyIdeaState | null): void {
    const next = new Map(acting.peek())
    if (state) next.set(id, state)
    else next.delete(id)
    acting.value = next
  }

  /** Runs `action` on idea `id`. */
  async function act(id: string, action: WeeklyIdeaAction): Promise<void> {
    if (acting.peek().get(id)?.pending) return
    const mine = session
    track(id, { pending: action, error: null })
    const call = action === `undo` ? dependencies.undo(id) : dependencies.answer(id, action)
    const result = await call.catch((): AnswerCall<WeeklyIdea> => ({
      ok: false,
      message: appText(action === `undo` ? `AnswerPanel.undoFailed` : `AnswerPanel.answerFailed`),
    }))
    if (mine !== session) return
    const page = store.page.peek()
    if (result.ok && page) {
      const saved = result.data
      const ideas = page.ideas.map((idea) => idea.id === id ? saved : idea)
      store.page.value = {
        ...page,
        ideas,
        openCount: ideas.filter((idea) => idea.decision === null).length,
      }
    }
    track(id, result.ok ? null : { pending: null, error: result.message })
    if (!result.ok) await store.refresh()
  }

  function forget(): void {
    session++
    acting.value = new Map()
  }

  function open(id: string): Promise<void> {
    forget()
    return store.open(id)
  }

  function reset(): void {
    forget()
    store.reset()
  }

  return { ...store, acting, act, open, reset }
}

/** The app's one weekly list store and one weekly page store. */
export const weeklyListStore = createWeeklyListStore(weeklyHttp, localReads)
export const weeklyStore = createWeeklyStore(weeklyHttp, localReads)
