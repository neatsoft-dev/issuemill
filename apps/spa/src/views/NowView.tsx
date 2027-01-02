import { signal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { waitingKey, type WaitingRow } from "@domain/engine"
import { singleKeys } from "@platform/shortcuts.ts"
import { NowScreen } from "@ui/now-screen.tsx"
import { needsYouPath, RINGMASTER_PATHS, runPath } from "@ui/shell/progressive.tsx"
import { connectionDisplay } from "../modules.ts"
import { engineAnswers } from "../state/engine-answers.ts"
import { needsYouStore as store } from "../state/engine-overview.ts"
import { dashboardScope } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/** Opens a GitHub address in a new tab; the screen hands only `https://github.com/` ones here. */
function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
}

/**
 * Now's "Needs you" rows and what opens the Needs you page on one of them, by its `waitingKey`,
 * while Now is open: the palette's Answer and Mark done commands. `null` on every other page.
 */
export const nowPageActions = signal<
  { rows: readonly WaitingRow[]; openAsk(key: string): void } | null
>(null)

/**
 * Wires Now (`/`) to the rail's overview store ({@link store}), so a hint costs one read for both:
 * it shows the group the picker holds, or every group while "All my groups" is pressed
 * ({@link dashboardScope}). It reads when the page opens and again on every hint that the mirror changed
 * the old engine's tables.
 * The last overview stays while offline, so the page shows what was running then; going offline
 * reads again, so the device's copy answers and the page says it shows one. Only the operator
 * gets here (`HomePage` in `app.tsx`).
 *
 * Answering lives on the dedicated Needs you page (`/needs-you`): Answer next and a click on a
 * row navigate there.
 */
export function NowView() {
  const [, navigate] = useLocation()
  useEffect(() => store.open(null), [])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  const rows = store.overview.value?.waiting.rows
  useEffect(() => {
    if (rows) engineAnswers.notes.clearAnswered(rows)
    nowPageActions.value = {
      rows: rows ?? [],
      openAsk: (key) => navigate(needsYouPath(key)),
    }
  }, [rows, navigate])
  useEffect(() => () => nowPageActions.value = null, [])
  return (
    <NowScreen
      {...dashboardScope.value}
      overview={store.overview.value}
      failure={store.failure.value}
      readAt={store.readAt.value}
      onRetry={() => void store.refresh()}
      online={online}
      connection={connectionDisplay(sessionState.value)}
      runHref={runPath}
      onOpenUrl={openUrl}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      onAnswerNext={() => navigate(RINGMASTER_PATHS.needsYou)}
      onOpenRow={(row) => navigate(needsYouPath(waitingKey(row)))}
    />
  )
}
