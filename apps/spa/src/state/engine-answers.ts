import { batch, signal } from "@preact/signals"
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

/** The reasons an Undo is refused for good, so it is not offered again. */
const FINAL = new Set([`ANSWER_UNDONE`, `ANSWER_NOT_FOUND`])

/**
 * What an Undo came to: undone, nothing to undo, or failed with the words to show and whether it
 * can be tried again.
 */
export type UndoOutcome = { kind: `undone` } | { kind: `none` } | {
  kind: `failed`
  message: string
  retry: boolean
}

/** The answer Undo takes back: its id, its row and whether it was Mark done. */
export interface UndoOffer {
  id: string
  key: string
  done: boolean
}

/**
 * Answers to "Needs you" rows, on Now and on a run's page. `answering` holds, by row key, each
 * answer being saved and each one that failed, for its card; rows are answered side by side, and
 * only a second answer to a row still saving is refused. `offer` is the answer Undo takes back:
 * the saved one that was given last, whatever order the calls settle in. `answeredHere` holds the
 * rows answered from this app and not undone. A saved answer goes onto the row at once in every
 * overview and run page the SPA keeps, so the panel moves on without waiting for the next read. A
 * row answered or closed elsewhere meanwhile (`ASK_NOT_WAITING` or `ASK_ANSWERED`) reads the
 * overviews again instead of showing an error. An option that moved (`ANSWER_OPTION_INVALID`)
 * shows the error and reads again, so the new options appear. `undoing` holds the ids of the
 * answers whose Undo is in flight.
 */
export function createEngineAnswers(dependencies: EngineAnswersDependencies = engineAnswersHttp) {
  const answering = signal<ReadonlyMap<string, AnswerState>>(new Map())
  const offer = signal<UndoOffer | null>(null)
  const answeredHere = signal<ReadonlySet<string>>(new Set())
  const undoing = signal<ReadonlySet<string>>(new Set())
  // Every saved answer that can still be undone by its id (so any row on /needs-you can undo).
  const undoable = new Map<string, UndoOffer>()
  // The card owns the live text. Only a remount needs to read the draft.
  const drafts = new Map<string, string>()
  const notes = {
    get: (key: string) => drafts.get(key),
    set(key: string, text: string) {
      if (text === ``) drafts.delete(key)
      else drafts.set(key, text)
    },
    // A group switch or a limited read can hide an unanswered row. Only a live answer counts.
    clearAnswered(rows: readonly WaitingRow[]) {
      if (!drafts.size) return
      for (const row of rows) {
        if (row.answer) drafts.delete(waitingKey(row))
      }
    },
  }
  /** The count of answers given, and the place among them of the one `offer` holds. */
  let given = 0
  let offered = 0

  /** Replaces `answering` with one where the row of `key` is in `state`, or in none. */
  function track(key: string, state: AnswerState | null): void {
    const next = new Map(answering.peek())
    if (state) next.set(key, state)
    else next.delete(key)
    answering.value = next
  }

  /** Puts the row of `key` into `answeredHere`, or takes it out. */
  function mark(key: string, here: boolean): void {
    const next = new Set(answeredHere.peek())
    if (here) next.add(key)
    else next.delete(key)
    answeredHere.value = next
  }

  async function answer(row: WaitingRow, input: NowAnswer): Promise<AnswerOutcome> {
    const key = waitingKey(row)
    if (answering.peek().get(key)?.pending) return { kind: `failed` }
    const order = ++given
    const pending = { row, pending: true, error: null }
    track(key, pending)
    const result = await dependencies.post(answerRequest(row, input)).catch(() => null)
    // A reply from before sign-out must not touch a new session's draft or answer.
    if (answering.peek().get(key) !== pending) return { kind: `failed` }
    if (result?.ok) {
      drafts.delete(key)
      batch(() => {
        track(key, null)
        mark(key, true)
        dependencies.patch(key, result.data)
        const entry: UndoOffer = { id: result.data.id, key, done: result.data.kind === `done` }
        undoable.set(entry.id, entry)
        if (offer.peek() !== null && order < offered) return
        offered = order
        offer.value = entry
      })
      return { kind: `saved`, answer: result.data }
    }
    if (result && !result.ok && HANDLED.has(result.code ?? ``)) {
      drafts.delete(key)
      track(key, null)
      dependencies.refresh()
      return { kind: `handled` }
    }
    const error = result?.message ?? appText(`AnswerPanel.answerFailed`)
    track(key, { row, pending: false, error })
    if (result?.code === MOVED) dependencies.refresh()
    return { kind: `failed` }
  }

  /**
   * Takes back the answer `id` (or the offered most-recent answer when omitted); its row waits
   * again. The offer stays during the call and after a failure that can be tried again. A second
   * call for the same answer meanwhile does nothing.
   */
  async function undo(id?: string): Promise<UndoOutcome> {
    const current = id !== undefined
      ? undoable.get(id) ?? (offer.peek()?.id === id ? offer.peek() : null)
      : offer.peek()
    if (current === null || undoing.peek().has(current.id)) return { kind: `none` }
    undoing.value = new Set([...undoing.peek(), current.id])
    const result = await dependencies.remove(current.id).catch(() => null)
    if (!undoing.peek().has(current.id)) return { kind: `none` }
    const retry = !result || (!result.ok && !FINAL.has(result.code ?? ``))
    batch(() => {
      undoing.value = new Set([...undoing.peek()].filter((each) => each !== current.id))
      if (!retry) dismiss(current.id)
      if (!result?.ok) return
      undoable.delete(current.id)
      mark(current.key, false)
      dependencies.patch(current.key, null)
    })
    if (result?.ok) return { kind: `undone` }
    if (result) dependencies.refresh()
    return { kind: `failed`, message: result?.message ?? appText(`AnswerPanel.undoFailed`), retry }
  }

  /** Ends the Undo offer of answer `id`, once its time is up or its toast is gone. */
  function dismiss(id: string): void {
    undoable.delete(id)
    if (offer.peek()?.id === id) offer.value = null
  }

  function reset() {
    drafts.clear()
    undoable.clear()
    answering.value = new Map()
    answeredHere.value = new Set()
    undoing.value = new Set()
    offer.value = null
  }

  return { answering, notes, offer, answeredHere, undoing, answer, undo, dismiss, reset }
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
      store.saved()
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
