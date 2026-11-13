import { useEffect } from "preact/hooks"
import { useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { singleKeys } from "@platform/shortcuts.ts"
import { NowScreen } from "@ui/now-screen.tsx"
import { runPath } from "@ui/progressive.tsx"
import { connectionDisplay } from "../modules.ts"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/** Opens a GitHub address in a new tab; the screen hands only `https://github.com/` ones here. */
function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
}

/**
 * Wires Now (`/`) to the engine overview store, which the project pages share: it reads while the
 * page is open and again on every hint that the mirror changed the old engine's tables. The last
 * overview stays while offline, so the page shows what was running then. Only the operator gets
 * here (`HomePage` in `app.tsx`).
 */
export function NowView() {
  const [, navigate] = useLocation()
  useEffect(() => store.open(null), [])
  useEffect(() => network.watch(), [])
  // Until the open above runs, the store may still hold a project's page.
  const mine = store.scope.value === null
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
    />
  )
}
