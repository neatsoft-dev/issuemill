import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { RINGMASTER_PATHS, SCREEN_PATHS, weeklyPath } from "@ui/shell/progressive.tsx"
import { WeeklyScreen } from "@ui/weekly-screen.tsx"
import { weeklyStore as store } from "../state/engine-weekly.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/weekly/:id` to the weekly page store: the message is read when its page opens. Only an
 * administrator gets the ideas' buttons, as only they may answer. A person below operator goes to
 * the app's home.
 */
export function WeeklyView({ id }: { id: string }) {
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  const [, navigate] = useLocation()
  useEffect(() => {
    if (!operator) return
    void store.open(id)
    return store.reset
  }, [operator, id])

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <WeeklyScreen
      message={store.page.value?.id === id ? store.page.value : null}
      readAt={store.readAt.value}
      error={store.error.value}
      missing={store.missing.value === id ? id : null}
      onRetry={() => void store.refresh()}
      listHref={RINGMASTER_PATHS.weekly}
      messageHref={weeklyPath}
      acting={store.acting.value}
      onAct={canSteerEngine(role) ? (idea, action) => void store.act(idea, action) : undefined}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
