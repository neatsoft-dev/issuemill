/**
 * The weekly messages (docs/weekly-message.md): the list of weeks, newest first, 30 at a time with
 * "Show more", and one week's page, which the weekly push opens. The page shows the week's ideas
 * first, each with Approve, Skip and Undo, then what shipped, by project. `j`/`k` and Enter move
 * through the list's rows and open one; on a week's page `[` opens the older week and `]` the newer.
 * Issue titles and excerpts are other people's text: they stay escaped, never HTML.
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { IconAlertTriangle } from "@spy4x/preact-icons"
import { Badge } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import type { Formatters } from "@spy4x/time/format"
import {
  issueUrl,
  type WeeklyCheckTimeProject,
  type WeeklyDecision,
  type WeeklyIdea,
  type WeeklyMessagePage,
  type WeeklyMessageRow,
  type WeeklyShippedProject,
} from "@domain/engine"
import { LINK, OfflineCopy, OfflinePage } from "./engine-parts.tsx"
import {
  HISTORY_TEXT,
  HistoryError,
  HistoryLoading,
  type HistoryMoreState,
  HistoryRows,
  HistorySteps,
  useTitleFocus,
} from "./history-parts.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/** Every fixed string of the two pages. */
export const WEEKLY_TEXT = {
  ...HISTORY_TEXT,
  title: `Weekly messages`,
  subtitle: `What shipped each week, and ideas to approve.`,
  loading: `Loading weekly messages`,
  error: `Couldn't load weekly messages. Check your connection, then try again.`,
  emptyTitle: `No weekly messages yet`,
  emptyBody: `Issuemill writes one each week, with what shipped and ideas to approve.`,
  loadingMore: `Loading more weekly messages…`,
  moreError: `Couldn't load more weekly messages. Check your connection, then try again.`,
  shippedCount: (n: number, count: string) => n === 0 ? `Nothing shipped` : `${count} shipped`,
  ideaCount: (ideas: number, open: number) =>
    ideas === 0
      ? `No ideas`
      : open === 0
      ? `All ideas answered`
      : open === 1
      ? `1 idea to answer`
      : `${open} ideas to answer`,
  back: `Back to Weekly messages`,
  heading: `Weekly message`,
  headingOf: (week: string) => `Week of ${week}`,
  loadingOne: `Loading weekly message`,
  errorOne: `Couldn't load this weekly message. Check your connection, then try again.`,
  missingTitle: `Weekly message not found`,
  missing: (id: string) => `No weekly message has the id "${id}". It may be mistyped.`,
  olderName: (week: string) => `Older week, ${week}`,
  newerName: (week: string) => `Newer week, ${week}`,
  ideas: `Ideas to approve`,
  ideasHint:
    `Low-priority issues you wrote. Approve raises one to p3-medium on GitHub. Skip hides it for 90 days.`,
  noIdeas: `No ideas this week`,
  noIdeasBody: `No open low-priority enhancement was ready to offer.`,
  checkTimes: `Check times`,
  checkTimesHint:
    `Finished PR checks, compared with the lowest weekly median of the last 4 weeks. p90 is the slowest tenth; wait is time waiting for a machine.`,
  checkColProject: `Project`,
  checkColMedian: `Median`,
  checkColChange: `vs 4-wk low`,
  checkColP90: `p90`,
  checkColSlowestTenth: `Slowest tenth`,
  checkColWait: `Wait`,
  slower: `Slower`,
  notMeasured: `Not measured`,
  notMeasuredDefault: `GitHub couldn't be read.`,
  noPrRuns: `No PR runs`,
  noBaseline: `No baseline`,
  noChange: `No change`,
  grewMost: `Grew most:`,
  shipped: `Shipped`,
  nothingShipped: `Nothing shipped this week`,
  nothingShippedBody: `No issue was merged between these dates.`,
  otherMerged: (n: number, count: string, alone: boolean) =>
    alone
      ? n === 1 ? `1 fix or chore merged` : `${count} fixes and chores merged`
      : n === 1
      ? `1 other merged`
      : `${count} others merged`,
  approve: `Approve`,
  approving: `Approving…`,
  approveName: (title: string) => `Approve: ${title}`,
  skip: `Skip`,
  skipping: `Skipping…`,
  skipName: (title: string) => `Skip: ${title}`,
  undo: `Undo`,
  undoing: `Undoing…`,
  undoName: (decision: WeeklyDecision, title: string) =>
    `Undo ${decision === `approve` ? `approval` : `skip`}: ${title}`,
  retryUndo: `Try undo again`,
  retryUndoName: (title: string) => `Try undo again: ${title}`,
  approvedWaiting: `Approved. GitHub gets p3-medium soon.`,
  approved: `Approved. It's p3-medium on GitHub.`,
  skipped: (date: string) => `Skipped until ${date}.`,
  undoWaiting: `Undone. GitHub gets its old priority back soon.`,
  approveFailed: `Not approved, because GitHub couldn't be changed.`,
  undoFailed: `GitHub still has p3-medium, because its old priority couldn't be put back.`,
  failure: (reason: string) => `Reason: ${reason}`,
} as const

