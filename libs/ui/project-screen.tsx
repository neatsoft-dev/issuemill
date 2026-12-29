/**
 * A project's page (spy4x/ringmaster-prototype#287): how loaded the project is, and how many runs the lead may
 * start there. Under the header come the lead limit, a stepper that applies at once, the runs going
 * now and "Needs you" (Now's rows), the queue with the blocked items first, and the newest runs.
 * Under it the account the project's runs sign in as, picked from the host's sign-ins, and
 * the daily review's switch.
 * `l` focuses the lead limit; its arrows step it and `0` removes the cap. "Stop all runs", in the
 * More actions menu, asks first. Its words are the `app` catalog's `Project.*` keys; money and
 * counts are in the person's region format.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { DependencyGraph } from "@spy4x/preact-charts/dependency-graph"
import { IconChevronDown } from "@spy4x/preact-icons"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { ConfirmDialog } from "@spy4x/preact-ui/confirm-dialog"
import { DropdownItem } from "@spy4x/preact-ui/dropdown"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { Rich } from "@spy4x/preact-ui/i18n"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { isolate, Isolated } from "@spy4x/preact-ui/bdi"
import { Notice } from "@spy4x/preact-ui/notice"
import { NumberStepper } from "@spy4x/preact-ui/number-stepper"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  type EngineOverview,
  type EngineQueueItem,
  type EngineRun,
  githubHref,
  issueUrl,
  projectLabel,
  waitingKey,
} from "@domain/engine"
import {
  centsMicros,
  duration,
  issueNumber,
  modeName,
  queueSource,
  queueStatus,
  runLabel,
} from "./engine-overview-text.ts"
import {
  EngineStatus,
  InlineLinks,
  IssueLink,
  LINK,
  OfflineCopy,
  OfflinePage,
  ReadFailure,
} from "./engine-parts.tsx"
import {
  type CursorProps,
  type CursorRow,
  CursorRowBox,
  ROW,
  RunRow,
  WaitingLine,
  waitingTarget,
} from "./engine-rows.tsx"
import { AccountLabel } from "./account-label.tsx"
import { useAppText } from "./shell/i18n.ts"
import { SKELETON_DELAY_MS } from "./now-text.ts"
import {
  type Navigate,
  PROJECT_NEW_PATH,
  RINGMASTER_PATHS,
  ScreenForm,
} from "./shell/progressive.tsx"
import { LEAD_LIMIT_MAX, queueOrder, RECENT_RUNS_SHOWN } from "./project-text.ts"
import { type QueueRelations, queueRelations } from "./project-relations.ts"

/**
 * Under an account notice: with its block's `gap-2` it makes 32 px, the same as the space above it
 * (the lead limit's empty message slot's `gap-2` plus the page's `gap-6`).
 */
const NOTICE_SPACE = `mb-6`

/** The Runs page filtered to `project`'s runs, as its `project` address parameter reads it. */
const runsOf = (project: string): string =>
  `${RINGMASTER_PATHS.runs}?project=${encodeURIComponent(project)}`

/** The id of the lead limit's spinbutton, which `l` and the palette focus. */
export const LEAD_LIMIT_ID = `project-lead-limit`

/** Where the lead limit stands while the page changes it. */
export interface LeadLimitState {
  /** The number the stepper shows while a change is being saved; `null` shows the page's own. */
  value: number | null
  /** Why the last change was not saved (the API's words, or the server-fault message), or `null`. */
  message: string | null
}

/** The id of the account picker's group, its help pointing at it. */
export const ACCOUNT_ID = `project-account`

/** Where the project's account stands while the page changes it. */
export interface AccountState {
  /** The account shown while a change is being saved; `null` shows the page's own. */
  value: string | null
  /** Why the last change was not saved, or `null`. */
  message: string | null
}

/** The id of the daily review's row, its help and its message pointing at it. */
export const REVIEW_ID = `project-review`

/** Where the daily review stands while the page changes it. */
export interface ReviewState {
  /** A change is on its way: the button is busy and refuses a second press. */
  pending: boolean
  /** Why the last change was not saved, or `null`. */
  message: string | null
}

