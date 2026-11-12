import { useEffect } from "preact/hooks"
import { Redirect } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { EngineOverviewScreen } from "@ui/engine-overview-screen.tsx"
import { SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineOverviewStore } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/dashboard`, the operator's home, to the engine overview store. The store reads while
 * this page is open, and again on every hint that the mirror changed the old engine's tables. A
 * person below operator has no dashboard and goes to the app's home.
 */
export function DashboardView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  useEffect(() => operator ? engineOverviewStore.open() : undefined, [operator])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <EngineOverviewScreen
      overview={engineOverviewStore.overview.value}
      error={engineOverviewStore.error.value}
      onRetry={() => void engineOverviewStore.refresh()}
    />
  )
}
