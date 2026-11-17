/**
 * Limits (spy4x/ringmaster#288): what the lead may spend and run, set from one page. The daily
 * budget comes first, an inline field that saves once on Enter or blur; then one row per project
 * with its lead limit, a stepper that applies each step at once. No control saves a value the owner
 * did not change. `j` and `k` move between the controls.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { SettingGroup, SettingList, SettingRow } from "@spy4x/preact-ui/setting-row"
import { projectLabel, type ProjectListRow } from "@domain/engine"
import { usdMicros } from "./engine-overview-text.ts"
import { LINK } from "./engine-parts.tsx"
import { BudgetField } from "./budget-field.tsx"
import { LIMITS_TEXT as T } from "./limits-text.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import { type Navigate, PROJECT_NEW_PATH } from "./progressive.tsx"
import type { LeadLimitState } from "./project-screen.tsx"
import { LEAD_LIMIT_MAX } from "./project-text.ts"

/** A link or button alone on its line, or inline: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/**
 * A link inside a row: accent, underlined on hover (ui-layout "Links inside rows"). The accent text
 * utility is `text-primary`: the theme has no `text-accent`.
 */
const ROW_LINK =
  `rounded-xs text-primary underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`

/** `data-e2e` of the budget's inline field, around its edit button and its text field. */
export const BUDGET_EDIT = `limits-budget-edit`

/** The id of the offline line every control points at while offline. */
export const LIMITS_OFFLINE_ID = `limits-offline`

/** The id of a project's lead limit spinbutton, which focus returns to after its Undo. */
export const leadLimitId = (name: string): string => `limits-lead-${encodeURIComponent(name)}`

/** The daily budget and today's spend. */
export interface LimitsBudget {
  /** The daily budget, in whole dollars. */
  budgetUsd: number
  /** Today's spend, in micros (millionths of a dollar). */
  todayMicros: number
}

export interface LimitsScreenProps {
  /** The daily budget and today's spend, or `null` while none has arrived. */
  budget: LimitsBudget | null
  /** Why the last read of the budget failed, or `null`. */
  budgetError: string | null
  onRetryBudget: () => void
  /**
   * Saves `next` as the daily budget over the one shown. Resolves with the words of a refusal, which
   * keep the field open, or `null` once it landed.
   */
  onBudget: (next: number) => Promise<string | null>
  /** Every project's row, in the API's order, or `null` while none has arrived. */
  projects: ProjectListRow[] | null
  /** Why the last read of the projects failed, or `null`. */
  projectsError: string | null
  onRetryProjects: () => void
  /** Where `name`'s lead limit stands while the page changes it. */
  leadLimitOf: (name: string) => LeadLimitState
  /** Sets `name`'s lead limit to `next`, at once. */
  onLeadLimit: (name: string, next: number) => void
  /** Whether the browser has a network; offline every control is disabled. */
  online: boolean
  /** A project's page. */
  projectHref: (name: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** The Limits page; see the module's comment. */
export function LimitsScreen(props: LimitsScreenProps): JSX.Element {
  const { budget, budgetError, projects, projectsError, online, singleKeys = true } = props
  const page = useRef<HTMLDivElement>(null)
  useHotkeys([
    { keys: `j`, handler: () => moveFocus(page.current, 1) },
    { keys: `k`, handler: () => moveFocus(page.current, -1) },
  ], { enabled: singleKeys })
  const pending = budget === null && budgetError === null && projects === null &&
    projectsError === null
  return (
    <div ref={page}>
      <Stack gap="lg">
        <PageHeader title={T.title} subtitle={T.subtitle} titleDataE2E="page-title" />
        {online
          ? null
          : (
            <p id={LIMITS_OFFLINE_ID} class="text-sm text-muted" data-e2e="limits-offline">
              {T.offline}
            </p>
          )}
        {pending ? <Loading rows={4} /> : (
          <>
            <SettingGroup title={T.budgetTitle} description={T.budgetHelp} dataE2E="limits-budget">
              {budget !== null
                ? <BudgetList {...props} budget={budget} />
                : budgetError !== null
                ? <ReadError message={T.budgetError} onRetry={props.onRetryBudget} />
                : <Loading rows={1} />}
            </SettingGroup>
            <SettingGroup title={T.leadTitle} description={T.leadHelp} dataE2E="limits-leads">
              {projects !== null
                ? (
                  <>
                    {projectsError !== null && online
                      ? <ReadError message={T.projectsError} onRetry={props.onRetryProjects} />
                      : null}
                    <LeadList {...props} projects={projects} />
                  </>
                )
                : projectsError !== null
                ? <ReadError message={T.projectsError} onRetry={props.onRetryProjects} />
                : <Loading rows={3} />}
            </SettingGroup>
          </>
        )}
      </Stack>
    </div>
  )
}

/**
 * Focuses the next (`by` 1) or previous (-1) limit on the page: the budget's edit button, then each
 * project's stepper. With none focused, `j` takes the first and `k` the last; the ends do not wrap.
 */
function moveFocus(page: HTMLElement | null, by: 1 | -1): void {
  if (!page) return
  const controls = [
    ...page.querySelectorAll<HTMLElement>(
      `[data-e2e="${BUDGET_EDIT}"] button:not(:disabled), [role="spinbutton"]`,
    ),
  ]
  if (controls.length === 0) return
  const at = controls.indexOf(page.ownerDocument.activeElement as HTMLElement)
  const next = at < 0
    ? (by > 0 ? 0 : controls.length - 1)
    : Math.min(controls.length - 1, Math.max(0, at + by))
  controls[next].focus()
}

/** Nothing for {@link SKELETON_DELAY_MS}, then `rows` skeleton rows. */
function Loading({ rows }: { rows: number }): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={T.loading} data-e2e="limits-loading">
      {shown ? <LoadingSkeleton rows={rows} /> : null}
    </div>
  )
}

