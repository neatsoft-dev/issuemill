import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { SCREEN_PATHS, weeklyPath } from "@ui/shell/progressive.tsx"
import { WeeklyListScreen } from "@ui/weekly-screen.tsx"
import { weeklyListStore as store } from "../state/engine-weekly.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/weekly` to the weekly list store: the newest page is read each time the page opens, the
 * next on "Show more". A person below operator goes to the app's home.
 */
export function WeeklyListView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => {
    if (!operator) return
    void store.open()
    return store.reset
  }, [operator])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <WeeklyListScreen
      messages={store.rows.value}
      next={store.next.value}
      readAt={store.readAt.value}
      error={store.error.value}
      onRetry={() => void store.refresh()}
      more={store.more.value}
      onMore={() => void store.loadMore()}
      messageHref={weeklyPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
