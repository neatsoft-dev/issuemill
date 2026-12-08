import { signal } from "@preact/signals"
import {
  type EngineOverview,
  type WaitingAnswer,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import type { NowAnswer } from "@ui/now-answer-panel.tsx"
import type { AnswerState } from "@ui/now-screen.tsx"
import { RealtimeRequestError } from "@spy4x/realtime"
import { appText } from "../i18n.ts"
import { callCommand } from "../modules.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineRunStore } from "./engine-run.ts"

/** The payload of `engine.answer`: an ask by its id, a blocked item by issue and `since`. */
export type AnswerRequest =
  | { askId: string; option?: number; optionLabel?: string; note?: string }
  | { issue: string; since: string; note?: string }

/** One call's outcome: its data, or the API's reason code and its message. */
export type AnswerCall<T> =
  | { ok: true; data: T }
  | { ok: false; code?: string; message: string }

/** What the answers state calls. Injected so tests need no network. */
export interface EngineAnswersDependencies {
  post(body: AnswerRequest): Promise<AnswerCall<WaitingAnswer>>
  remove(id: string): Promise<AnswerCall<{ id: string }>>
  /** Puts `answer` on the row of `key` (`null` takes it off) in every overview and run page kept. */
  patch(key: string, answer: WaitingAnswer | null): void
  /** Reads the overviews and the run page again, after the server said a row changed elsewhere. */
  refresh(): void
}

/** The reasons that mean the row was answered or closed elsewhere. */
const HANDLED = new Set([`ASK_NOT_WAITING`, `ASK_ANSWERED`])

/** The reason that means the options changed since the page loaded; the panel keeps its words. */
const MOVED = `ANSWER_OPTION_INVALID`

/**
 * The body that answers `row` with `answer`: its ask's id, or a blocked item's issue and `since`.
 * An option goes with the label shown for it, so the API refuses it when the options moved since.
 */
export function answerRequest(row: WaitingRow, answer: NowAnswer): AnswerRequest {
  const note = answer.note === undefined ? {} : { note: answer.note }
  if (row.askId !== null) {
    const label = answer.option === undefined ? undefined : row.options[answer.option]?.label
    return {
      askId: row.askId,
      ...(answer.option === undefined ? {} : { option: answer.option }),
      ...(label === undefined ? {} : { optionLabel: label }),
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
 * Answers to "Needs you" rows, on Now and on a run's page. `answering` is the answer being saved,
 * or the last one that failed, for the panel; `offer` is the last saved answer, which Undo takes
 * back. A saved answer goes onto the row at once in every overview and run page the SPA keeps, so
 * the panel moves on without waiting for the next read. A row answered or closed elsewhere meanwhile (`ASK_NOT_WAITING` or
 * `ASK_ANSWERED`) reads the overviews again instead of showing an error. An option that moved
 * (`ANSWER_OPTION_INVALID`) shows the error and reads again, so the new options appear.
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
    if (result && !result.ok && HANDLED.has(result.code ?? ``)) {
      answering.value = null
      dependencies.refresh()
      return { kind: `handled` }
    }
    answering.value = {
      key,
      pending: false,
      error: result?.message ?? appText(`AnswerPanel.answerFailed`),
    }
    if (result?.code === MOVED) dependencies.refresh()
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
    return { kind: `failed`, message: result?.message ?? appText(`AnswerPanel.undoFailed`) }
  }

  /** Ends the Undo offer of answer `id`, once its toast is gone. */
  function dismiss(id: string): void {
    if (offer.peek()?.id === id) offer.value = null
  }

  return { answering, offer, answer, undo, dismiss }
}

/**
 * The commands `engine.answer` and `engine.answer.undo` (docs/engine-asks.md), and the patch of
 * Now's and the rail's overviews and of the open run's page.
 */
export const engineAnswersHttp: EngineAnswersDependencies = {
  post: (body) => answerCall(callCommand<WaitingAnswer>(`engine.answer`, body)),
  remove: (id) => answerCall(callCommand<{ id: string }>(`engine.answer.undo`, { id })),
  patch: (key, answer) => {
    for (const store of [engineOverviewStore, needsYouStore]) {
      const overview = store.overview.peek()
      if (overview !== null) store.overview.value = withAnswer(overview, key, answer)
    }
    engineRunStore.applyAnswer(key, answer)
  },
  refresh: () => {
    void engineOverviewStore.refresh()
    void needsYouStore.refresh()
    void engineRunStore.refresh()
  },
}

/** `call`'s data, or the API's refusal; anything else it rejects with passes through. */
export async function answerCall<T>(call: Promise<T>): Promise<AnswerCall<T>> {
  try {
    return { ok: true, data: await call }
  } catch (cause) {
    if (!(cause instanceof RealtimeRequestError)) throw cause
    return { ok: false, code: cause.reason, message: cause.message }
  }
}

/** The answers of Now. */
export const engineAnswers = createEngineAnswers()