export interface ProjectScreenProps {
  /** Whether this person can change project settings and stop runs. */
  canEdit: boolean
  /** The project's name, as the address has it. */
  project: string
  /** The project's last read, or `null` while none has arrived. Kept while offline. */
  overview: EngineOverview | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /**
   * When the device's copy shown was taken (ISO): the page says it is a copy, online or not.
   * `null` or left out: the overview shown is the server's answer, or none.
   */
  readAt?: string | null
  /** No project of this name has a page. */
  notFound: boolean
  /** Reads the project again. */
  onRetry: () => void
  /** Whether the browser has a network; offline the lead limit and Stop all runs cannot act. */
  online: boolean
  leadLimit: LeadLimitState
  /** Sets the lead limit to `next`, at once. */
  onLeadLimit: (next: number) => void
  /** The project's account while the page changes it; absent before the page wires it. */
  account?: AccountState
  /** Sets the project's account to `next`, at once. */
  onAccount?: (next: string) => void
  /** Puts a project of no group on `account` of `group`, at once; it joins that group. */
  onGroup?: (group: string, account: string) => void
  /** Where the daily review stands while the page changes it; absent before the page wires it. */
  review?: ReviewState
  /** Turns the project's daily review on (`true`) or off. */
  onReview?: (on: boolean) => void
  /** Whether the "Stop all runs" confirmation is open. */
  stopConfirm: boolean
  /** Opens or closes the "Stop all runs" confirmation. */
  onStopConfirm: (open: boolean) => void
  /** The stops are being sent. */
  stopping: boolean
  /** Stops every run of this project going now, once confirmed. */
  onStopAll: () => void
  /** A run's page. */
  runHref: (id: string) => string
  /** Opens a GitHub address in a new tab. */
  onOpenUrl: (url: string) => void
  navigate?: Navigate
  /** Whether single-key shortcuts (`l`, `j`, `k`, `o`) are on. */
  singleKeys?: boolean
}

