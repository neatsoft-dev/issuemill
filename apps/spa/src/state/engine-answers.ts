import { signal } from "@preact/signals"
import {
  type EngineOverview,
  type WaitingAnswer,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import type { NowAnswer } from "@ui/now-answer-panel.tsx"
import type { AnswerState } from "@ui/now-screen.tsx"
import { NOW_TEXT } from "@ui/now-text.ts"
import { apiFetch } from "./api.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"

/** The answers route of "Needs you" (docs/engine-asks.md, "Answers to 'Needs you'"). */
export const ANSWERS_PATH = `/api/engine/answers`

/** The body of `POST /api/engine/answers`: an ask by its id, a blocked item by issue and `since`. */
export type AnswerRequest =
  | { askId: string; option?: number; note?: string }
  | { issue: string; since: string; note?: string }

/** One call's outcome: its data, or the status, the API's reason code and its message. */
export type AnswerCall<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; message: string }

/** What the answers state calls. Injected so tests need no network. */
export interface EngineAnswersDependencies {
  post(body: AnswerRequest): Promise<AnswerCall<WaitingAnswer>>
  remove(id: string): Promise<AnswerCall<{ id: string }>>
  /** Puts `answer` on the row of `key` (`null` takes it off) in every overview the SPA keeps. */
  patch(key: string, answer: WaitingAnswer | null): void
  /** Reads the overviews again, after the server said a row changed elsewhere. */
  refresh(): void
}

/** The 409 reasons that mean the row was answered or closed elsewhere. */
const HANDLED = new Set([`ASK_NOT_WAITING`, `ASK_ANSWERED`])

/** The body that answers `row` with `answer`: its ask's id, or a blocked item's issue and `since`. */
export function answerRequest(row: WaitingRow, answer: NowAnswer): AnswerRequest {
  const note = answer.note === undefined ? {} : { note: answer.note }
  if (row.askId !== null) {
    return {
      askId: row.askId,
      ...(answer.option === undefined ? {} : { option: answer.option }),
      ...note,
    }
  }
  return { issue: row.issue ?? ``, since: row.since, ...note }
}

/** `overview` with the row of `key` carrying `answer`; the same object when no row matches. */
export function withAnswer(
  overview: EngineOverview,
  key: string,
  answer: WaitingAnswer | null,
): EngineOverview {
  if (!overview.waiting.rows.some((row) => waitingKey(row) === key)) return overview
  const rows = overview.waiting.rows.map((row) =>
    waitingKey(row) === key ? { ...row, answer } : row
  )
  return { ...overview, waiting: { ...overview.waiting, rows } }
}

/** What an answer came to: saved, handled elsewhere meanwhile, or failed (the panel says why). */
export type AnswerOutcome =
  | { kind: `saved`; answer: WaitingAnswer }
  | { kind: `handled` }
  | { kind: `failed` }

/** What an Undo came to: undone, nothing to undo, or failed with the words to show. */
export type UndoOutcome = { kind: `undone` } | { kind: `none` } | {
  kind: `failed`
  message: string
}

/** The answer Undo takes back: its id, its row and whether it was Mark done. */
export interface UndoOffer {
  id: string
  key: string
  done: boolean
}

/**
 * Answers to Now's "Needs you" rows. `answering` is the answer being saved, or the last one that
 * failed, for the panel; `offer` is the last saved answer, which Undo takes back. A saved answer
 * goes onto the row at once in every overview the SPA keeps, so the panel moves on without waiting
 * for the next read. A row answered or closed elsewhere meanwhile (409 `ASK_NOT_WAITING` or
 * `ASK_ANSWERED`) reads the overviews again instead of showing an error.
 */
export function createEngineAnswers(dependencies: EngineAnswersDependencies = engineAnswersHttp) {
  const answering = signal<AnswerState | null>(null)
  const offer = signal<UndoOffer | null>(null)

  async function answer(row: WaitingRow, input: NowAnswer): Promise<AnswerOutcome> {
    if (answering.peek()?.pending) return { kind: `failed` }
    const key = waitingKey(row)
    answering.value = { key, pending: true, error: null }
    const result = await dependencies.post(answerRequest(row, input)).catch(() => null)
    if (result?.ok) {
      answering.value = null
      dependencies.patch(key, result.data)
      offer.value = { id: result.data.id, key, done: result.data.kind === `done` }
      return { kind: `saved`, answer: result.data }
    }
    if (result && result.status === 409 && HANDLED.has(result.code ?? ``)) {
      answering.value = null
      dependencies.refresh()
      return { kind: `handled` }
    }
    answering.value = { key, pending: false, error: result?.message ?? NOW_TEXT.answerFailed }
    return { kind: `failed` }
  }

  /** Takes the last saved answer back; its row waits again. */
  async function undo(): Promise<UndoOutcome> {
    const current = offer.peek()
    if (current === null) return { kind: `none` }
    offer.value = null
    const result = await dependencies.remove(current.id).catch(() => null)
    if (result?.ok) {
      dependencies.patch(current.key, null)
      return { kind: `undone` }
    }
    if (result) dependencies.refresh()
    return { kind: `failed`, message: result?.message ?? NOW_TEXT.undoFailed }
  }

  /** Ends the Undo offer of answer `id`, once its toast is gone. */
  function dismiss(id: string): void {
    if (offer.peek()?.id === id) offer.value = null
  }

  return { answering, offer, answer, undo, dismiss }
}

/** The calls to `/api/engine/answers`, and the patch of Now's and the rail's overviews. */
export const engineAnswersHttp: EngineAnswersDependencies = {
  post: async (body) => {
    const result = await apiFetch<WaitingAnswer>(ANSWERS_PATH, {
      method: `POST`,
      body: JSON.stringify(body),
    })
    return result.ok ? { ok: true, data: result.data } : refusal(result)
  },
  remove: async (id) => {
    const result = await apiFetch<{ id: string }>(`${ANSWERS_PATH}/${encodeURIComponent(id)}`, {
      method: `DELETE`,
    })
    return result.ok ? { ok: true, data: result.data } : refusal(result)
  },
  patch: (key, answer) => {
    for (const store of [engineOverviewStore, needsYouStore]) {
      const overview = store.overview.peek()
      if (overview !== null) store.overview.value = withAnswer(overview, key, answer)
    }
  },
  refresh: () => {
    void engineOverviewStore.refresh()
    void needsYouStore.refresh()
  },
}

function refusal(
  result: { status: number; error: { message: string; reason?: string } },
): AnswerCall<never> {
  return {
    ok: false,
    status: result.status,
    code: result.error.reason,
    message: result.error.message,
  }
}

/** The answers of Now. */
export const engineAnswers = createEngineAnswers()
