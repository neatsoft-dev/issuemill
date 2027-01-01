import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { DigestsScreen } from "@ui/digests-screen.tsx"
import { digestPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { digestsStore as store } from "../state/engine-digests.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/digests` to the digest list store: the newest page is read each time the page opens,
 * the next on "Show more". A person below operator goes to the app's home.
 */
export function DigestsView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => {
    if (!operator) return
    void store.open()
    return store.reset
  }, [operator])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <DigestsScreen
      digests={store.digests.value}
      next={store.next.value}
      readAt={store.readAt.value}
      error={store.error.value}
      onRetry={() => void store.refresh()}
      more={store.more.value}
      onMore={() => void store.loadMore()}
      digestHref={digestPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