/** A project's page; see the module's comment. */
export function ProjectScreen(props: ProjectScreenProps): JSX.Element {
  const { project, overview, failure, notFound, online, navigate } = props
  const t = useAppText()
  const back = { href: RINGMASTER_PATHS.projects, label: t.t(`Project.back`) }
  if (notFound) {
    return (
      <Stack gap="lg">
        <PageHeader
          title={t.t(`Project.notFoundTitle`)}
          back={back}
          navigate={navigate}
          titleDataE2E="project-title"
        />
        <div class="flex max-w-prose flex-col gap-4" data-e2e="project-missing">
          <p class="wrap-anywhere" dir="auto">{t.t(`Project.notFoundBody`, { name: project })}</p>
          <Link
            class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center self-start`}
            href={PROJECT_NEW_PATH}
            navigate={navigate}
          >
            {t.t(`Now.addProject`)}
          </Link>
        </div>
      </Stack>
    )
  }
  const running = overview?.running ?? []
  const repo = overview?.repo ? githubHref(`https://github.com/${overview.repo}`) : null
  const menu = [
    props.canEdit && online && running.length > 0
      ? (
        <DropdownItem
          key="stop"
          danger
          onClick={() => props.onStopConfirm(true)}
          dataE2E="project-stop-all"
        >
          {t.t(`Project.stopAll`)}
        </DropdownItem>
      )
      : null,
    repo
      ? (
        <DropdownItem key="github" onClick={() => props.onOpenUrl(repo)} dataE2E="project-github">
          {t.t(`Project.openOnGitHub`)}
        </DropdownItem>
      )
      : null,
  ].filter(Boolean)
  return (
    <Stack gap="lg">
      <PageHeader
        title={projectLabel(project)}
        subtitle={overview ? <LoadLine overview={overview} /> : undefined}
        subtitleDataE2E="project-load"
        back={back}
        navigate={navigate}
        menu={menu.length > 0 ? menu : undefined}
        menuDataE2E="project-more"
        titleDataE2E="project-title"
      />
      {overview !== null
        ? <ProjectBody {...props} overview={overview} />
        : !online
        ? <EmptyState title={t.t(`Project.offlineEmpty`)} />
        : failure !== null
        ? <SectionErrors failure={failure} onRetry={props.onRetry} />
        : <Loading />}
      {props.canEdit && props.stopConfirm && running.length > 0
        ? (
          <ConfirmDialog
            title={t.t(`Project.stopTitle`, { name: projectLabel(project) })}
            message={t.t(`Project.stopBody`, { count: running.length })}
            confirmLabel={t.t(`Project.stopConfirm`)}
            cancelLabel={t.t(`Project.cancel`)}
            tone="danger"
            busy={props.stopping}
            busyLabel={t.t(`Project.stopping`)}
            onConfirm={() => props.onStopAll()}
            onCancel={() => props.onStopConfirm(false)}
            dataE2E="project-stop-dialog"
            confirmDataE2E="project-stop-confirm"
          />
        )
        : null}
    </Stack>
  )
}

/**
 * "2 of 3 running · 7 queued · $112 7d", each part only when it says something; the spend is the
 * project's sessions over 7 × 24 hours, as the Projects list reads it.
 */
function LoadLine({ overview }: { overview: EngineOverview }): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const running = overview.running.length
  const limit = overview.leadLimit ?? 0
  const queued = overview.queue?.counts.queued ?? 0
  const spend = overview.spend7Micros ?? 0
  const parts = [
    limit > 0
      ? t.t(`Project.loadOf`, { count: running, limit })
      : running > 0
      ? t.t(`Project.loadRunningUnlimited`, { count: running })
      : t.t(`Project.loadUnlimited`),
    queued > 0 ? t.t(`Project.queued`, { count: queued }) : null,
    spend > 0 ? t.t(`Project.spend7`, { amount: centsMicros(spend, format.locale) }) : null,
  ]
  return <>{parts.filter(Boolean).join(` · `)}</>
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons shaped like the sections. */
function Loading(): JSX.Element {
  const t = useAppText()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={t.t(`Project.loading`)} data-e2e="project-loading">
      {shown
        ? (
          <Stack gap="lg">
            <LoadingSkeleton rows={1} />
            <LoadingSkeleton rows={3} />
            <LoadingSkeleton rows={5} />
          </Stack>
        )
        : null}
    </div>
  )
}

/** The read failed with nothing to show: each section's area says so, with Try again. */
function SectionErrors(
  { failure, onRetry }: { failure: `refused` | `unreachable`; onRetry: () => void },
): JSX.Element {
  const t = useAppText()
  const sections = [
    [`Project.refusedLeadLimit`, `Project.errorLeadLimit`],
    [`Project.refusedRunning`, `Project.errorRunning`],
    [`Project.refusedQueue`, `Project.errorQueue`],
    [`Project.refusedRecent`, `Project.errorRecent`],
  ]
  return (
    <>
      {sections.map(([refused, error]) => (
        <ReadError
          key={error}
          message={t.t(failure === `refused` ? refused : error)}
          onRetry={onRetry}
        />
      ))}
    </>
  )
}

/** A read failed: `message` says whether the server refused or could not be reached; Try again. */
function ReadError({ message, onRetry }: { message: string; onRetry: () => void }): JSX.Element {
  const t = useAppText()
  return (
    <ReadFailure
      message={message}
      onRetry={onRetry}
      retryLabel={t.t(`Now.retry`)}
      dataE2E="project-error"
    />
  )
}

function ProjectBody(props: ProjectScreenProps & { overview: EngineOverview }): JSX.Element {
  const { project, overview, failure, online, runHref, navigate, onOpenUrl, singleKeys = true } =
    props
  const t = useAppText()
  const now = Date.parse(overview.now)
  const stepper = useRef<HTMLDivElement>(null)
  useHotkeys([{
    keys: `l`,
    handler: () => stepper.current?.querySelector<HTMLElement>(`[role="spinbutton"]`)?.focus(),
  }], { enabled: props.canEdit && singleKeys })

  // Answered rows stay listed, after the ones that still wait.
  const waiting = [
    ...overview.waiting.rows.filter((row) => row.answer === null),
    ...overview.waiting.rows.filter((row) => row.answer !== null),
  ]
  const unanswered = overview.waiting.rows.length -
    overview.waiting.rows.filter((row) => row.answer !== null).length
  const queue = queueOrder(overview.queue?.open ?? [])
  const counts = overview.queue?.counts
  const total = Math.max(
    queue.length,
    (counts?.queued ?? 0) + (counts?.blocked ?? 0) + (counts?.waiting ?? 0) +
      (counts?.claimed ?? 0),
  )
  const relations = queueRelations(queue, project, t)
  const recent = (overview.runs ?? []).slice(0, RECENT_RUNS_SHOWN)
  // The project's page has no answer form: a "Needs you" row opens its run or its GitHub item.
  const needsTargets = waiting.map((row): CursorRow => {
    const { page, github } = waitingTarget(row, runHref)
    return { page, github }
  })
  const rows: CursorRow[] = [
    ...overview.running.map((run) => ({
      page: runHref(run.id),
      github: run.issue ? issueUrl(run.issue) : null,
    })),
    ...needsTargets,
    ...queue.map((item) => ({ page: null, github: issueUrl(item.issue) })),
    ...recent.map((run) => ({
      page: runHref(run.id),
      github: run.issue ? issueUrl(run.issue) : null,
    })),
  ]
  const cursor = useRowCursor({
    count: rows.length,
    rowKeys: [
      ...overview.running.map((run) => `running:${run.id}`),
      ...waiting.map((row) => `needs:${row.kind}:${waitingKey(row)}`),
      ...queue.map((item) => `queue:${item.issue}`),
      ...recent.map((run) => `recent:${run.id}`),
    ],
    onOpen: (index) => {
      const row = rows[index]
      if (row?.page) navigate ? navigate(row.page) : onOpenUrl(row.page)
      else if (row?.github) onOpenUrl(row.github)
    },
    enabled: singleKeys,
  })
  useHotkeys([{
    keys: `o`,
    handler: () => {
      const github = rows[cursor.index]?.github
      if (github) onOpenUrl(github)
    },
  }], { enabled: singleKeys })
  let at = 0
  const next = () => cursor.rowProps(at++)

  return (
    <>
      {props.readAt
        ? <OfflineCopy page={OfflinePage.Page} at={props.readAt} dataE2E="project-copy" />
        : failure !== null && online
        ? (
          <ReadError
            message={t.t(
              failure === `refused` ? `Project.refusedProject` : `Project.errorProject`,
              {
                name: projectLabel(project),
              },
            )}
            onRetry={props.onRetry}
          />
        )
        : null}
      {props.canEdit
        ? (
          <>
            <LeadLimit {...props} overview={overview} stepper={stepper} />
            <Account {...props} overview={overview} />
            <Review {...props} overview={overview} />
          </>
        )
        : <SavedSettings overview={overview} />}
      {overview.running.length > 0
        ? (
          <Section
            title={t.t(`Now.runningTitle`, { count: overview.running.length })}
            data-e2e="project-running"
          >
            <Card class="divide-y divide-subtle overflow-hidden">
              {overview.running.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  now={now}
                  live={online}
                  href={runHref(run.id)}
                  navigate={navigate}
                  cursor={next()}
                />
              ))}
            </Card>
          </Section>
        )
        : null}
      {waiting.length > 0
        ? (
          <Section
            title={unanswered > 0
              ? t.t(`Now.needsYouTitle`, { count: unanswered })
              : t.t(`AnswerPanel.answeredTitle`)}
            data-e2e="project-needs-you"
          >
            <Card class="divide-y divide-subtle overflow-hidden">
              {waiting.map((row, index) => (
                <WaitingLine
                  key={`${row.kind}:${row.askId ?? row.issue}:${row.since}`}
                  row={row}
                  now={now}
                  target={needsTargets[index]}
                  navigate={navigate}
                  onOpenAsk={() => {}}
                  cursor={next()}
                />
              ))}
            </Card>
          </Section>
        )
        : null}
      <Section title={t.t(`Project.queueTitle`, { count: total })} data-e2e="project-queue">
        {queue.length > 0
          ? (
            <Card class="divide-y divide-subtle overflow-hidden">
              {queue.map((item) => <QueueRow key={item.issue} item={item} cursor={next()} />)}
            </Card>
          )
          : (
            <p class="text-muted" dir="auto" data-e2e="project-queue-empty">
              {t.t(`Project.queueEmpty`)}
            </p>
          )}
        {total > queue.length && (
          <p class="text-sm text-muted wrap-anywhere">
            {t.t(`Project.queuePartial`, { shown: queue.length, total })}
          </p>
        )}
      </Section>
      {relations ? <Relations relations={relations} /> : null}
      {recent.length > 0
        ? (
          <Section
            title={t.t(`Project.recentTitle`)}
            data-e2e="project-recent"
            action={
              <Link
                href={runsOf(project)}
                navigate={navigate}
                class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
                aria-label={t.t(`Project.viewAllLabel`, { name: projectLabel(project) })}
                data-e2e="project-view-all"
              >
                {t.t(`Project.viewAll`)} ›
              </Link>
            }
          >
            <Card class="divide-y divide-subtle overflow-hidden">
              {recent.map((run) => (
                <RecentRow
                  key={run.id}
                  run={run}
                  href={runHref(run.id)}
                  navigate={navigate}
                  cursor={next()}
                />
              ))}
            </Card>
          </Section>
        )
        : null}
    </>
  )
}

