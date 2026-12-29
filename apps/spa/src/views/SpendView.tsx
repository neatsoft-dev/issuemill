import { useSignal } from "@preact/signals"
import { useEffect, useLayoutEffect } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { currentPeriod, type Period, periodOf, PeriodUnit } from "@spy4x/time/period"
import { Redirect, useLocation, useSearchParams } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { SpendScreen } from "@ui/spend-screen.tsx"
import { SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineSpendStore as store } from "../state/engine-spend.ts"
import { preferencesState } from "../state/preferences.ts"
import { dashboardScope, nowGroup } from "../state/now-scope.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/** A month as the address writes it: `2026-11`. */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/** The month an address's `month` names, or empty for none or one that does not exist. */
const monthOf = (value: string | null) => MONTH.test(value ?? ``) ? value! : ``

/**
 * The month `month` names, or the current month in `timeZone` when it names none: the engine's
 * zone, or the viewer's until the first answer names it. An address with a month that does not
 * exist shows the current one.
 */
export function spendPeriod(month: string, now: Date, timeZone: string): Period {
  return MONTH.test(month)
    ? periodOf(PeriodUnit.Month, `${month}-01`, {})
    : currentPeriod(PeriodUnit.Month, { now, timeZone })
}

/** The address's `month` for `period`: empty for the current month, so `/spend` stays plain. */
export function monthParam(period: Period, now: Date, timeZone: string): string {
  const current = currentPeriod(PeriodUnit.Month, { now, timeZone })
  return period.from === current.from ? `` : period.from.slice(0, 7)
}

/**
 * Wires `/spend` to the spend store and the address. The month on screen lives in the address
 * (`/spend?month=2026-11`; none for the current month), so a reload or a shared link shows the
 * same month. The store reads the month while the page is open, and again on every hint that the
 * mirror changed the old engine's tables. A person below operator goes to the app's home.
 */
export function SpendView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  const [search] = useSearchParams()
  // Taken from the address at once, so the first read is already the month it names.
  const month = useSignal<string | number | null>(monthOf(search.get(`month`)))
  useUrlFilters({
    month: { signal: month, urlParam: `month`, initialValue: ``, parser: monthOf },
  })
  const now = new Date()
  // The engine's zone comes with its spend; before the first answer, the viewer's stands in.
  const timeZone = store.spend.value?.timeZone ?? preferencesState.format.value.timeZone
  const named = String(month.value ?? ``)
  const period = spendPeriod(named, now, timeZone)
  // Keyed on the address, so the zone of an answer never starts a second read. No month asks the
  // engine for its current month, which it picks in its own zone.
  // Until the picker is ready, null does not mean the operator asked for all groups.
  const canRead = operator && selectionStore.known.value
  const group = nowGroup.value
  useLayoutEffect(
    () =>
      canRead ? store.open(named ? { from: period.from, to: period.to } : null, group) : undefined,
    [canRead, named, group],
  )
  useEffect(() => network.watch(), [])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <SpendScreen
      scope={dashboardScope.value}
      spend={store.spend.value}
      readAt={store.readAt.value}
      error={store.error.value}
      online={network.online.value}
      period={period}
      onPeriodChange={(next) => month.value = monthParam(next, new Date(), timeZone)}
      now={now}
      timeZone={timeZone}
      onRetry={() => void store.refresh()}
      singleKeys={singleKeys.on.value}
      navigate={navigate}
    />
  )
}
