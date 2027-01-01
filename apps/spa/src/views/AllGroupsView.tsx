import { useEffect } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { canOpenAdmin } from "@domain/identity"
import { AllGroupsScreen } from "@ui/all-groups-screen.tsx"
import { RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { singleKeys } from "@platform/shortcuts.ts"
import { allGroupsStore as store } from "../state/engine-projects.ts"
import { selectionStore } from "../state/selection.ts"
import { allMyGroups } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"

const network = createOnlineStatus()

/**
 * Wires `/limits/groups` to the projects list read without `?group=`: every group the person sees,
 * through a store of its own with no group selected, read while the page is open and again on
 * every hint that the mirror changed, so the rail's group choice never narrows it. A row chooses
 * its group in the rail's picker and opens Limits; a row of no group only opens Limits. A person
 * below operator goes to the app's home.
 */
export function AllGroupsView() {
  const [, navigate] = useLocation()
  const operator = canOpenAdmin(sessionState.value.user?.role)
  useEffect(() => operator ? store.open() : undefined, [operator])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers with the time it was taken (`readAt`).
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  const engine = store.engine.value
  return (
    <AllGroupsScreen
      read={store.projects.value === null || engine === null ? null : {
        pause: engine.pause,
        pauseUntil: engine.pauseUntil,
        groups: store.groups.value,
        groupLimits: store.groupLimits.value,
        accounts: store.accounts.value,
      }}
      failure={store.failure.value}
      onRetry={() => void store.refresh()}
      online={online}
      readAt={store.readAt.value}
      onOpen={(group) => {
        if (group !== null) {
          void selectionStore.select(group)
          allMyGroups.value = false
        }
        navigate(RINGMASTER_PATHS.limits)
      }}
      singleKeys={singleKeys.on.value}
    />
  )
}