/** Readers see the last saved values, including any reason the account cannot start runs. */
function SavedSettings({ overview }: { overview: EngineOverview }): JSX.Element {
  const t = useAppText()
  const { leadLimit, account, review } = overview
  const row = `flex flex-wrap items-center justify-between gap-x-4 gap-y-2 wrap-anywhere`
  return (
    <dl class="flex flex-col gap-4">
      <div class={row} data-e2e="project-lead-limit">
        <dt class="font-medium">{t.t(`Project.leadLimit`)}</dt>
        <dd>{leadLimit || t.t(`Project.unlimited`)}</dd>
      </div>
      {account && (
        <div class={row} data-e2e="project-account">
          <dt class="font-medium">{t.t(`Project.account`)}</dt>
          {account.name && (
            <dd>
              <AccountLabel
                name={account.name}
                agent={account.agents?.[account.name]}
                group={account.group?.name}
              />
            </dd>
          )}
          {!account.group || !account.name
            ? (
              <dd class="text-danger" data-e2e="project-no-group">
                {account.deletedGroup === null
                  ? t.t(`Project.noGroupTitle`)
                  : t.t(`Project.groupDeletedTitle`, { name: isolate(account.deletedGroup) })}
              </dd>
            )
            : !account.signedIn
            ? (
              <dd class="text-danger" data-e2e="project-no-sign-in">
                {t.t(`Project.noSignInTitle`, { name: account.name })}
              </dd>
            )
            : account.problem && (
              <dd class="text-danger" dir="auto" data-e2e="project-account-problem">
                {account.problem}
              </dd>
            )}
        </div>
      )}
      {typeof review === `boolean` && (
        <div class={row} data-e2e="project-review">
          <dt class="font-medium">{t.t(`Project.review`)}</dt>
          <dd data-e2e="project-review-state">
            {t.t(review ? `Project.reviewOn` : `Project.reviewOff`)}
          </dd>
        </div>
      )}
    </dl>
  )
}

