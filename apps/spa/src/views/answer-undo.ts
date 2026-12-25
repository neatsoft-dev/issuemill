/**
 * The one answer and Undo controller of the SPA, shared by the decision dock
 * and a run's page. A saved answer offers Undo for {@link ANSWER_UNDO_MS}: on the status line of
 * the surface that is open (the expanded dock), else in one toast. Closing that
 * surface, or leaving its page, moves the rest of the offer to the toast. While an Undo is in
 * flight its offer cannot run out; one that fails and can be tried again offers Undo for
 * {@link ANSWER_UNDO_MS} more, with why it failed.
 *
 * @module
 */
import { batch, effect, signal } from "@preact/signals"
import type { ToastStore } from "@spy4x/preact-signals/toast"
import { keyFaces } from "@spy4x/preact-ui/kbd"
import { isApplePlatform } from "@spy4x/platform/browser/hotkeys"
import { waitingKey, type WaitingRow } from "@domain/engine"
import type { AnswerStatus, NowAnswer } from "@ui/now-answer-panel.tsx"
import { savedTitle } from "@ui/now-text.ts"
import { appText, languages } from "../i18n.ts"
import { type createEngineAnswers, engineAnswers } from "../state/engine-answers.ts"
import { toasts } from "../state/toasts.ts"
import { UNDO_KEYS } from "./use-undo-toast.ts"

/**
 * The one toast that offers Undo of the last answer; a new answer replaces it. Each offer's id
 * starts with this and ends with its number: `Toastr` runs a toast's action once and removes it,
 * so an offer put back under the same id could keep a dead button.
 */
export const ANSWER_UNDO_TOAST = `now-answer-undo`

/** How long the Undo of an answer is offered. */
export const ANSWER_UNDO_MS = 10_000

/** "Ctrl+Z undoes it." as the platform writes the key: "⌘Z" on a Mac. */
function undoKeys(): string {
  const apple = isApplePlatform()
  const key = keyFaces(UNDO_KEYS, apple).map((face) => face.text).join(apple ? `` : `+`)
  return appText(`AnswerPanel.undoHint`, { key })
}

/**
 * The toast's {@link undoKeys}, or nothing on a device without a fine pointer, where a keyboard is
 * unlikely: the same test as the `pointer-fine:` key hints, which a toast's plain text cannot use.
 * Read when the toast is pushed, never during render.
 */
function undoHint(): string {
  return globalThis.matchMedia?.(`(pointer: fine)`).matches === false ? `` : undoKeys()
}

/**
 * The answer Undo takes back, whether the toast holds its offer rather than the line, and whether
 * it came from a run's page, whose offer stays in the toast.
 */
interface Saved {
  id: string
  title: string
  hint: string
  ends: number
  inToast: boolean
  toastOnly: boolean
  /** Why the last Undo of it failed, shown in place of `title`; `null` before one does. */
  failed: string | null
}

/**
 * The controller over `answers` and the toast list `list`. See the module's documentation.
 */
