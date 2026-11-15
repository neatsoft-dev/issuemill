import { useSignal } from "@preact/signals"
import { useEffect, useMemo } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { useUrlFilters } from "@spy4x/preact-signals/use-url-filters"
import { currentPeriod, type Period, periodOf, PeriodUnit } from "@spy4x/time/period"
import { Redirect, useLocation } from "wouter-preact"
import { ENGINE_TIME_ZONE } from "@domain/engine"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { SpendScreen } from "@ui/spend-screen.tsx"
import { SCREEN_PATHS } from "@ui/progressive.tsx"
import { createBudget } from "../state/budget-actions.ts"
import { engineSpendStore as store } from "../state/engine-spend.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/** A month as the address writes it: `2026-11`. */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

/**
 * The month `month` names, or the engine's current month when it names none: an address with a
 * month that does not exist shows the current one.
 */
export function spendPeriod(month: string, now: Date): Period {
  return MONTH.test(month)
    ? periodOf(PeriodUnit.Month, `${month}-01`, {})
    : currentPeriod(PeriodUnit.Month, { now, timeZone: ENGINE_TIME_ZONE })
}

/** The address's `month` for `period`: empty for the current month, so `/spend` stays plain. */
export function monthParam(period: Period, now: Date): string {
  const current = currentPeriod(PeriodUnit.Month, { now, timeZone: ENGINE_TIME_ZONE })
  return period.from === current.from ? `` : period.from.slice(0, 7)
}

/**
 * Wires `/spend` to the spend store and the address. The month on screen lives in the address
 * (`/spend?month=2026-11`; none for the current month), so a reload or a shared link shows the
 * same month. The store reads the month while the page is open, and again on every hint that the
 * mirror changed the old engine's tables. The daily budget changes in place, its saves owned by this
 * mounted page ({@link createBudget}). A person below operator goes to the app's home.
 */
export function SpendView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  const month = useSignal<string | number | null>(``)
  useUrlFilters({
    month: {
      signal: month,
      urlParam: `month`,
      initialValue: ``,
      parser: (value) => MONTH.test(value ?? ``) ? value! : ``,
    },
  })
  const now = new Date()
  const period = spendPeriod(String(month.value ?? ``), now)
  useEffect(
    () => operator ? store.open({ from: period.from, to: period.to }) : undefined,
    [operator, period.from],
  )
  useEffect(() => network.watch(), [])
  // One budget per open page: a save that lands after the page closed raises no toast.
  const budget = useMemo(() => createBudget(), [])
  useEffect(() => () => budget.dispose(), [budget])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <SpendScreen
      spend={store.spend.value}
      error={store.error.value}
      online={network.online.value}
      period={period}
      onPeriodChange={(next) => month.value = monthParam(next, new Date())}
      now={now}
      timeZone={ENGINE_TIME_ZONE}
      onRetry={() => void store.refresh()}
      onBudget={(next) => budget.change(next, store.spend.peek()?.budgetUsd ?? 0)}
      singleKeys={singleKeys.on.value}
      navigate={navigate}
    />
  )
}