/**
 * "Lead limit − 3 +" with its help under it: the stepper applies each change at once, offline it
 * is inert and says why, and a refused change shows why under it.
 */
function LeadLimit(
  { project, overview, online, leadLimit, onLeadLimit, stepper }: ProjectScreenProps & {
    overview: EngineOverview
    stepper: { current: HTMLDivElement | null }
  },
): JSX.Element {
  const t = useAppText()
  const value = leadLimit.value ?? overview.leadLimit ?? 0
  const described = [
    `${LEAD_LIMIT_ID}-help`,
    online ? null : `${LEAD_LIMIT_ID}-offline`,
    leadLimit.message ? `${LEAD_LIMIT_ID}-message` : null,
  ].filter(Boolean).join(` `)
  return (
    <div class="flex flex-col gap-2" data-e2e="project-lead-limit">
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span id={`${LEAD_LIMIT_ID}-label`} class="font-medium">{t.t(`Project.leadLimit`)}</span>
        <div ref={stepper}>
          <NumberStepper
            id={LEAD_LIMIT_ID}
            value={value}
            onChange={onLeadLimit}
            max={LEAD_LIMIT_MAX}
            zeroLabel={t.t(`Project.unlimited`)}
            disabled={!online}
            aria-labelledby={`${LEAD_LIMIT_ID}-label`}
            aria-describedby={described}
          />
        </div>
      </div>
      <p id={`${LEAD_LIMIT_ID}-help`} class="text-sm text-muted" dir="auto">
        {t.t(`Project.leadLimitHelp`, { name: projectLabel(project) })}
      </p>
      {online ? null : (
        <p
          id={`${LEAD_LIMIT_ID}-offline`}
          class="text-sm text-muted"
          data-e2e="lead-limit-offline"
        >
          {t.t(`Project.leadLimitOffline`)}
        </p>
      )}
      <div id={`${LEAD_LIMIT_ID}-message`}>
        <ErrorState message={leadLimit.message} dataE2E="lead-limit-message" />
      </div>
    </div>
  )
}

/**
 * "Daily review  On  [Turn off]" laid out like the lead limit, with what the review does under it.
 * The button flips the switch through a form, so a pending change is busy and refuses a second
 * press. Offline the button is inert and says why; a refused change shows why under it.
 * Not destructive, so no confirmation. Nothing on the overview of all projects. A `Button`, not
 * `ToggleSwitch`: the switch has no busy state, and disabling it while pending would drop focus.
 * A read with no review state, or from an older engine without the field, hides the row.
 */
function Review(
  { project, overview, online, review: state, onReview }: ProjectScreenProps & {
    overview: EngineOverview
  },
): JSX.Element | null {
  const t = useAppText()
  if (typeof overview.review !== `boolean`) return null
  const on = overview.review
  const pending = state?.pending ?? false
  const message = state?.message ?? null
  const described = [
    `${REVIEW_ID}-state`,
    `${REVIEW_ID}-help`,
    online ? null : `${REVIEW_ID}-offline`,
    message ? `${REVIEW_ID}-message` : null,
  ].filter(Boolean).join(` `)
  return (
    <div data-e2e="project-review">
      <ScreenForm pending={pending} onSubmit={() => onReview?.(!on)} class="flex flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <span id={`${REVIEW_ID}-label`} class="font-medium">{t.t(`Project.review`)}</span>
          <div class="flex items-center gap-3">
            <span
              id={`${REVIEW_ID}-state`}
              class="text-sm text-muted"
              data-e2e="project-review-state"
            >
              {t.t(on ? `Project.reviewOn` : `Project.reviewOff`)}
            </span>
            <Button
              type="submit"
              variant="secondary"
              class={TOUCH_HEIGHT}
              disabled={!online || onReview === undefined}
              busy={pending}
              id={`${REVIEW_ID}-toggle`}
              aria-labelledby={`${REVIEW_ID}-label ${REVIEW_ID}-toggle`}
              aria-describedby={described}
              data-e2e="project-review-toggle"
            >
              {t.t(on ? `Project.reviewTurnOff` : `Project.reviewTurnOn`)}
            </Button>
          </div>
        </div>
        <p id={`${REVIEW_ID}-help`} class="text-sm text-muted" dir="auto">
          {t.t(`Project.reviewHelp`, { name: projectLabel(project) })}
        </p>
        {online
          ? null
          : (
            <p id={`${REVIEW_ID}-offline`} class="text-sm text-muted" data-e2e="review-offline">
              {t.t(`Project.reviewOffline`)}
            </p>
          )}
        <div id={`${REVIEW_ID}-message`}>
          <ErrorState focusOnAppear message={message} dataE2E="review-message" />
        </div>
      </ScreenForm>
    </div>
  )
}

