import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { EngineRunScreen } from "@ui/engine-run-screen.tsx"
import { RINGMASTER_PATHS, runPath, SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineRunStore } from "../state/engine-run.ts"
import { sessionState } from "../state/session.ts"

/**
 * Wires `/runs/:id`, one run of the old engine, to the run store. The store reads while this page
 * is open, and again on every hint that the mirror changed the old engine's tables, so the status,
 * the activity line and the cost follow the run. A person below operator goes to the app's home.
 */
export function RunView({ id }: { id: string }) {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const [, navigate] = useLocation()
  useEffect(() => operator ? engineRunStore.open(id) : undefined, [operator, id])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <EngineRunScreen
      run={engineRunStore.run.value}
      error={engineRunStore.error.value}
      missing={engineRunStore.missing.value}
      onRetry={() => void engineRunStore.refresh()}
      overviewHref={RINGMASTER_PATHS.now}
      runHref={runPath}
      navigate={navigate}
    />
  )
}
