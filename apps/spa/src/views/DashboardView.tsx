import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { EngineOverviewScreen } from "@ui/engine-overview-screen.tsx"
import { runPath, SCREEN_PATHS } from "@ui/progressive.tsx"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { sessionState } from "../state/session.ts"

/**
 * The project name in a page's address. The router decodes only what `decodeURI` does, so a name
 * with an encoded reserved character is decoded here; an address that is not valid encoding stays
 * as written and the API finds no project of that name.
 */
export function projectParam(param: string): string {
  try {
    return decodeURIComponent(param)
  } catch {
    return param
  }
}

/**
 * Wires `/dashboard`, the operator's home, and `/dashboard/projects/:name`, one project's page, to
 * the engine overview store. The store reads while the page is open, and again on every hint that
 * the mirror changed the old engine's tables. A person below operator has no dashboard and goes to
 * the app's home.
 */
export function DashboardView({ project: param }: { project?: string }) {
  const [, navigate] = useLocation()
  const project = param === undefined ? null : projectParam(param)
  const operator = canOpenAdmin(sessionState.value.user?.role)
  useEffect(() => operator ? store.open(project) : undefined, [operator, project])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  // Until the open above runs, the store still holds the page shown before this one.
  const mine = store.scope.value === project
  return (
    <EngineOverviewScreen
      project={project}
      overview={mine ? store.overview.value : null}
      error={mine ? store.error.value : null}
      notFound={mine && store.notFound.value}
      onRetry={() => void store.refresh()}
      navigate={navigate}
      links={{ runHref: runPath, navigate }}
    />
  )
}