/**
 * The account control laid out like the lead limit's: "Account" on the left, the chips on
 * the right, which wrap under it on a phone. The chips' fieldset keeps its own legend for screen
 * readers, so the visible label is hidden from them rather than read twice.
 */
function AccountRow({ children }: { children: ComponentChildren }): JSX.Element {
  const t = useAppText()
  return (
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span class="font-medium" aria-hidden="true">{t.t(`Project.account`)}</span>
      {children}
    </div>
  )
}

/**
 * The account the project's runs sign in as: one chip per account of the project's group
 * the host has a sign-in for, plus the project's own when it has none, applied at once like the
 * lead limit, and the group under them. An account with no sign-in, or one outside the project's
 * group, says in the danger tone that no run starts. A project of no group says so and offers
 * every account of the person's groups, each with its group; a pick waits for "Put in <group>",
 * then focus goes to the now-checked chip. A grouped pick saves at once; once that save lands or is
 * refused, focus on any chip moves to the checked one, so an arrow pressed while it saved does not
 * leave focus on a chip that is not the account. Offline
 * the chips are inert and say why; a refused change shows why under them.
 */
function Account(
  { project, overview, online, account: state, onAccount, onGroup }: ProjectScreenProps & {
    overview: EngineOverview
  },
): JSX.Element | null {
  const t = useAppText()
  const account = overview.account
  const box = useRef<HTMLDivElement>(null)
  // The first account's pick waits for the button, so an arrow key moves nothing on its own.
  const [picked, setPicked] = useState<string | null>(null)
  // Set when the button applies the pick: once the project has its group, focus goes to its chip.
  const applied = useRef(false)
  const grouped = account !== null && account.name !== null && account.group !== null
  useEffect(() => {
    if (!grouped || !applied.current) return
    applied.current = false
    setPicked(null)
    box.current?.querySelector<HTMLInputElement>(`input:checked`)?.focus()
  }, [grouped])
  // The chips stay enabled while a grouped pick saves, so an arrow can move focus to a chip the
  // save leaves unchecked; once it settles, focus inside the chips goes to the checked one.
  const saving = state?.value ?? null
  const before = useRef(saving)
  useEffect(() => {
    const was = before.current
    before.current = saving
    const chips = box.current
    if (!grouped || was === null || saving !== null || chips === null) return
    if (!chips.contains(chips.ownerDocument.activeElement)) return
    chips.querySelector<HTMLInputElement>(`input:checked`)?.focus()
  }, [saving])
  if (account === null) return null
  const described = [
    `${ACCOUNT_ID}-help`,
    online ? null : `${ACCOUNT_ID}-offline`,
    state?.message ? `${ACCOUNT_ID}-message` : null,
  ].filter(Boolean).join(` `)
  const footer = (
    <>
      {online
        ? null
        : (
          <p id={`${ACCOUNT_ID}-offline`} class="text-sm text-muted" data-e2e="account-offline">
            {t.t(`Project.accountOffline`)}
          </p>
        )}
      <div id={`${ACCOUNT_ID}-message`}>
        <ErrorState message={state?.message ?? null} dataE2E="account-message" />
      </div>
    </>
  )
  if (account.name === null || account.group === null) {
    const choices = account.groups.flatMap((group) =>
      group.accounts.map((name) => ({ group, name, value: `${group.id} ${name}` }))
    )
    const pending = state?.value ?? null
    const choice = choices.find((item) => item.value === (pending ?? picked))
    const inert = !online || onGroup === undefined
    const deleted = account.deletedGroup
    return (
      <div class="flex flex-col gap-2" data-e2e="project-account" ref={box}>
        <Notice
          tone="danger"
          title={deleted === null
            ? t.t(`Project.noGroupTitle`)
            : t.t(`Project.groupDeletedTitle`, { name: isolate(deleted) })}
          class={`${NOTICE_SPACE} wrap-anywhere`}
          data-e2e="project-no-group"
        >
          {deleted === null ? t.t(`Project.noGroupBody`) : (
            <Isolated
              message={(name) => t.t(`Project.groupDeletedBody`, { name })}
              value={deleted}
            />
          )}
        </Notice>
        <AccountRow>
          <RadioChips
            legend={t.t(`Project.account`)}
            hideLegend
            class="min-w-0"
            name={ACCOUNT_ID}
            value={pending ?? picked ?? ``}
            onChange={(next) => setPicked(next)}
            options={choices.map((item) => ({
              value: item.value,
              label: (
                <AccountLabel
                  name={item.name}
                  agent={item.group.agents?.[item.name]}
                  group={item.group.name}
                />
              ),
              disabled: inert || pending !== null,
              inputAttributes: {
                "aria-describedby": described,
                "data-e2e": `project-group-${item.name}`,
              },
            }))}
          />
        </AccountRow>
        <p id={`${ACCOUNT_ID}-help`} class="text-sm text-muted" dir="auto">
          {choices.length === 0
            ? t.t(`Project.noGroupNone`)
            : t.t(`Project.accountHelp`, { name: projectLabel(project) })}
        </p>
        {choices.length === 0 ? null : (
          <div>
            <Button
              variant="primary"
              class={TOUCH_HEIGHT}
              disabled={inert || pending !== null || choice === undefined}
              onClick={() => {
                if (choice === undefined) return
                applied.current = true
                onGroup?.(choice.group.id, choice.name)
              }}
              data-e2e="project-group-apply"
            >
              <bdi>
                {choice
                  ? t.t(`Project.groupApply`, { group: choice.group.name })
                  : t.t(`Project.groupApplyNone`)}
              </bdi>
            </Button>
          </div>
        )}
        {footer}
      </div>
    )
  }
  const value = state?.value ?? account.name
  const names = account.offered.includes(account.name)
    ? account.offered
    : [...account.offered, account.name].sort()
  return (
    <div class="flex flex-col gap-2" data-e2e="project-account" ref={box}>
      {account.signedIn ? null : (
        <Notice
          tone="danger"
          title={t.t(`Project.noSignInTitle`, { name: account.name })}
          class={NOTICE_SPACE}
          data-e2e="project-no-sign-in"
        >
          <span dir="auto">{t.t(`Project.noSignInBody`, { name: account.name })}</span>
        </Notice>
      )}
      {account.problem === null || !account.signedIn ? null : (
        <Notice
          tone="danger"
          title={t.t(`Project.notStartingTitle`)}
          class={NOTICE_SPACE}
          data-e2e="project-account-problem"
        >
          <span dir="auto">{account.problem}</span>
        </Notice>
      )}
      <AccountRow>
        <RadioChips
          legend={t.t(`Project.account`)}
          hideLegend
          class="min-w-0"
          name={ACCOUNT_ID}
          value={value}
          onChange={(next) => onAccount?.(next)}
          options={names.map((name) => ({
            value: name,
            label: <AccountLabel name={name} agent={account.agents?.[name]} />,
            disabled: !online || onAccount === undefined,
            inputAttributes: {
              "aria-describedby": described,
              "data-e2e": `project-account-${name}`,
            },
          }))}
        />
      </AccountRow>
      <p id={`${ACCOUNT_ID}-help`} class="text-sm text-muted" dir="auto">
        {account.offered.length === 0
          ? t.t(`Project.groupNoAccounts`, { group: account.group.name })
          : `${t.t(`Project.accountHelp`, { name: projectLabel(project) })} ${
            t.t(`Project.groupAccounts`, { group: account.group.name })
          }`}
      </p>
      {footer}
    </div>
  )
}

