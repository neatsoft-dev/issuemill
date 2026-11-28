import { useEffect, useMemo } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { canOpenAdmin } from "@domain/identity"
import {
  BUDGET_EDIT,
  CEILING_ID,
  groupLimitEdit,
  leadLimitId,
  LimitsScreen,
  LOAD_BUTTON,
} from "@ui/limits-screen.tsx"
import { projectPath, SCREEN_PATHS } from "@ui/progressive.tsx"
import { singleKeys } from "@platform/shortcuts.ts"
import { engineOverviewStore as overviewStore } from "../state/engine-overview.ts"
import { engineProjectsStore as projectsStore } from "../state/engine-projects.ts"
import { createBudget } from "../state/budget-actions.ts"
import { createGroupLimits, groupLimitHttp } from "../state/group-limit-actions.ts"
import {
  createLimitsPage,
  LIMITS_ENGINE_TOAST,
  LIMITS_LEAD_TOAST,
  limitsBudgetHttp,
  limitsLeadLimitHttp,
} from "../state/limits-actions.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"

const network = createOnlineStatus()

/** A new Limits page's lead limit savers, wired to the app's toasts, steppers and reads. */
const openLimitsPage = () =>
  createLimitsPage({
    leadLimit: limitsLeadLimitHttp,
    toast: (toast) => toasts.success(toast),
    focusLeadLimit: (name) => document.getElementById(leadLimitId(name))?.focus(),
    focusCeiling: () => document.getElementById(CEILING_ID)?.focus(),
    focusLoadLimits: () =>
      document.querySelector<HTMLElement>(`[data-e2e="${LOAD_BUTTON}"]`)?.focus(),
    budgetUsd: () => overviewStore.overview.peek()?.banner.budgetUsd ?? 0,
  })

/** A new Limits page's budget saver: Spend's, with Undo focusing the budget's field. */
const openBudget = () =>
  createBudget({
    ...limitsBudgetHttp,
    focus: () => document.querySelector<HTMLElement>(`[data-e2e="${BUDGET_EDIT}"] button`)?.focus(),
  })

/** A new Limits page's group limit saver, with Undo focusing that group's field. */
const openGroupLimits = () =>
  createGroupLimits({
    ...groupLimitHttp,
    focus: (group) =>
      document.querySelector<HTMLElement>(`[data-e2e="${groupLimitEdit(group)}"] button`)?.focus(),
  })

/**
 * Wires `/limits` to two reads: the overview of all projects (the budget and today's spend, the
 * store Now shares) and the projects list (each lead limit, live switch and its runs going, and the
 * engine's own pause, lead ceiling and load limits, each group's daily limit, and who changed each
 * setting last), both read while the page is open and again on every hint that the mirror changed.
 * The page's savers are its own, made when it opens and disposed when it closes
 * ({@link createLimitsPage}, Spend's {@link createBudget} and {@link createGroupLimits}). A person
 * below operator goes to the app's home.
 */
export function LimitsView() {
  const [, navigate] = useLocation()
  const operator = canOpenAdmin(sessionState.value.user?.role)
  useEffect(() => operator ? overviewStore.open(null) : undefined, [operator])
  useEffect(() => operator ? projectsStore.open() : undefined, [operator])
  useEffect(() => network.watch(), [])
  const page = useMemo(openLimitsPage, [])
  const budgetSaver = useMemo(openBudget, [])
  const groupLimitSaver = useMemo(openGroupLimits, [])
  useEffect(() => () => {
    page.dispose()
    toasts.remove(LIMITS_LEAD_TOAST)
    toasts.remove(LIMITS_ENGINE_TOAST)
  }, [page])
  useEffect(() => () => budgetSaver.dispose(), [budgetSaver])
  useEffect(() => () => groupLimitSaver.dispose(), [groupLimitSaver])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  // Until the open above runs, the store may still hold a project's page.
  const all = overviewStore.scope.value === null
  const overview = all ? overviewStore.overview.value : null
  const budget = overview
    ? { budgetUsd: overview.banner.budgetUsd, todayMicros: overview.banner.todayMicros }
    : null
  const projects = projectsStore.projects.value
  const engine = projectsStore.engine.value
  return (
    <LimitsScreen
      budget={budget}
      budgetError={all ? overviewStore.error.value : null}
      onRetryBudget={() => void overviewStore.refresh()}
      onBudget={(next) => budgetSaver.change(next, budget?.budgetUsd ?? 0)}
      projects={projects}
      projectsError={projectsStore.error.value}
      onRetryProjects={() => void projectsStore.refresh()}
      leadLimitOf={(name) => {
        const limit = page.leadLimit(name)
        return { value: limit.value.value, message: limit.message.value }
      }}
      onLeadLimit={(name, next) =>
        void page.changeLeadLimit(
          name,
          next,
          projects?.find((row) => row.name === name)?.leadLimit ?? 0,
        )}
      engine={engine}
      changes={projectsStore.changes.value}
      accounts={projectsStore.accounts.value}
      groups={projectsStore.groups.value}
      groupLimits={projectsStore.groupLimits.value}
      onGroupLimit={(group, next) => {
        const row = projectsStore.groupLimits.value.find((item) => item.id === group)
        return groupLimitSaver.change(group, row?.name ?? group, next, row?.limitUsd ?? 0)
      }}
      onAssignAccount={(account, group) =>
        void page.assignAccount(
          account,
          group,
          projectsStore.groups.value.find((item) => item.id === group)?.name ?? group,
        )}
      assignMessage={page.assignMessage.value}
      pauseMessage={page.pauseMessage.value}
      onPause={(reason) => page.changePause(reason, engine?.pause ?? null)}
      ceilingState={{ value: page.ceiling.value.value, message: page.ceiling.message.value }}
      onCeiling={(next) => void page.changeCeiling(next, engine?.ceiling ?? 0)}
      onLoadLimits={(next, base) => page.changeLoadLimits(next, base)}
      loadLimitsMessage={page.loadLimitsMessage.value}
      liveMessageOf={(name) => page.liveMessage(name).value}
      onLive={(name, live) => page.changeLive(name, live)}
      online={network.online.value}
      projectHref={projectPath}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