export function createAnswerUndo(
  answers: ReturnType<typeof createEngineAnswers>,
  list: ToastStore,
) {
  /** Whether a surface with a status line is open: the expanded dock. */
  const lineOpen = signal(false)
  /** What the line says when it offers no Undo: what an Undo or a refused answer came to. */
  const lineNote = signal<{ text: string; error: boolean } | null>(null)
  const saved = signal<Saved | null>(null)
  /** How many answers given on the open line are still being saved. */
  const saving = signal(0)
  /** Ends the offer while the line holds it; while the toast does, the toast's own timer does. */
  let lineTimer: ReturnType<typeof setTimeout> | undefined
  /** The id of the last Undo toast, and how many there have been. */
  let toastId = ``
  let toastCount = 0

  /** Whether `saved` is the answer Undo would take back now. */
  function offered(): boolean {
    const current = saved.peek()
    return current !== null && answers.offer.peek()?.id === current.id
  }

  /** Says `text` on the open line, else in a toast. */
  function tell(text: string, tone: `info` | `error`, dataE2E?: string): void {
    if (lineOpen.peek()) lineNote.value = { text, error: tone === `error` }
    else if (tone === `error`) list.error({ body: text })
    else list.info({ title: text, body: ``, dataE2E })
  }

  /**
   * Offers Undo in a toast for the rest of the offer, as an error with why when the last Undo
   * failed. The toast's timer or its close button takes it off the list and ends the offer with
   * it, unless a line opened and took the offer over, or its Undo is in flight.
   */
  function offerInToast(): void {
    const current = saved.peek()
    if (current === null || !offered() || answers.undoing.peek().has(current.id)) return
    clearTimeout(lineTimer)
    const { id, title, ends, failed } = current
    const mine = `${ANSWER_UNDO_TOAST}-${++toastCount}`
    const old = toastId
    // Named before the old one goes, so its leaving does not end the offer.
    toastId = mine
    list.remove(old)
    saved.value = { ...current, inToast: true }
    list[failed === null ? `success` : `error`]({
      id: mine,
      title: failed ?? title,
      body: undoHint(),
      duration: Math.max(1, ends - Date.now()),
      dataE2E: `now-answer-toast`,
      action: {
        label: appText(`UndoToast.undo`),
        dataE2E: `now-answer-undo`,
        onAction: () => void undo(),
      },
    })
    const stop = effect(() => {
      if (list.list.value.some((toast) => toast.id === mine)) return
      const now = saved.peek()
      if (toastId === mine && now?.id === id && now.inToast && !answers.undoing.peek().has(id)) {
        answers.dismiss(id)
      }
      queueMicrotask(() => stop())
    })
  }

  /** Puts the offer of `current` on the open line until its time is up. */
  function holdOnLine(current: Saved): void {
    clearTimeout(lineTimer)
    // Taken off the toast first, so the toast's leaving does not end the offer.
    saved.value = { ...current, inToast: false }
    list.remove(toastId)
    lineTimer = setTimeout(() => answers.dismiss(current.id), current.ends - Date.now())
  }

  /**
   * Moves the Undo offer between the line and the toast as a surface with a line opens and
   * closes: opening takes a standing offer off the toast onto the line, unless a run's page gave
   * it; closing puts it in the toast, and an error the line showed with it. An offer whose Undo is
   * in flight stays where it is.
   */
  function lineChanged(open: boolean): void {
    lineOpen.value = open
    const note = lineNote.peek()
    lineNote.value = null
    if (!open) {
      // A refusal after the last row takes the dock and its line away, maybe before it was read.
      if (note?.error) list.error({ body: note.text })
      return offerInToast()
    }
    const current = saved.peek()
    if (current === null || current.toastOnly || !offered()) return
    if (answers.undoing.peek().has(current.id)) return
    holdOnLine(current)
  }

  /**
   * Takes the last answer back: Undo on the line or the toast, or Ctrl+Z (⌘Z on a Mac). A failure
   * that can be tried again offers Undo anew; one of an answer a newer offer replaced meanwhile
   * only says so, in a toast.
   */
  async function undo(): Promise<void> {
    const offer = answers.offer.peek()
    if (offer === null || answers.undoing.peek().has(offer.id)) return
    // Marked in flight before the toast goes, so the toast's leaving does not end the offer.
    const undone = answers.undo()
    list.remove(toastId)
    clearTimeout(lineTimer)
    const outcome = await undone
    if (outcome.kind === `undone`) return tell(appText(`AnswerPanel.undone`), `info`)
    if (outcome.kind !== `failed`) return
    const current = saved.peek()
    if (current?.id !== offer.id) return void list.error({ body: outcome.message })
    if (!outcome.retry) return tell(outcome.message, `error`)
    const again = {
      ...current,
      ends: Date.now() + ANSWER_UNDO_MS,
      failed: outcome.message,
      inToast: false,
    }
    lineNote.value = null
    if (again.toastOnly || !lineOpen.peek()) {
      saved.value = again
      return offerInToast()
    }
    holdOnLine(again)
  }

  /**
   * Saves an answer. Saved and given the offer: Undo is offered on the open line, or in a toast
   * when no line is open or `toast` asks for one (a run's page, which has no line). Saved after a
   * later answer took the offer: says nothing more. Answered or closed elsewhere meanwhile: says
   * nothing changed. Any other failure shows by `answers.answering`. While answers given on the
   * open line save, {@link lineSaving} holds the line, so the dock stays after its last row leaves
   * and shows "All answered." with Undo once they settle.
   */
  async function answer(
    row: WaitingRow,
    input: NowAnswer,
    { toast = false }: { toast?: boolean } = {},
  ): Promise<void> {
    const holds = !toast && lineOpen.peek() &&
      !answers.answering.peek().get(waitingKey(row))?.pending
    if (holds) saving.value = saving.peek() + 1
    const release = () => {
      if (holds) saving.value = saving.peek() - 1
    }
    const outcome = await answers.answer(row, input)
    if (outcome.kind !== `saved` || answers.offer.peek()?.id !== outcome.answer.id) {
      release()
      if (outcome.kind === `handled`) {
        tell(appText(`AnswerPanel.alreadyHandled`), `info`, `now-answer-handled`)
      }
      return
    }
    const { id } = outcome.answer
    const title = savedTitle(row.kind, outcome.answer, languages.translator.peek())
    // The older offer's toast goes, since its button would now undo this answer.
    list.remove(toastId)
    // A saved answer lets go of the line in the same batch that offers its Undo.
    batch(() => {
      saved.value = {
        id,
        title,
        hint: undoKeys(),
        ends: Date.now() + ANSWER_UNDO_MS,
        inToast: false,
        toastOnly: toast,
        failed: null,
      }
      release()
    })
    lineNote.value = null
    if (toast || !lineOpen.peek()) return offerInToast()
    holdOnLine(saved.peek()!)
  }

  /**
   * What the open line says: the offered answer's confirmation, or why its Undo failed, and Undo,
   * which cannot be pressed while one is in flight; else its note.
   */
  function lineStatus(): AnswerStatus | null {
    const offer = answers.offer.value
    const current = saved.value
    const undoing = answers.undoing.value
    if (offer !== null && current?.id === offer.id && !current.inToast) {
      // The line shows the hint only with a fine pointer (`pointer-fine:`), as its key hints.
      return {
        text: current.failed ?? current.title,
        hint: current.hint,
        undo: true,
        ...(current.failed === null ? {} : { failed: true }),
        ...(undoing.has(current.id) ? { busy: true } : {}),
      }
    }
    return lineNote.value === null ? null : { text: lineNote.value.text, undo: false }
  }

  /** Whether an answer given on the open line is still being saved; read during render. */
  function lineSaving(): boolean {
    return saving.value > 0
  }

  /** Says `text` on the line, such as "Answered elsewhere.", until the next answer. */
  function noteOnLine(text: string): void {
    lineNote.value = { text, error: false }
  }

  return { answer, undo, lineChanged, lineStatus, lineSaving, offerInToast, noteOnLine }
}

/** The app's controller, over its answers and its one toast list. */
export const {
  answer,
  undo,
  lineChanged,
  lineStatus,
  lineSaving,
  offerInToast,
  noteOnLine,
} = createAnswerUndo(engineAnswers, toasts)
