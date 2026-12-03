import { signal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import type { WaitingRow } from "@domain/engine"
import { singleKeys } from "@platform/shortcuts.ts"
import { NowScreen } from "@ui/now-screen.tsx"
import { runPath } from "@ui/progressive.tsx"
import { connectionDisplay } from "../modules.ts"
import { engineAnswers as answers } from "../state/engine-answers.ts"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"
import { answer, leaveNow, lineChanged, lineStatus, undo } from "./answer-undo.ts"
import { UNDO_KEYS } from "./use-undo-toast.ts"

const network = createOnlineStatus()

/** Opens a GitHub address in a new tab; the screen hands only `https://github.com/` ones here. */
function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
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

/**
 * Wires Now (`/`) to the engine overview store, which the project pages share: it reads while the
 * page is open and again on every hint that the mirror changed the old engine's tables. The last
 * overview stays while offline, so the page shows what was running then; going offline reads
 * again, so the device's copy answers and the page says it shows one. Only the operator gets
 * here (`HomePage` in `app.tsx`).
 *
 * Answers go through the shared controller (`answer-undo.ts`), whose line is the answer panel's.
 * While Undo is offered, Ctrl+Z (⌘Z on a Mac, the physical Z key) takes the last answer back, in
 * the answer panel too, but never while typing in a field, which keeps its own undo.
 */
export function NowView() {
  const [, navigate] = useLocation()
  useEffect(() => store.open(null), [])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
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
      failure={mine ? store.failure.value : null}
      readAt={mine ? store.readAt.value : null}
      onRetry={() => void store.refresh()}
      online={online}
      connection={connectionDisplay(sessionState.value)}
      runHref={runPath}
      onOpenUrl={openUrl}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      onAnswer={(row, input) => void answer(row, input)}
      answering={answers.answering.value}
      status={lineStatus()}
      onUndo={() => void undo()}
      onPanelChange={lineChanged}
      onAskOpener={(open) => askOpener = open}
    />
  )
}
