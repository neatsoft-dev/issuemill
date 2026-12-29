import { useEffect, useLayoutEffect, useMemo } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { CEILING_ID, groupLimitEdit, LimitsScreen, LOAD_BUTTON } from "@ui/limits-screen.tsx"
import { SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { singleKeys } from "@platform/shortcuts.ts"
import { engineProjectsStore as projectsStore } from "../state/engine-projects.ts"
import { enginePushesStore as pushesStore } from "../state/engine-pushes.ts"
import { createGroupLimits, groupLimitHttp } from "../state/group-limit-actions.ts"
import {
  createLimitsPage,
  LIMITS_ENGINE_TOAST,
  limitsLeadLimitHttp,
} from "../state/limits-actions.ts"
import { dashboardScope } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"

const network = createOnlineStatus()

/** A new Limits page's setting savers, wired to the app's toasts, steppers and reads. */
const openLimitsPage = () =>
  createLimitsPage({
    leadLimit: limitsLeadLimitHttp,
    toast: (toast) => toasts.success(toast),
    removeToast: toasts.remove,
    focusCeiling: () => document.getElementById(CEILING_ID)?.focus(),
    focusLoadLimits: () =>
      document.querySelector<HTMLElement>(`[data-e2e="${LOAD_BUTTON}"]`)?.focus(),
  })

/** A new Limits page's group limit saver, with Undo focusing that group's field. */
const openGroupLimits = () =>
  createGroupLimits({
    ...groupLimitHttp,
    focus: (group) =>
      document.querySelector<HTMLElement>(`[data-e2e="${groupLimitEdit(group)}"] button`)?.focus(),
  })

/**
 * Wires `/limits` to the projects list (the
 * engine's own pause, lead ceiling and CPU limit, each group's daily limit, and who changed each
 * setting last), read while the page is open and again on every hint that the mirror changed. For
 * an administrator it reads the push state too, on the same hints, and offers a test push
 * ({@link pushesStore}); an operator's page has no Pushes group and never reads it. The
 * page's savers are its own, made when it opens and disposed when it closes
 * ({@link createLimitsPage} and {@link createGroupLimits}). A person below operator goes to the
 * app's home.
 */
export function LimitsView() {
  const [, navigate] = useLocation()
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  const admin = canSteerEngine(role)
  useLayoutEffect(() => operator ? projectsStore.open() : undefined, [operator])
  useEffect(() => admin ? pushesStore.open() : undefined, [admin])
  useEffect(() => network.watch(), [])
  const page = useMemo(openLimitsPage, [])
  const groupLimitSaver = useMemo(openGroupLimits, [])
  useEffect(() => () => {
    page.dispose()
    toasts.remove(LIMITS_ENGINE_TOAST)
  }, [page])
  useEffect(() => () => groupLimitSaver.dispose(), [groupLimitSaver])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  const projects = projectsStore.projects.value
  const engine = projectsStore.engine.value
  return (
    <LimitsScreen
      scope={dashboardScope.value}
      canEditPriorities={admin}
      projects={projects}
      projectsFailure={projectsStore.failure.value}
      readAt={projectsStore.readAt.value}
      onRetryProjects={() => void projectsStore.refresh()}
      engine={engine}
      changes={projectsStore.changes.value}
      accounts={projectsStore.accounts.value}
      groups={projectsStore.groups.value}
      groupLimits={projectsStore.groupLimits.value}
      onGroupLimit={(group, next, opened) => {
        const row = projectsStore.groupLimits.value.find((item) => item.id === group)
        return groupLimitSaver.change(group, row?.name ?? group, next, opened)
      }}
      onAssignAccount={(account, group) =>
        void page.assignAccount(
          account,
          group,
          projectsStore.groups.value.find((item) => item.id === group)?.name ?? group,
        )}
      assignMessage={page.assignMessage.value}
      pauseMessage={page.pauseMessage.value}
      onPause={(reason, until, seen) => page.changePause(reason, seen, until ?? null)}
      accountPauseMessageOf={(account) => page.accountPauseMessage(account).value}
      onAccountPause={(account, reason, until, seen) =>
        page.changeAccountPause(account, reason, seen, until ?? null)}
      ceilingState={{ value: page.ceiling.value.value, message: page.ceiling.message.value }}
      onCeiling={(next) => void page.changeCeiling(next, engine?.ceiling ?? 0)}
      onLoadLimits={(next, base) => page.changeLoadLimits(next, base)}
      loadLimitsMessage={page.loadLimitsMessage.value}
      pushes={admin
        ? {
          status: pushesStore.status.value,
          failure: pushesStore.failure.value,
          onRetry: () => void pushesStore.refresh(),
          onTest: () => void pushesStore.sendTestPush(),
          testPending: pushesStore.testPending.value,
          testMessage: pushesStore.testMessage.value,
        }
        : undefined}
      online={network.online.value}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
