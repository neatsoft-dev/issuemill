import { signal } from "@preact/signals"
import { useEffect, useMemo } from "preact/hooks"
import { Redirect, useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { projectLabel } from "@domain/engine"
import { canOpenAdmin, canSteerEngine } from "@domain/identity"
import { runPath, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { LEAD_LIMIT_ID, ProjectScreen } from "@ui/project-screen.tsx"
import { leadLimitNote, stopAllMessage } from "@ui/project-text.ts"
import { singleKeys } from "@platform/shortcuts.ts"
import { appText, languages } from "../i18n.ts"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { createLeadLimit, type LeadLimit, stopProjectRuns } from "../state/project-actions.ts"
import { createProjectGroup, type ProjectGroup } from "../state/project-account.ts"
import { createProjectReview, type ProjectReview } from "../state/project-review.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"

const network = createOnlineStatus()

/** The toast after a lead limit change; a later change replaces it. */
const LEAD_LIMIT_TOAST = `lead-limit-set`
/** The toast after a group move; a later move replaces it. */
const GROUP_TOAST = `group-set`
/** The toast after a daily review change; a later change replaces it. */
const REVIEW_TOAST = `review-set`

/**
 * What the palette and the shortcuts reach on the open project's page: the lead limit, and the
 * "Stop all runs" confirmation while the project has runs going and the browser is online. `null`
 * on every other page.
 */
export const projectPageActions = signal<
  { focusLeadLimit(): void; openStopAll(): void; stopAll: boolean } | null
>(null)

/** The project whose "Stop all runs" asks for confirmation now, and those with stops on the way. */
const stopConfirm = signal<string | null>(null)
const stopping = signal<ReadonlySet<string>>(new Set())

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

function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
}

function focusLeadLimit(): void {
  document.getElementById(LEAD_LIMIT_ID)?.focus()
}

/**
 * Saves a lead limit change with the page's own `limit` and, once it lands, says so in a toast with
 * Undo. Undo sets the limit back the same way, with the two numbers swapped, so its own toast offers
 * to undo it again. A limit that was that number already, set in another tab, gets no Undo: undoing
 * would put back a number this page never had confirmed.
 */
async function changeLeadLimit(limit: LeadLimit, next: number, known: number): Promise<void> {
  const outcome = await limit.set(next, known)
  if (!outcome) return
  const shown = outcome.to || appText(`Project.unlimited`)
  if (outcome.already) {
    toasts.success({
      id: LEAD_LIMIT_TOAST,
      title: appText(`Project.leadLimitIs`, { limit: shown }),
      body: appText(`Project.leadLimitAlready`),
      dataE2E: `lead-limit-toast`,
    })
    return
  }
  toasts.success({
    id: LEAD_LIMIT_TOAST,
    title: appText(`Project.leadLimitSet`, { limit: shown }),
    body: leadLimitNote(outcome, languages.translator.peek()),
    dataE2E: `lead-limit-toast`,
    action: {
      label: appText(`Project.undo`),
      dataE2E: `lead-limit-undo`,
      onAction: () => void changeLeadLimit(limit, outcome.from, outcome.to),
    },
  })
}

/** Moves the project to `group` and, once it lands, says where in a toast. */
async function moveGroup(
  control: ProjectGroup,
  group: string,
  expected: string | null,
  label: string,
): Promise<{ ok: boolean; conflict: boolean }> {
  const result = await control.set(group, expected)
  if (!result.change) return { ok: false, conflict: result.conflict }
  toasts.success({
    id: GROUP_TOAST,
    title: appText(`Project.groupSet`, { group: label }),
    body: appText(`Project.groupNext`),
    dataE2E: `group-toast`,
  })
  return { ok: true, conflict: false }
}

/** Turns the daily review on or off and, once it lands, says so in a toast. */
async function changeReview(review: ProjectReview, on: boolean): Promise<void> {
  const change = await review.set(on)
  if (!change) return
  const body = change.on ? appText(`Project.reviewSetOn`) : appText(`Project.reviewSetOff`)
  toasts.success({ id: REVIEW_TOAST, body })
}

/** What "Stop all runs" calls, swapped in tests. */
export const stopAllCalls: { request: typeof stopProjectRuns } = {
  request: (project, runs) => stopProjectRuns(project, runs),
}

/** Asks each of the project's runs going now to wrap up and stop, then says how that went. */
async function stopAll(project: string): Promise<void> {
  if (stopping.peek().has(project)) return
  stopping.value = new Set(stopping.peek()).add(project)
  try {
    const result = await stopAllCalls.request(project, store.overview.peek()?.running ?? [])
    const message = stopAllMessage(result, languages.translator.peek())
    // The toast may show on another project's page, so it names its project.
    toasts[message.tone]({
      title: projectLabel(project),
      body: message.text,
      dataE2E: `project-stop-toast`,
    })
    void store.refresh()
  } finally {
    const others = new Set(stopping.peek())
    others.delete(project)
    stopping.value = others
    if (stopConfirm.peek() === project) stopConfirm.value = null
  }
}

/**
 * Wires `/projects/:name`, one project's page, to the engine overview store: it
 * reads while the page is open and again on every hint that the mirror changed the old engine's
 * tables. The lead limit applies as it changes ({@link createLeadLimit}); "Stop all runs" asks first. A
 * person below operator has no engine pages and goes to the app's home.
 */
export function ProjectView({ name }: { name: string }) {
  const [, navigate] = useLocation()
  const project = projectParam(name)
  const role = sessionState.value.user?.role
  const operator = canOpenAdmin(role)
  const canEdit = canSteerEngine(role)
  useEffect(() => operator ? store.open(project) : undefined, [operator, project])
  useEffect(() => network.watch(), [])
  // A late save must not offer Undo after a project or permission change.
  const leadLimit = useMemo(() => createLeadLimit(project), [project, canEdit])
  const group = useMemo(() => createProjectGroup(project), [project, canEdit])
  const review = useMemo(() => createProjectReview(project), [project, canEdit])
  useEffect(() => () => {
    leadLimit.dispose()
    group.dispose()
    review.dispose()
    stopConfirm.value = null
    toasts.remove(LEAD_LIMIT_TOAST)
    toasts.remove(GROUP_TOAST)
    toasts.remove(REVIEW_TOAST)
  }, [leadLimit, group, review])
  // Until the open above runs, the store still holds the page shown before this one.
  const mine = store.scope.value === project
  const overview = mine ? store.overview.value : null
  const online = network.online.value
  const canStop = online && (overview?.running.length ?? 0) > 0
  useEffect(() => {
    if (!canEdit) return
    projectPageActions.value = {
      focusLeadLimit,
      openStopAll: () => stopConfirm.value = canStop ? project : null,
      stopAll: canStop,
    }
    return () => projectPageActions.value = null
  }, [canEdit, canStop, project])
  if (!operator) return <Redirect to={SCREEN_PATHS.home} replace />
  return (
    <ProjectScreen
      canEdit={canEdit}
      project={project}
      overview={overview}
      failure={mine ? store.failure.value : null}
      readAt={mine ? store.readAt.value : null}
      notFound={mine && store.notFound.value}
      onRetry={() => void store.refresh()}
      online={online}
      leadLimit={{ value: leadLimit.value.value, message: leadLimit.message.value }}
      onLeadLimit={(next) => void changeLeadLimit(leadLimit, next, overview?.leadLimit ?? 0)}
      group={{ value: group.value.value, message: group.message.value }}
      onGroup={(target) =>
        moveGroup(
          group,
          target,
          overview?.account?.group?.id ?? null,
          overview?.account?.groups.find((item) => item.id === target)?.name ?? target,
        )}
      review={{ pending: review.pending.value, message: review.message.value }}
      onReview={(on) => void changeReview(review, on)}
      stopConfirm={stopConfirm.value === project}
      onStopConfirm={(open) => stopConfirm.value = open ? project : null}
      stopping={stopping.value.has(project)}
      onStopAll={() => void stopAll(project)}
      runHref={runPath}
      onOpenUrl={openUrl}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
    />
  )
}