/** The queue row's issue link: the whole row is its target, through a stretched `::after`. */
const QUEUE_LINK =
  `after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-focus`

/** An issue it waits on, above the row's link, in a box a finger can hit. */
const WAITS_ON_LINK =
  `relative inline-flex min-w-11 items-center justify-center sm:min-w-0 ${TOUCH_HEIGHT}`

/**
 * Which open issues block which queue items: the blocker to finish first, the graph, which scrolls
 * sideways inside its own region, and the same arrows as a list for the keyboard and small screens.
 */
function Relations(
  { relations }: { relations: QueueRelations },
): JSX.Element {
  const t = useAppText()
  const home = relations.rows[0].issue
  return (
    <Section title={t.t(`Project.relationsTitle`)} data-e2e="project-relations">
      <Card class="flex min-w-0 flex-col gap-3 p-4">
        <p data-e2e="project-relations-first">
          <Rich
            parts={t.parts(`Project.finishFirst`, { count: relations.first.holdsUp })}
            tags={{ issue: () => <IssueLink issue={relations.first.issue} from={home} /> }}
          />
        </p>
        <DependencyGraph
          nodes={relations.nodes}
          edges={relations.edges}
          label={t.t(`Project.relationsGraph`)}
          dependsOnLabel={(names) => t.t(`Project.relationsWaitsOn`, { names })}
          neededByLabel={(names) => t.t(`Project.relationsHoldsUp`, { names })}
        />
        <details class="group/relations" data-e2e="project-relations-list">
          <summary
            class={`${TOUCH_HEIGHT} flex w-fit cursor-pointer items-center rounded-xs text-sm font-medium focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-focus`}
          >
            {t.t(`Project.showAsList`)}
            <IconChevronDown
              aria-hidden="true"
              class="ms-2 size-4 shrink-0 transition-transform group-open/relations:rotate-180"
            />
          </summary>
          <ul class="mt-2 flex flex-col gap-2 text-sm leading-6">
            {relations.rows.map((row) => (
              <li key={row.issue} class="min-w-0 wrap-anywhere" data-e2e="project-relations-row">
                <IssueLink issue={row.issue} from={home} />
                {` `}
                <span dir="auto">{row.title}</span>
                {` — `}
                <InlineLinks
                  label={t.t(`Project.listWaitsOn`)}
                  links={row.blockers.map((issue) => (
                    <IssueLink key={issue} issue={issue} from={home} />
                  ))}
                />
              </li>
            ))}
          </ul>
        </details>
      </Card>
    </Section>
  )
}

