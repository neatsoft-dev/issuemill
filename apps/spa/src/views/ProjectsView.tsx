import { useEffect } from "preact/hooks"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { Redirect, useLocation } from "wouter-preact"
import { canOpenAdmin } from "@domain/identity"
import { singleKeys } from "@platform/shortcuts.ts"
import { ProjectsScreen } from "@ui/projects-screen.tsx"
import { projectPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { engineProjectsStore as store } from "../state/engine-projects.ts"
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
  const [, navigate] = useLocation()
  useEffect(() => operator ? store.open() : undefined, [operator])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <ProjectsScreen
      projects={store.projects.value}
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
