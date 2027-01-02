import { useLayoutEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { isIsoCalendarDate } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { DayScreen } from "@ui/day-screen.tsx"
import { dayPath, runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineDayStore as store } from "../state/engine-days.ts"
import { dashboardScope, nowGroup } from "../state/now-scope.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/days/:date` to the group-scoped Day page store. Invalid calendar dates show an error
 * state without firing an API request. Non-operators redirect to the app's home.
 */
export function DayView({ date }: { date: string }) {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  const invalidDate = !isIsoCalendarDate(date)
  // Until the picker is ready, null does not mean the operator asked for all groups.
  const canRead = operator && !invalidDate && selectionStore.known.value
  const group = nowGroup.value

  useLayoutEffect(
    () => canRead ? store.open(date, group) : undefined,
    [canRead, date, group],
  )

  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <DayScreen
      scope={dashboardScope.value}
      date={date}
      day={store.page.value?.date === date ? store.page.value : null}
      readAt={store.readAt.value}
      error={store.error.value}
      invalidDate={invalidDate}
      onRetry={() => void store.refresh()}
      dayHref={dayPath}
      runHref={runPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
