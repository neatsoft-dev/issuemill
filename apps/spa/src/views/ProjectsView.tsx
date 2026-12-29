import { useEffect, useLayoutEffect, useMemo } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { ProjectsScreen } from "@ui/projects-screen.tsx"
import { projectPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineProjectsStore as store } from "../state/engine-projects.ts"
import { dashboardScope } from "../state/now-scope.ts"
import { leadLimitId } from "@ui/limits-parts.tsx"
import {
  createLimitsPage,
  LIMITS_LEAD_TOAST,
  limitsLeadLimitHttp,
} from "../state/limits-actions.ts"
import { toasts } from "../state/toasts.ts"
import { sessionState } from "../state/session.ts"

/** Whether the device is online: going offline reads again, so the device's copy shows. */
const network = createOnlineStatus()

/**
 * Wires `/projects` to the projects store. The store reads every project while the page is open,
 * and again on every hint that the mirror changed the old engine's tables. `c` (Add project) is
 * bound by the SPA's shortcut rows, except while the server refuses the projects. A person below operator goes to the app's home.
 */
export function ProjectsView() {
  const operator = canOpenAdmin(sessionState.value.user?.role)
  const projects = store.projects.value
  const page = useMemo(() =>
    createLimitsPage({
      leadLimit: limitsLeadLimitHttp,
      toast: (toast) => toasts.success(toast),
      focusLeadLimit: (name) => document.getElementById(leadLimitId(name))?.focus(),
    }), [])
  useEffect(() => () => {
    page.dispose()
    toasts.remove(LIMITS_LEAD_TOAST)
  }, [page])
  const [, navigate] = useLocation()
  useLayoutEffect(() => operator ? store.open() : undefined, [operator])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <ProjectsScreen
      scope={dashboardScope.value}
      projects={projects}
      online={online}
      canEdit={canSteerEngine(sessionState.value.user?.role)}
      changes={store.changes.value}
      leadLimitOf={(name) => {
        const limit = page.leadLimit(name)
        return { value: limit.value.value, message: limit.message.value }
      }}
      onLeadLimit={(name, next, known) => void page.changeLeadLimit(name, next, known)}
      liveMessageOf={(name) => page.liveMessage(name).value}
      onLive={(name, live) => page.changeLive(name, live)}
      accounts={store.accounts.value}
      failure={store.failure.value}
      readAt={store.readAt.value}
      onRetry={() => void store.refresh()}
      projectHref={projectPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