/**
 * A queue item: its mark, issue and title, then what its status means; a waiting item adds what it
 * waits on, and a blocked one the reason its last run gave; a queued or waiting item the tick's last
 * pass skipped adds that reason, as the engine wrote it. The whole row opens its issue; the
 * issues it waits on are links of their own above it.
 */
function QueueRow({ item, cursor }: { item: EngineQueueItem; cursor: CursorProps }): JSX.Element {
  const t = useAppText()
  const label = queueStatus(item.status, item.reason, t)
  const reason = item.status === `blocked` && item.reason ? item.reason : null
  const why = item.status === `queued` || item.status === `claimed`
    ? queueSource(item.source, t)
    : null
  return (
    <CursorRowBox cursor={cursor} e2e="project-queue-row">
      <div class={`${ROW} relative sm:py-2`}>
        <span class="flex min-w-0 items-center gap-2">
          <span class="shrink-0">
            <EngineStatus label={label} />
          </span>
          <span class="shrink-0 font-medium">
            <IssueLink issue={item.issue} class={QUEUE_LINK} />
          </span>
          <span class="min-w-0 line-clamp-2 wrap-anywhere sm:line-clamp-1" dir="auto">
            {item.title}
          </span>
        </span>
        <span class="text-sm text-muted" data-e2e="project-queue-meaning">{label.title}</span>
        {why
          ? (
            <span
              class="text-sm text-muted wrap-anywhere"
              dir="auto"
              data-e2e="project-queue-source"
            >
              {why}
            </span>
          )
          : null}
        {item.status === `waiting` && item.waitsOn.length > 0
          ? (
            <span class="text-sm text-muted" data-e2e="project-queue-waits">
              {t.t(`EngineOverview.waitsOn`)}
              {` `}
              {item.waitsOn.map((issue, i) => (
                <span key={issue}>
                  {i > 0 ? `, ` : null}
                  <IssueLink issue={issue} from={item.issue} class={WAITS_ON_LINK} />
                </span>
              ))}
            </span>
          )
          : null}
        {item.skipped && (item.status === `queued` || item.status === `waiting`)
          ? (
            <span class="text-sm text-muted wrap-anywhere" data-e2e="project-queue-skipped">
              {t.t(`EngineOverview.skipped`)}
              {` `}
              <span dir="auto">{item.skipped}</span>
            </span>
          )
          : null}
        {reason
          ? (
            <span class="text-sm text-muted whitespace-pre-wrap wrap-anywhere" dir="auto">
              {reason}
            </span>
          )
          : null}
      </div>
    </CursorRowBox>
  )
}

/** One of the newest runs: its mark, issue and title, then when it started, how long, its cost. */
function RecentRow(
  { run, href, navigate, cursor }: {
    run: EngineRun
    href: string
    navigate?: Navigate
    cursor: CursorProps
  },
): JSX.Element {
  const format = useFormat()
  const t = useAppText()
  const status = runLabel(run, t)
  const started = `${format.dayMonth(run.startedAt)} ${format.time(run.startedAt)}`
  const title = run.issue
    ? [issueNumber(run.issue), run.title].filter(Boolean).join(` `)
    : modeName(run.mode, t)
  return (
    <CursorRowBox cursor={cursor} e2e="project-recent-row">
      <Link href={href} navigate={navigate} class={`${ROW} sm:flex-row sm:items-center sm:gap-4`}>
        <span class="flex min-w-0 items-center gap-2 sm:flex-1">
          <span class="shrink-0">
            <EngineStatus label={status} />
          </span>
          <span
            class="line-clamp-2 min-w-0 wrap-anywhere font-medium sm:line-clamp-1"
            dir="auto"
            data-e2e="project-recent-title"
          >
            {title}
          </span>
        </span>
        <span class="shrink-0 text-sm text-muted">
          {started} ·{` `}
          <Elapsed
            start={run.startedAt}
            end={run.endedAt ?? undefined}
            labels={{ duration: (ms) => duration(ms / 1000) }}
          />
          {` · ${centsMicros(run.costMicros, format.locale)}`}
        </span>
      </Link>
    </CursorRowBox>
  )
}