/** What a person can do with an idea. */
export type WeeklyIdeaAction = WeeklyDecision | `undo`

/** The action in flight on an idea, or why the last one failed. */
export interface WeeklyIdeaState {
  pending: WeeklyIdeaAction | null
  error: string | null
}

/** "21 Dec – 27 Dec 2026". */
function weekName(format: Formatters, start: string, end: string): string {
  return `${format.dayMonth(start)} – ${format.date(end)}`
}

export interface WeeklyListScreenProps {
  readAt?: string | null
  /** The messages read so far, newest first; `null` until the first page arrives. */
  messages: WeeklyMessageRow[] | null
  /** The id the next page starts after; `null` on the last page. */
  next: string | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** Reads the list again. */
  onRetry: () => void
  /** Where "Show more" stands. */
  more: HistoryMoreState
  /** Reads the next page. */
  onMore: () => void
  /** A message's page. */
  messageHref: (id: string) => string
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`) are on. */
  singleKeys?: boolean
}

/** The list of weekly messages; see the module's comment. */
export function WeeklyListScreen(props: WeeklyListScreenProps): JSX.Element {
  const { messages, error } = props
  const format = useFormat()
  return (
    <Stack gap="lg">
      <PageHeader
        title={WEEKLY_TEXT.title}
        subtitle={WEEKLY_TEXT.subtitle}
        titleDataE2E="page-title"
        navigate={props.navigate}
      />
      {props.readAt
        ? <OfflineCopy page={OfflinePage.Page} at={props.readAt} dataE2E="weekly-list-copy" />
        : null}
      {error !== null
        ? (
          <HistoryError
            dataE2E="weekly-list-error"
            message={WEEKLY_TEXT.error}
            onRetry={props.onRetry}
          />
        )
        : messages === null
        ? <HistoryLoading dataE2E="weekly-list-loading" label={WEEKLY_TEXT.loading} rows={8} />
        : null}
      {messages === null ? null : messages.length === 0
        ? (
          <Empty
            title={WEEKLY_TEXT.emptyTitle}
            body={WEEKLY_TEXT.emptyBody}
            level={2}
            dataE2E="weekly-list-empty"
          />
        )
        : (
          <HistoryRows
            rows={messages.map((message) => ({
              id: message.id,
              href: props.messageHref(message.id),
              title: weekName(format, message.weekStart, message.weekEnd),
              meta: `${
                WEEKLY_TEXT.shippedCount(message.shippedCount, format.number(message.shippedCount))
              } · ${WEEKLY_TEXT.ideaCount(message.ideaCount, message.openCount)}`,
            }))}
            hasMore={props.next !== null}
            more={props.more}
            onMore={props.onMore}
            text={WEEKLY_TEXT}
            e2e="weekly-list"
            navigate={props.navigate}
            singleKeys={props.singleKeys}
          />
        )}
    </Stack>
  )
}

/** A card that says there is nothing here. */
function Empty(
  { title, body, level, dataE2E }: {
    title: string
    body: string
    level: 2 | 3
    dataE2E: string
  },
): JSX.Element {
  return (
    <div data-e2e={dataE2E}>
      <Card>
        <EmptyState inset headingLevel={level} title={title} description={body} />
      </Card>
    </div>
  )
}

export interface WeeklyScreenProps {
  readAt?: string | null
  /** The message; `null` while it loads, failed or is missing. */
  message: WeeklyMessagePage | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** The id no message has, or `null`. */
  missing: string | null
  /** Reads the message again. */
  onRetry: () => void
  /** The list's address, for Back. */
  listHref: string
  /** Another message's page. */
  messageHref: (id: string) => string
  /** By idea id, the action in flight or why the last one failed. */
  acting: ReadonlyMap<string, WeeklyIdeaState>
  /** Answers an idea, or takes its answer back. Left out for who may only read: no buttons show. */
  onAct?: (id: string, action: WeeklyIdeaAction) => void
  navigate?: Navigate
  /** Whether single-key shortcuts (`[`, `]`) are on. */
  singleKeys?: boolean
}

/** One weekly message's page, with its loading, error and not-found states. */
export function WeeklyScreen(props: WeeklyScreenProps): JSX.Element {
  const { message, error, missing, messageHref, navigate, singleKeys = true } = props
  const format = useFormat()
  const root = useRef<HTMLDivElement>(null)
  useTitleFocus(root, message?.id ?? (missing === null ? null : `missing:${missing}`))
  useHotkeys([
    {
      keys: `[`,
      handler: () => message?.previousId && navigate?.(messageHref(message.previousId)),
    },
    { keys: `]`, handler: () => message?.nextId && navigate?.(messageHref(message.nextId)) },
  ], { enabled: singleKeys })

  const title = message
    ? WEEKLY_TEXT.headingOf(weekName(format, message.weekStart, message.weekEnd))
    : missing !== null
    ? WEEKLY_TEXT.missingTitle
    : WEEKLY_TEXT.heading
  return (
    <div ref={root}>
      <Stack gap="lg">
        <PageHeader
          title={title}
          back={{ href: props.listHref, label: WEEKLY_TEXT.back }}
          navigate={navigate}
          titleDataE2E="weekly-title"
        />
        {message && props.readAt
          ? <OfflineCopy page={OfflinePage.Page} at={props.readAt} dataE2E="weekly-copy" />
          : null}
        {missing !== null && !message
          ? (
            <p class="wrap-anywhere text-muted" data-e2e="weekly-missing">
              {WEEKLY_TEXT.missing(missing)}
            </p>
          )
          : error !== null
          ? (
            <HistoryError
              dataE2E="weekly-error"
              message={WEEKLY_TEXT.errorOne}
              onRetry={props.onRetry}
            />
          )
          : message
          ? null
          : <HistoryLoading dataE2E="weekly-loading" label={WEEKLY_TEXT.loadingOne} lines={12} />}
        {message ? <WeeklyBody {...props} message={message} /> : null}
      </Stack>
    </div>
  )
}

/** The ideas, what shipped, and the links to the weeks beside this one. */
function WeeklyBody(
  { message, acting, onAct, messageHref, navigate }: WeeklyScreenProps & {
    message: WeeklyMessagePage
  },
): JSX.Element {
  const format = useFormat()
  return (
    <>
      <Section
        title={WEEKLY_TEXT.ideas}
        description={message.ideas.length > 0 ? WEEKLY_TEXT.ideasHint : undefined}
        data-e2e="weekly-ideas"
      >
        {message.ideas.length === 0
          ? (
            <Empty
              title={WEEKLY_TEXT.noIdeas}
              body={WEEKLY_TEXT.noIdeasBody}
              level={3}
              dataE2E="weekly-no-ideas"
            />
          )
          : (
            <Card class="overflow-hidden">
              <ul class="divide-y divide-subtle">
                {message.ideas.map((idea) => (
                  <Idea
                    key={idea.id}
                    idea={idea}
                    state={acting.get(idea.id)}
                    onAct={onAct && ((action) => onAct(idea.id, action))}
                  />
                ))}
              </ul>
            </Card>
          )}
      </Section>
      {message.checkTimes.length > 0 ? <CheckTimesSection rows={message.checkTimes} /> : null}
      <Section title={WEEKLY_TEXT.shipped} data-e2e="weekly-shipped">
        {message.shipped.length === 0
          ? (
            <Empty
              title={WEEKLY_TEXT.nothingShipped}
              body={WEEKLY_TEXT.nothingShippedBody}
              level={3}
              dataE2E="weekly-nothing-shipped"
            />
          )
          : (
            <Card class="overflow-hidden">
              <div class="divide-y divide-subtle">
                {message.shipped.map((project) => (
                  <ShippedProject key={project.project} project={project} />
                ))}
              </div>
            </Card>
          )}
      </Section>
      <HistorySteps
        older={message.previousId && message.previousWeekStart
          ? {
            href: messageHref(message.previousId),
            name: WEEKLY_TEXT.olderName(format.date(message.previousWeekStart)),
          }
          : null}
        newer={message.nextId && message.nextWeekStart
          ? {
            href: messageHref(message.nextId),
            name: WEEKLY_TEXT.newerName(format.date(message.nextWeekStart)),
          }
          : null}
        e2e="weekly"
        navigate={navigate}
      />
    </>
  )
}

/** An issue's title as a link to GitHub, or as text when its reference names no issue. */
function IssueTitle(
  { issue, title, dataE2E }: { issue: string; title: string; dataE2E: string },
): JSX.Element {
  const href = issueUrl(issue)
  const look = `${TOUCH_HEIGHT} inline-flex items-center wrap-anywhere`
  return href
    ? <a class={`${LINK} ${look}`} href={href} dir="auto" data-e2e={dataE2E}>{title}</a>
    : <span class={look} dir="auto" data-e2e={dataE2E}>{title}</span>
}

/**
 * Where an idea stands: its answer, and what GitHub made of it. Empty while it waits for an answer.
 * A failed Approve leaves the idea unanswered, a failed Undo leaves GitHub's label as it was.
 */
function ideaStatus(idea: WeeklyIdea, format: Formatters): string {
  const { decision, syncStatus, syncAction } = idea
  if (decision === `approve`) {
    return syncStatus === `applied` ? WEEKLY_TEXT.approved : WEEKLY_TEXT.approvedWaiting
  }
  const failed = syncStatus !== `failed`
    ? ``
    : syncAction === `approve`
    ? WEEKLY_TEXT.approveFailed
    : WEEKLY_TEXT.undoFailed
  if (decision === `skip`) {
    const skipped = idea.skipUntil ? WEEKLY_TEXT.skipped(format.date(idea.skipUntil)) : ``
    return `${skipped} ${failed}`.trim()
  }
  return syncStatus === `pending` && syncAction === `undo_approve`
    ? WEEKLY_TEXT.undoWaiting
    : failed
}

/** One idea: what it is, its buttons, and under them where it stands or what went wrong. */
function Idea(
  { idea, state, onAct }: {
    idea: WeeklyIdea
    state: WeeklyIdeaState | undefined
    onAct?: (action: WeeklyIdeaAction) => void
  },
): JSX.Element {
  const format = useFormat()
  const actions = useRef<HTMLDivElement>(null)
  // An answer swaps the buttons: the focus moves from the one that went to the first that came.
  const pressed = useRef(false)
  useEffect(() => {
    if (!pressed.current || !actions.current) return
    pressed.current = false
    const { activeElement, body } = actions.current.ownerDocument
    if (activeElement && activeElement !== body) return
    actions.current.querySelector<HTMLElement>(`button`)?.focus()
  }, [idea.decision, idea.syncStatus])

  const pending = state?.pending ?? null
  const failed = idea.syncStatus === `failed`
  const button = (
    action: WeeklyIdeaAction,
    variant: `secondary` | `ghost`,
    label: string,
    name: string,
    busyLabel: string,
    dataE2E: string,
  ) => (
    <Button
      key={dataE2E}
      variant={variant}
      class={TOUCH_HEIGHT}
      aria-label={name}
      busy={pending === action}
      busyLabel={busyLabel}
      aria-disabled={pending !== null && pending !== action ? `true` : undefined}
      onClick={() => {
        if (pending !== null) return
        pressed.current = true
        onAct?.(action)
      }}
      data-e2e={dataE2E}
    >
      {label}
    </Button>
  )
  const { undo, undoing, undoName } = WEEKLY_TEXT
  return (
    <li class="flex flex-col gap-3 px-4 py-4 sm:px-6" data-e2e="weekly-idea">
      <div class="flex flex-col gap-1">
        <h3 class="font-medium">
          <IssueTitle issue={idea.issue} title={idea.title} dataE2E="weekly-idea-title" />
        </h3>
        <p class="text-sm text-muted wrap-anywhere">{idea.issue}</p>
        {idea.excerpt
          ? (
            <p class="max-w-prose text-sm wrap-anywhere" dir="auto" data-e2e="weekly-idea-excerpt">
              {idea.excerpt}
            </p>
          )
          : null}
      </div>
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        {onAct
          ? (
            <div ref={actions} class="flex shrink-0 flex-wrap gap-2">
              {idea.decision !== null
                ? button(
                  `undo`,
                  `secondary`,
                  undo,
                  undoName(idea.decision, idea.title),
                  undoing,
                  `weekly-undo`,
                )
                : (
                  <>
                    {button(
                      `approve`,
                      `secondary`,
                      WEEKLY_TEXT.approve,
                      WEEKLY_TEXT.approveName(idea.title),
                      WEEKLY_TEXT.approving,
                      `weekly-approve`,
                    )}
                    {button(
                      `skip`,
                      `ghost`,
                      WEEKLY_TEXT.skip,
                      WEEKLY_TEXT.skipName(idea.title),
                      WEEKLY_TEXT.skipping,
                      `weekly-skip`,
                    )}
                    {failed && idea.syncAction === `undo_approve`
                      ? button(
                        `undo`,
                        `ghost`,
                        WEEKLY_TEXT.retryUndo,
                        WEEKLY_TEXT.retryUndoName(idea.title),
                        undoing,
                        `weekly-undo`,
                      )
                      : null}
                  </>
                )}
            </div>
          )
          : null}
        <div role="status" class="min-w-0 text-sm" data-e2e="weekly-idea-status">
          <p class={failed ? `text-danger` : `text-muted`}>{ideaStatus(idea, format)}</p>
          {failed && idea.syncError
            ? (
              <p class="text-muted wrap-anywhere" dir="auto" data-e2e="weekly-idea-reason">
                {WEEKLY_TEXT.failure(idea.syncError)}
              </p>
            )
            : null}
        </div>
      </div>
      {state?.error
        ? <p role="alert" class="text-sm text-danger" data-e2e="weekly-idea-error">{state.error}</p>
        : null}
    </li>
  )
}

function checkTimeRank(row: WeeklyCheckTimeProject): number {
  if (row.status === `ok` && row.slower) return 0
  if (row.status === `not_measured`) return 1
  if (row.status === `ok`) return 2
  return 3
}

function sortCheckTimes(rows: readonly WeeklyCheckTimeProject[]): WeeklyCheckTimeProject[] {
  return [...rows].sort((a, b) => {
    const rankDiff = checkTimeRank(a) - checkTimeRank(b)
    if (rankDiff !== 0) return rankDiff
    if (a.status === `ok` && a.slower && b.status === `ok` && b.slower) {
      const deltaDiff = (b.deltaMs ?? 0) - (a.deltaMs ?? 0)
      if (deltaDiff !== 0) return deltaDiff
    }
    return a.project.localeCompare(b.project)
  })
}

function formatDurationMin(ms: number): string {
  const abs = Math.abs(ms)
  if (abs === 0) return `0.0\u00a0min`
  if (abs < 3_000) return `<0.1\u00a0min`
  return `${(abs / 60_000).toFixed(1)}\u00a0min`
}

function formatDeltaLabel(row: WeeklyCheckTimeProject): string {
  if (row.baselineMedianMs === null || row.baselineMedianMs <= 0 || row.deltaMs === null) {
    return WEEKLY_TEXT.noBaseline
  }
  const tenths = Math.round(Math.abs(row.deltaMs) / 6_000)
  const pct = row.deltaPct ?? 0
  if (tenths === 0 && pct === 0) return WEEKLY_TEXT.noChange
  const sign = row.deltaMs < 0 ? `\u2212` : `+`
  const absPct = Math.abs(pct)
  return `${sign}${(tenths / 10).toFixed(1)}\u00a0min (${sign}${absPct}%)`
}

const CHECK_GRID =
  `sm:grid sm:grid-cols-[minmax(0,1fr)_4.5rem_8.5rem_4.5rem_4rem] sm:items-center sm:gap-x-3`

/** Weekly check-time summary per enabled project, ordered with slower and unmeasured rows first. */
function CheckTimesSection({ rows }: { rows: readonly WeeklyCheckTimeProject[] }): JSX.Element {
  const ordered = sortCheckTimes(rows)
  return (
    <Section
      title={WEEKLY_TEXT.checkTimes}
      description={WEEKLY_TEXT.checkTimesHint}
      data-e2e="weekly-check-times"
    >
      <Card class="overflow-hidden">
        <div
          class={`hidden ${CHECK_GRID} border-b border-subtle px-4 py-3 text-sm font-medium text-muted sm:px-6`}
          aria-hidden="true"
        >
          <span class="text-start">{WEEKLY_TEXT.checkColProject}</span>
          <span class="text-end">{WEEKLY_TEXT.checkColMedian}</span>
          <span class="text-end">{WEEKLY_TEXT.checkColChange}</span>
          <span class="text-end">{WEEKLY_TEXT.checkColP90}</span>
          <span class="text-end">{WEEKLY_TEXT.checkColWait}</span>
        </div>
        <ul class="divide-y divide-subtle">
          {ordered.map((row) => <CheckTimeRow key={row.project} row={row} />)}
        </ul>
      </Card>
    </Section>
  )
}

function CheckTimeRow({ row }: { row: WeeklyCheckTimeProject }): JSX.Element {
  const showGrewMost = row.status === `ok` && row.grewMost !== null && row.grewMost.deltaMs >= 6_000
  return (
    <li class="flex flex-col gap-2 px-4 py-4 sm:px-6" data-e2e="weekly-check-row">
      <div class={`flex flex-col gap-2 ${CHECK_GRID}`}>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <h3 class="font-medium wrap-anywhere" dir="auto" data-e2e="weekly-check-project">
            {row.project}
          </h3>
          {row.status === `ok` && row.slower
            ? (
              <Badge variant="outline" tone="warning" data-e2e="weekly-check-status">
                <IconAlertTriangle class="size-4" aria-hidden="true" />
                <span>{WEEKLY_TEXT.slower}</span>
              </Badge>
            )
            : row.status === `not_measured`
            ? (
              <Badge
                variant="outline"
                tone="neutral"
                text={WEEKLY_TEXT.notMeasured}
                data-e2e="weekly-check-status"
              />
            )
            : null}
        </div>
        {row.status === `no_runs`
          ? (
            <p
              class="text-sm text-muted sm:col-span-4 sm:text-end"
              data-e2e="weekly-check-status"
            >
              {WEEKLY_TEXT.noPrRuns}
            </p>
          )
          : row.status === `not_measured`
          ? (
            <p
              class="text-sm text-muted wrap-anywhere sm:col-span-4 sm:text-end"
              dir="auto"
              data-e2e="weekly-check-reason"
            >
              {WEEKLY_TEXT.failure(row.error || WEEKLY_TEXT.notMeasuredDefault)}
            </p>
          )
          : (
            <dl class="grid grid-cols-2 gap-x-4 gap-y-2 sm:contents">
              <div class="sm:contents">
                <dt class="text-sm text-muted sm:sr-only">{WEEKLY_TEXT.checkColMedian}</dt>
                <dd class="text-sm tabular-nums sm:text-end" data-e2e="weekly-check-median">
                  <bdi dir="ltr">{formatDurationMin(row.medianMs ?? 0)}</bdi>
                </dd>
              </div>
              <div class="sm:contents">
                <dt class="text-sm text-muted sm:sr-only">{WEEKLY_TEXT.checkColChange}</dt>
                <dd
                  class={`text-sm tabular-nums sm:text-end ${
                    row.slower ? `font-medium text-foreground` : `text-muted`
                  }`}
                  data-e2e="weekly-check-change"
                >
                  <bdi dir="ltr">{formatDeltaLabel(row)}</bdi>
                </dd>
              </div>
              <div class="sm:contents">
                <dt class="text-sm text-muted sm:sr-only">{WEEKLY_TEXT.checkColSlowestTenth}</dt>
                <dd class="text-sm tabular-nums sm:text-end" data-e2e="weekly-check-p90">
                  <bdi dir="ltr">{formatDurationMin(row.p90Ms ?? 0)}</bdi>
                </dd>
              </div>
              <div class="sm:contents">
                <dt class="text-sm text-muted sm:sr-only">{WEEKLY_TEXT.checkColWait}</dt>
                <dd class="text-sm tabular-nums sm:text-end" data-e2e="weekly-check-wait">
                  <bdi dir="ltr">{formatDurationMin(row.waitMs ?? 0)}</bdi>
                </dd>
              </div>
            </dl>
          )}
      </div>
      {showGrewMost
        ? (
          <p class="text-sm text-muted">
            {WEEKLY_TEXT.grewMost}
            {` `}
            <span
              class="font-medium text-foreground wrap-anywhere"
              dir="auto"
              data-e2e="weekly-check-job"
            >
              {row.grewMost!.job}
            </span>
            {` `}
            <bdi dir="ltr" class="tabular-nums">+{formatDurationMin(row.grewMost!.deltaMs)}</bdi>
          </p>
        )
        : null}
    </li>
  )
}

/** What shipped in one project: its features by name, and how many other issues merged. */
function ShippedProject({ project }: { project: WeeklyShippedProject }): JSX.Element {
  const format = useFormat()
  const { features, otherCount } = project
  return (
    <div class="flex flex-col gap-2 px-4 py-4 sm:px-6" data-e2e="weekly-project">
      <h3 class="font-medium wrap-anywhere">{project.project}</h3>
      {features.length > 0
        ? (
          <ul class="flex flex-col text-sm">
            {features.map((feature) => (
              <li key={feature.issue} data-e2e="weekly-feature">
                <IssueTitle
                  issue={feature.issue}
                  title={feature.title}
                  dataE2E="weekly-feature-title"
                />
              </li>
            ))}
          </ul>
        )
        : null}
      {otherCount > 0
        ? (
          <p class="text-sm text-muted" data-e2e="weekly-other">
            {WEEKLY_TEXT.otherMerged(
              otherCount,
              format.number(otherCount),
              features.length === 0,
            )}
          </p>
        )
        : null}
    </div>
  )
}