function ReadError(
  { message, onRetry }: { message: string; onRetry: () => void },
): JSX.Element {
  return (
    <div class="flex flex-col items-start gap-3" data-e2e="limits-error">
      {/* As wide as the cards and lined up with Try again, not a centred narrower box. */}
      <ErrorState message={message} class="mx-0 max-w-none self-stretch text-start" />
      <Button variant="secondary" onClick={onRetry} class={TAP}>{T.retry}</Button>
    </div>
  )
}

/** The ids a control points at: the offline line while offline, then its own message. */
const describedBy = (online: boolean, message: string | null, messageId: string) =>
  [online ? null : LIMITS_OFFLINE_ID, message ? messageId : null].filter(Boolean).join(` `) ||
  undefined

/**
 * "Daily budget · $42 spent today · [$300]": the budget's field, shared with Spend
 * ({@link BudgetField}).
 */
function BudgetList(
  { budget, online, onBudget }: LimitsScreenProps & { budget: LimitsBudget },
): JSX.Element {
  return (
    <SettingList>
      <SettingRow
        label={T.budgetLabel}
        // Its own direction, so an Arabic page reads "$42 spent today" whole and in order.
        value={
          <span dir="auto" data-e2e="limits-spent">
            {T.spentToday(usdMicros(budget.todayMicros))}
          </span>
        }
        action={
          <BudgetField
            budgetUsd={budget.budgetUsd}
            online={online}
            onBudget={onBudget}
            dataE2E={BUDGET_EDIT}
          />
        }
        dataE2E="limits-budget-row"
      />
    </SettingList>
  )
}

/** One row per project, in the API's order, or how to add the first one. */
function LeadList(
  props: LimitsScreenProps & { projects: ProjectListRow[] },
): JSX.Element {
  const { projects, navigate } = props
  if (projects.length === 0) {
    return (
      // Inside a card of its own, as wide as the budget's, never a dashed box beside it.
      <Card data-e2e="limits-empty">
        <EmptyState
          inset
          title={T.emptyTitle}
          description={T.emptyBody}
          headingLevel={3}
          action={
            <Link
              class={`${LINK} ${TAP} inline-flex items-center`}
              href={PROJECT_NEW_PATH}
              navigate={navigate}
            >
              {T.addProject}
            </Link>
          }
        />
      </Card>
    )
  }
  return (
    // A long project name wraps, at most to two lines, instead of pushing the stepper away.
    <div class="[&_dt]:line-clamp-2 [&_dt]:wrap-anywhere">
      <SettingList>
        {projects.map((project) => <LeadRow key={project.name} {...props} project={project} />)}
      </SettingList>
    </div>
  )
}

/** "financy · 2 running · View project · − 3 +", the API's words under it after a refusal. */
function LeadRow(
  { project, online, leadLimitOf, onLeadLimit, projectHref, navigate }: LimitsScreenProps & {
    project: ProjectListRow
  },
): JSX.Element {
  const format = useFormat()
  const name = projectLabel(project.name)
  const state = leadLimitOf(project.name)
  const id = leadLimitId(project.name)
  return (
    <SettingRow
      label={name}
      value={
        <span class="flex flex-col gap-2">
          <span class="flex flex-wrap items-center gap-x-1">
            <span data-e2e="limits-running">
              {T.running(project.running, format.number(project.running))}
            </span>
            {/* On a phone the link wraps under the count, so the dot would end a line alone. */}
            <span aria-hidden="true" class="hidden sm:inline">·</span>
            <Link
              class={`${ROW_LINK} ${TAP} inline-flex items-center`}
              href={projectHref(project.name)}
              navigate={navigate}
              aria-label={T.viewProjectLabel(name)}
              data-e2e="limits-view-project"
            >
              {T.viewProject}
            </Link>
          </span>
          {state.message
            ? (
              <span id={`${id}-message`}>
                <ErrorState message={state.message} dataE2E="limits-lead-message" />
              </span>
            )
            : null}
        </span>
      }
      action={
        <NumberStepper
          id={id}
          value={state.value ?? project.leadLimit}
          onChange={(next) => onLeadLimit(project.name, next)}
          max={LEAD_LIMIT_MAX}
          zeroLabel={T.off}
          disabled={!online}
          label={T.leadLimitOf(name)}
          aria-describedby={describedBy(online, state.message, `${id}-message`)}
        />
      }
      dataE2E="limits-row"
    />
  )
}
