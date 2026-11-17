import { effect, signal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { keyFaces } from "@spy4x/preact-ui/kbd"
import { isApplePlatform } from "@spy4x/platform/browser/hotkeys"
import type { WaitingRow } from "@domain/engine"
import { singleKeys } from "@platform/shortcuts.ts"
import type { AnswerStatus, NowAnswer } from "@ui/now-answer-panel.tsx"
import { NowScreen } from "@ui/now-screen.tsx"
import { NOW_TEXT as T, savedTitle } from "@ui/now-text.ts"
import { runPath } from "@ui/progressive.tsx"
import { connectionDisplay } from "../modules.ts"
import { engineAnswers as answers } from "../state/engine-answers.ts"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { UNDO_KEYS } from "./use-undo-toast.ts"

const network = createOnlineStatus()

/** The one toast that offers Undo of the last answer; a new answer replaces it. */
export const ANSWER_UNDO_TOAST = `now-answer-undo`

/** How long the Undo of an answer is offered. */
export const ANSWER_UNDO_MS = 10_000

/** Opens a GitHub address in a new tab; the screen hands only `https://github.com/` ones here. */
function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
}

/** "Ctrl+Z undoes it." as the platform writes the key: "⌘Z" on a Mac. */
function undoKeys(): string {
  const apple = isApplePlatform()
  return T.undoHint(keyFaces(UNDO_KEYS, apple).map((face) => face.text).join(apple ? `` : `+`))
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
 * Now's "Needs you" rows and what opens the answer panel on one of them, by its `waitingKey`,
 * while Now is open: the palette's Answer and Mark done commands. `null` on every other page.
 */
export const nowPageActions = signal<
  { rows: readonly WaitingRow[]; openAsk(key: string): void } | null
>(null)

/** What opens the mounted screen's answer panel on an ask; `null` while none is mounted. */
let askOpener: ((key: string) => void) | null = null

/** Whether Now's answer panel is open. While it is, its line speaks: toasts sit under it. */
const panelOpen = signal(false)

/** What the panel's line says when it offers no Undo: what an Undo or a refused answer came to. */
const panelNote = signal<string | null>(null)

/** The answer Undo takes back: its id, its words, the undo key's hint and when its offer ends. */
let saved: { id: string; title: string; hint: string; ends: number } | null = null

/** Ends the offer while the panel is open; while it is closed, the toast's own timer does. */
let panelTimer: ReturnType<typeof setTimeout> | undefined

/** Whether `saved` is the answer Undo would take back now. */
function offered(): boolean {
  return saved !== null && answers.offer.peek()?.id === saved.id
}

/** Says `text` in the panel while it is open, else in a toast. */
function tell(text: string, tone: `info` | `error`, dataE2E?: string): void {
  if (panelOpen.peek()) panelNote.value = text
  else if (tone === `error`) toasts.error({ body: text })
  else toasts.info({ title: text, body: ``, dataE2E })
}

/**
 * Offers Undo in a toast for the rest of the offer's {@link ANSWER_UNDO_MS}. The toast's timer,
 * its close button or leaving Now takes it off the list and ends the offer with it, unless the
 * panel opened and took the offer over.
 */
function offerInToast(): void {
  if (!saved || !offered()) return
  const { id, title, ends } = saved
  toasts.success({
    id: ANSWER_UNDO_TOAST,
    title,
    body: undoHint(),
    duration: Math.max(1, ends - Date.now()),
    dataE2E: `now-answer-toast`,
    action: { label: T.undo, dataE2E: `now-answer-undo`, onAction: () => void undo() },
  })
  const stop = effect(() => {
    if (toasts.list.value.some((toast) => toast.id === ANSWER_UNDO_TOAST)) return
    if (!panelOpen.peek()) answers.dismiss(id)
    queueMicrotask(() => stop())
  })
}

/** Moves the Undo offer between the panel's line and the toast as the panel opens and closes. */
function panelChanged(open: boolean): void {
  panelOpen.value = open
  panelNote.value = null
  clearTimeout(panelTimer)
  if (open) {
    toasts.remove(ANSWER_UNDO_TOAST)
    if (saved && offered()) {
      const { id } = saved
      panelTimer = setTimeout(() => answers.dismiss(id), saved.ends - Date.now())
    }
  } else offerInToast()
}

/**
 * Takes the last answer back: Undo in the panel or the toast, or Ctrl+Z (⌘Z on a Mac). A run's
 * page uses it too.
 */
export async function undo(): Promise<void> {
  // The offer is taken before the toast goes, since the toast's leaving ends the offer.
  const undone = answers.undo()
  toasts.remove(ANSWER_UNDO_TOAST)
  clearTimeout(panelTimer)
  const outcome = await undone
  if (outcome.kind === `undone`) tell(T.undone, `info`)
  else if (outcome.kind === `failed`) tell(outcome.message, `error`)
}

/**
 * Saves an answer. Saved: Undo is offered for {@link ANSWER_UNDO_MS}, on the panel's line while
 * the panel is open and in a toast once it is closed. Answered or closed elsewhere meanwhile: Now
 * says nothing changed. Any other failure shows in the panel. A run's page answers its rows with
 * it too, with no panel open, so its Undo is in the toast.
 */
export async function answer(row: WaitingRow, input: NowAnswer): Promise<void> {
  const outcome = await answers.answer(row, input)
  if (outcome.kind === `handled`) {
    tell(T.alreadyHandled, `info`, `now-answer-handled`)
    return
  }
  if (outcome.kind !== `saved`) return
  const { id } = outcome.answer
  const title = savedTitle(row.kind, outcome.answer)
  saved = { id, title, hint: undoKeys(), ends: Date.now() + ANSWER_UNDO_MS }
  panelNote.value = null
  if (!panelOpen.peek()) return offerInToast()
  clearTimeout(panelTimer)
  panelTimer = setTimeout(() => answers.dismiss(id), ANSWER_UNDO_MS)
}

/** What the open panel's line says: the offered answer's confirmation and Undo, else its note. */
function panelStatus(): AnswerStatus | null {
  const offer = answers.offer.value
  if (offer !== null && saved?.id === offer.id) {
    // The panel shows the hint only with a fine pointer (`pointer-fine:`), as its key hints.
    return { text: saved.title, hint: saved.hint, undo: true }
  }
  return panelNote.value === null ? null : { text: panelNote.value, undo: false }
}

/** Ends the offer and quiets the panel's line when Now is left. */
function leaveNow(): void {
  clearTimeout(panelTimer)
  if (saved) answers.dismiss(saved.id)
  panelOpen.value = false
  panelNote.value = null
  toasts.remove(ANSWER_UNDO_TOAST)
}

/**
 * Wires Now (`/`) to the engine overview store, which the project pages share: it reads while the
 * page is open and again on every hint that the mirror changed the old engine's tables. The last
 * overview stays while offline, so the page shows what was running then. Only the operator gets
 * here (`HomePage` in `app.tsx`).
 *
 * Answers go through {@link engineAnswers}. While Undo is offered, Ctrl+Z (⌘Z on a Mac, the
 * physical Z key) takes the last answer back, in the answer panel too, but never while typing in a
 * field, which keeps its own undo.
 */
export function NowView() {
  const [, navigate] = useLocation()
  useEffect(() => store.open(null), [])
  useEffect(() => network.watch(), [])
  useEffect(() => leaveNow, [])
  useHotkeys([{ keys: UNDO_KEYS, inDialogs: true, handler: () => void undo() }], {
    enabled: answers.offer.value !== null,
  })
  // Until the open above runs, the store may still hold a project's page.
  const mine = store.scope.value === null
  const rows = mine ? store.overview.value?.waiting.rows : undefined
  useEffect(() => {
    nowPageActions.value = { rows: rows ?? [], openAsk: (key) => askOpener?.(key) }
  }, [rows])
  useEffect(() => () => nowPageActions.value = null, [])
  return (
    <NowScreen
      overview={mine ? store.overview.value : null}
      error={mine ? store.error.value : null}
      onRetry={() => void store.refresh()}
      online={network.online.value}
      connection={connectionDisplay(sessionState.value)}
      runHref={runPath}
      onOpenUrl={openUrl}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      onAnswer={(row, input) => void answer(row, input)}
      answering={answers.answering.value}
      status={panelStatus()}
      onUndo={() => void undo()}
      onPanelChange={panelChanged}
      onAskOpener={(open) => askOpener = open}
    />
  )
}
