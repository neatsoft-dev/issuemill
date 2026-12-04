/**
 * The one answer and Undo controller of the SPA, shared by Now's answer panel, the decision dock
 * and a run's page. A saved answer offers Undo for {@link ANSWER_UNDO_MS}: on the status line of
 * the surface that is open (Now's panel, or the expanded dock), else in one toast. Closing that
 * surface, or leaving its page, moves the rest of the offer to the toast.
 *
 * @module
 */
import { batch, effect, signal } from "@preact/signals"
import type { ToastStore } from "@spy4x/preact-signals/toast"
import { keyFaces } from "@spy4x/preact-ui/kbd"
import { isApplePlatform } from "@spy4x/platform/browser/hotkeys"
import type { WaitingRow } from "@domain/engine"
import type { AnswerStatus, NowAnswer } from "@ui/now-answer-panel.tsx"
import { savedTitle } from "@ui/now-text.ts"
import { appText, languages } from "../i18n.ts"
import { type createEngineAnswers, engineAnswers } from "../state/engine-answers.ts"
import { toasts } from "../state/toasts.ts"
import { UNDO_KEYS } from "./use-undo-toast.ts"

/** The one toast that offers Undo of the last answer; a new answer replaces it. */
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
}

/**
 * The controller over `answers` and the toast list `list`. See the module's documentation.
 */
export function createAnswerUndo(
  answers: ReturnType<typeof createEngineAnswers>,
  list: ToastStore,
) {
  /** Whether a surface with a status line is open: Now's answer panel or the expanded dock. */
  const lineOpen = signal(false)
  /** What the line says when it offers no Undo: what an Undo or a refused answer came to. */
  const lineNote = signal<string | null>(null)
  const saved = signal<Saved | null>(null)
  /** Whether an answer given on the open line is still being saved. */
  const saving = signal(false)
  /** Ends the offer while the line holds it; while the toast does, the toast's own timer does. */
  let lineTimer: ReturnType<typeof setTimeout> | undefined

  /** Whether `saved` is the answer Undo would take back now. */
  function offered(): boolean {
    const current = saved.peek()
    return current !== null && answers.offer.peek()?.id === current.id
  }

  /** Says `text` on the open line, else in a toast. */
  function tell(text: string, tone: `info` | `error`, dataE2E?: string): void {
    if (lineOpen.peek()) lineNote.value = text
    else if (tone === `error`) list.error({ body: text })
    else list.info({ title: text, body: ``, dataE2E })
  }

  /**
   * Offers Undo in a toast for the rest of the offer. The toast's timer or its close button takes
   * it off the list and ends the offer with it, unless a line opened and took the offer over.
   */
  function offerInToast(): void {
    const current = saved.peek()
    if (current === null || !offered()) return
    clearTimeout(lineTimer)
    const { id, title, ends } = current
    saved.value = { ...current, inToast: true }
    list.success({
      id: ANSWER_UNDO_TOAST,
      title,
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
      if (list.list.value.some((toast) => toast.id === ANSWER_UNDO_TOAST)) return
      if (saved.peek()?.id === id && saved.peek()?.inToast) answers.dismiss(id)
      queueMicrotask(() => stop())
    })
  }

  /**
   * Moves the Undo offer between the line and the toast as a surface with a line opens and
   * closes: opening takes a standing offer off the toast onto the line, unless a run's page gave
   * it; closing puts it in the toast.
   */
  function lineChanged(open: boolean): void {
    lineOpen.value = open
    lineNote.value = null
    const current = saved.peek()
    if (!open) return offerInToast()
    if (current === null || current.toastOnly || !offered()) return
    clearTimeout(lineTimer)
    // Taken off the toast first, so the toast's leaving does not end the offer.
    saved.value = { ...current, inToast: false }
    list.remove(ANSWER_UNDO_TOAST)
    lineTimer = setTimeout(() => answers.dismiss(current.id), current.ends - Date.now())
  }

  /** Takes the last answer back: Undo on the line or the toast, or Ctrl+Z (⌘Z on a Mac). */
  async function undo(): Promise<void> {
    // The offer is taken before the toast goes, since the toast's leaving ends the offer.
    const undone = answers.undo()
    list.remove(ANSWER_UNDO_TOAST)
    clearTimeout(lineTimer)
    const outcome = await undone
    if (outcome.kind === `undone`) tell(appText(`AnswerPanel.undone`), `info`)
    else if (outcome.kind === `failed`) tell(outcome.message, `error`)
  }

  /**
   * Saves an answer. Saved: Undo is offered on the open line, or in a toast when no line is open
   * or `toast` asks for one (a run's page, which has no line). Answered or closed elsewhere
   * meanwhile: says nothing changed. Any other failure shows by `answers.answering`. While an
   * answer given on the open line saves, {@link lineSaving} holds the line, so the dock stays
   * after its last row leaves and shows "All answered." with Undo once it is saved.
   */
  async function answer(
    row: WaitingRow,
    input: NowAnswer,
    { toast = false }: { toast?: boolean } = {},
  ): Promise<void> {
    const holds = !toast && lineOpen.peek() && !answers.answering.peek()?.pending
    if (holds) saving.value = true
    const outcome = await answers.answer(row, input)
    // A saved answer lets go of the line below, in the same batch that offers its Undo.
    if (holds && outcome.kind !== `saved`) saving.value = false
    if (outcome.kind === `handled`) {
      tell(appText(`AnswerPanel.alreadyHandled`), `info`, `now-answer-handled`)
      return
    }
    if (outcome.kind !== `saved`) return
    const { id } = outcome.answer
    const title = savedTitle(row.kind, outcome.answer, languages.translator.peek())
    batch(() => {
      saved.value = {
        id,
        title,
        hint: undoKeys(),
        ends: Date.now() + ANSWER_UNDO_MS,
        inToast: false,
        toastOnly: toast,
      }
      if (holds) saving.value = false
    })
    lineNote.value = null
    if (toast || !lineOpen.peek()) return offerInToast()
    clearTimeout(lineTimer)
    lineTimer = setTimeout(() => answers.dismiss(id), ANSWER_UNDO_MS)
  }

  /** What the open line says: the offered answer's confirmation and Undo, else its note. */
  function lineStatus(): AnswerStatus | null {
    const offer = answers.offer.value
    const current = saved.value
    if (offer !== null && current?.id === offer.id && !current.inToast) {
      // The line shows the hint only with a fine pointer (`pointer-fine:`), as its key hints.
      return { text: current.title, hint: current.hint, undo: true }
    }
    return lineNote.value === null ? null : { text: lineNote.value, undo: false }
  }

  /** Whether an answer given on the open line is still being saved; read during render. */
  function lineSaving(): boolean {
    return saving.value
  }

  /** Says `text` on the line, such as "Answered elsewhere.", until the next answer. */
  function noteOnLine(text: string): void {
    lineNote.value = text
  }

  /** Ends the offer and quiets the line when Now is left: Now's own Undo ends with its page. */
  function leaveNow(): void {
    clearTimeout(lineTimer)
    const current = saved.peek()
    if (current) answers.dismiss(current.id)
    lineOpen.value = false
    lineNote.value = null
    list.remove(ANSWER_UNDO_TOAST)
  }

  return { answer, undo, lineChanged, lineStatus, lineSaving, offerInToast, noteOnLine, leaveNow }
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
  leaveNow,
} = createAnswerUndo(engineAnswers, toasts)
