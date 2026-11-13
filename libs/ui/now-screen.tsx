/**
 * Now (spy4x/ringmaster#195): the operator's home. Its first line says whether anything needs the
 * owner; under it come today's spend, the alarms he can act on, the runs going now and "Needs you".
 * Read-only: answering arrives with a later step.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Badge } from "@spy4x/preact-ui/badge"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { ErrorState } from "@spy4x/preact-ui/error-state"
import { Elapsed, useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { LoadingSkeleton } from "@spy4x/preact-ui/loading-skeleton"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { EngineStatus } from "./engine-parts.tsx"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import {
  type EngineOverview,
  githubHref,
  issueUrl,
  needsYouCount,
  type RunningRun,
  type WaitingRow,
} from "@domain/engine"
import type { ConnectionStatus } from "./frame.tsx"
import {
  duration,
  issueNumber,
  runName,
  runStatus,
  usd,
  waitingBadge,
} from "./engine-overview-text.ts"
import { perHundred } from "./engine-overview-screen.tsx"
import {
  age,
  BUDGET_WARN_PERCENT,
  FAILED_MEANING,
  firstLine,
  LIVE_AGAIN_MS,
  NEEDS_YOU_SHOWN,
  NOW_TEXT as T,
  type NowAlarm,
  nowAlarms,
  nowBanners,
  SKELETON_DELAY_MS,
} from "./now-text.ts"
import { type Navigate, RINGMASTER_PATHS } from "./progressive.tsx"

/** Where the add-project page will live (ui-layout rule 2: creating is never a dialog). */
export const ADD_PROJECT_PATH = `${RINGMASTER_PATHS.projects}/new`

/** A link alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

/** A whole-row link: the house row with a visible focus ring. */
const ROW =
  `flex min-w-0 flex-col gap-1 px-4 py-3 sm:px-6 sm:py-1 min-h-14 sm:min-h-9 justify-center focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus hover:bg-hover`

export interface NowScreenProps {
  /** The last overview read, or `null` while none has arrived. Kept while offline. */
  overview: EngineOverview | null
  /** Why the last read failed, or `null`. */
  error: string | null
  /** Reads the overview again. */
  onRetry: () => void
  /** Whether the browser has a network. */
  online: boolean
  /** Where the live connection stands. */
  connection: ConnectionStatus
  /** A run's page. */
  runHref: (id: string) => string
  /** Opens a GitHub address, for `o` and for Enter on a row with no run page. */
  onOpenUrl: (url: string) => void
  /** Follows an in-app link without a page load. */
  navigate?: Navigate
  /** Whether single-key shortcuts (`j`, `k`, `o`) are on. */
  singleKeys?: boolean
}

/** One row the page's cursor moves over: where Enter and `o` take it. */
interface CursorRow {
  /** The in-app page, or `null` when the row opens on GitHub. */
  page: string | null
  /** The row's GitHub address, only ever `https://github.com/…`. */
  github: string | null
}

/** Now: the first line, today's spend, alarms, banners, running runs and Needs you. */
export function NowScreen(props: NowScreenProps): JSX.Element {
  const { overview, error, online } = props
  return (
    <Stack gap="lg">
      <PageHeader title={T.title} subtitle={T.subtitle} titleDataE2E="now-title" />
      <Connection {...props} />
      {overview !== null
        ? <NowBody {...props} overview={overview} />
        : !online
        ? <EmptyState title={T.offlineEmpty} />
        : error !== null
        ? <SectionErrors onRetry={props.onRetry} />
        : <Loading />}
    </Stack>
  )
}

/** The connection, only while it is not live (ui-layout rule 9), and "Live again." after. */
function Connection(
  { overview, online, connection }: NowScreenProps,
): JSX.Element | null {
  const format = useFormat()
  const down = online && (connection === `reconnecting` || connection === `closed`)
  const wasDown = useRef(false)
  const [back, setBack] = useState(false)
  useEffect(() => {
    if (down) {
      wasDown.current = true
      setBack(false)
      return
    }
    if (!wasDown.current || connection !== `open`) return
    wasDown.current = false
    setBack(true)
    const timer = setTimeout(() => setBack(false), LIVE_AGAIN_MS)
    return () => clearTimeout(timer)
  }, [down, connection])
  if (!online && overview !== null) {
    return (
      <Notice tone="warning" data-e2e="now-offline">
        {T.offline(format.time(overview.now))}
      </Notice>
    )
  }
  if (down) return <Notice tone="warning" data-e2e="now-reconnecting">{T.reconnecting}</Notice>
  if (back) return <Notice tone="success" live data-e2e="now-live-again">{T.liveAgain}</Notice>
  return null
}

/** Nothing for {@link SKELETON_DELAY_MS}, then skeletons shaped like the rows. */
function Loading(): JSX.Element {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div role="status" aria-label={T.loading} data-e2e="now-loading">
      {shown
        ? (
          <Stack gap="lg">
            <LoadingSkeleton rows={1} />
            <LoadingSkeleton rows={3} />
            <LoadingSkeleton rows={6} />
          </Stack>
        )
        : null}
    </div>
  )
}

/** The read failed with nothing to show: each section's area says so, with Try again. */
function SectionErrors({ onRetry }: { onRetry: () => void }): JSX.Element {
  return (
    <>
      {[T.todaySection, T.runningSection, T.needsYouSection].map((what) => (
        <div key={what} class="flex flex-col items-start gap-3" data-e2e="now-error">
          <ErrorState message={T.error(what)} />
          <Button variant="secondary" onClick={onRetry} class={TAP}>{T.retry}</Button>
        </div>
      ))}
    </>
  )
}

function NowBody(props: NowScreenProps & { overview: EngineOverview }): JSX.Element {
  const { overview, error, online, runHref, onOpenUrl, navigate, singleKeys = true } = props
  const now = Date.parse(overview.now)
  const format = useFormat()
  const [expanded, setExpanded] = useState(false)
  const firstMore = useRef<HTMLElement | null>(null)
  const moreShown = useRef(false)
  // "Show N more" disappears once pressed, so focus moves to the first row it revealed.
  useEffect(() => {
    if (expanded && !moreShown.current) {
      ;(firstMore.current?.querySelector(`a`) ?? firstMore.current)?.focus()
    }
    moreShown.current = expanded
  }, [expanded])

  const waiting = overview.waiting.rows
  const shown = expanded ? waiting : waiting.slice(0, NEEDS_YOU_SHOWN)
  const rows: CursorRow[] = [
    ...overview.running.map((run) => ({
      page: runHref(run.id),
      github: run.issue ? issueUrl(run.issue) : null,
    })),
    ...shown.map((row) => waitingTarget(row, runHref)),
  ]
  const open = (row: CursorRow | undefined) => {
    if (!row) return
    if (row.page !== null) navigate ? navigate(row.page) : onOpenUrl(row.page)
    else if (row.github !== null) onOpenUrl(row.github)
  }
  const cursor = useRowCursor({
    count: rows.length,
    onOpen: (index) => open(rows[index]),
    enabled: singleKeys,
  })
  useHotkeys([{
    keys: `o`,
    handler: () => {
      const github = rows[cursor.index]?.github
      if (github) onOpenUrl(github)
    },
  }], { enabled: singleKeys })

  if (overview.projects.length === 0) {
    return (
      <>
        <FirstLine overview={overview} />
        <Card>
          <EmptyState
            inset
            title={T.noProjectsTitle}
            description={T.noProjectsBody}
            action={
              <Button href={ADD_PROJECT_PATH} navigate={navigate} class={TAP}>
                {T.addProject}
              </Button>
            }
          />
        </Card>
      </>
    )
  }

  const alarms = nowAlarms(overview)
  const banners = nowBanners(overview)
  const remaining = waiting.length - shown.length
  return (
    <>
      <div class="flex flex-col gap-4">
        <FirstLine overview={overview} />
        <Today overview={overview} />
      </div>
      {error !== null && online
        ? (
          <div class="flex flex-col items-start gap-3" data-e2e="now-error">
            <ErrorState message={T.error(T.title)} />
            <Button variant="secondary" onClick={props.onRetry} class={TAP}>{T.retry}</Button>
          </div>
        )
        : null}
      {alarms.length > 0 || banners.length > 0
        ? (
          <div class="flex flex-col gap-2" data-e2e="now-alarms">
            {alarms.map((alarm) => (
              <Alarm key={alarmKey(alarm)} alarm={alarm} runHref={runHref} navigate={navigate} />
            ))}
            {banners.map((banner) =>
              banner.kind === `paused`
                ? (
                  <Notice key="paused" tone="warning" title={T.paused} data-e2e="now-paused">
                    <AlarmBody>
                      <span class="whitespace-pre-wrap wrap-anywhere" dir="auto">
                        {banner.reason}
                      </span>
                      <span>{T.pausedBody}</span>
                    </AlarmBody>
                  </Notice>
                )
                : (
                  <Notice
                    key={banner.kind === `stale` ? `stale` : banner.repo}
                    tone="warning"
                    data-e2e="now-banner"
                  >
                    {banner.kind === `stale`
                      ? T.stale(format.time(banner.checkedAt))
                      : T.unread(banner.repo)}
                  </Notice>
                )
            )}
          </div>
        )
        : null}
      <Section
        title={overview.running.length > 0
          ? T.runningTitle(overview.running.length)
          : T.runningEmptyTitle}
        data-e2e="now-running"
      >
        {overview.running.length > 0
          ? (
            <Card class="divide-y divide-subtle overflow-hidden">
              {overview.running.map((run, index) => (
                <RunRow
                  key={run.id}
                  run={run}
                  now={now}
                  live={online}
                  href={runHref(run.id)}
                  navigate={navigate}
                  cursor={cursor.rowProps(index)}
                />
              ))}
            </Card>
          )
          : <NothingRunning anyLeadLimit={overview.anyLeadLimit} navigate={navigate} />}
      </Section>
      {waiting.length > 0
        ? (
          <Section title={T.needsYouTitle(needsYouCount(overview))} data-e2e="now-needs-you">
            <Card class="divide-y divide-subtle overflow-hidden">
              {shown.map((row, index) => {
                const props = cursor.rowProps(overview.running.length + index)
                return (
                  <WaitingLine
                    key={`${row.kind}:${row.runId ?? ``}:${row.issue ?? ``}:${row.since}`}
                    row={row}
                    now={now}
                    target={rows[overview.running.length + index]}
                    navigate={navigate}
                    cursor={{
                      ...props,
                      ref: (element) => {
                        props.ref(element)
                        if (index === NEEDS_YOU_SHOWN) firstMore.current = element
                      },
                    }}
                  />
                )
              })}
            </Card>
            {remaining > 0
              ? (
                <Button
                  variant="ghost"
                  class={`self-start ${TAP}`}
                  onClick={() => setExpanded(true)}
                  data-e2e="now-show-more"
                >
                  {T.showMore(remaining)}
                </Button>
              )
              : null}
          </Section>
        )
        : null}
    </>
  )
}

/** Where a "Needs you" row leads: its run's page, else its GitHub address. */
function waitingTarget(row: WaitingRow, runHref: (id: string) => string): CursorRow {
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  return { page: row.runId ? runHref(row.runId) : null, github }
}

function alarmKey(alarm: NowAlarm): string {
  return alarm.kind === `failed` ? alarm.id : alarm.kind
}

/** The first line, always: "Nothing needs you. 2 runs working." or "3 things need you · 2 running". */
function FirstLine({ overview }: { overview: EngineOverview }): JSX.Element {
  return <p class="text-lg font-semibold" data-e2e="now-first-line">{firstLine(overview)}</p>
}

/** The muted "Today" strip: spent today of the cap, and merged issues per $100 over 7 days. */
function Today({ overview }: { overview: EngineOverview }): JSX.Element {
  const { merged7, cost7 } = overview.kpis
  // No merged issue or no spend has no ratio, so the fact hides rather than show a dash.
  const merged = merged7 > 0 && cost7 > 0 ? perHundred(merged7, cost7) : null
  return (
    <div class="grid gap-4 text-muted sm:grid-cols-2" data-e2e="now-today">
      <UsageMeter
        label={T.spentToday}
        used={overview.banner.todayUsd}
        limit={overview.banner.budgetUsd}
        format={usd}
        warnAt={BUDGET_WARN_PERCENT}
      />
      {merged
        ? (
          <p class="flex flex-col gap-1 text-sm" data-e2e="now-merged">
            <span class="font-medium">{T.merged7}</span>
            <span>
              <span class="font-semibold">{merged.value}</span> · {merged.sub}
            </span>
          </p>
        )
        : null}
    </div>
  )
}

/** One alarm, in three lines where it fits: what happened, what the system did, one action. */
function Alarm(
  { alarm, runHref, navigate }: {
    alarm: NowAlarm
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const format = useFormat()
  const action = (href: string, label: string) => (
    <Button variant="secondary" href={href} navigate={navigate} class={TAP}>{label}</Button>
  )
  if (alarm.kind === `budget`) {
    return (
      <Notice
        tone="danger"
        title={T.budgetSpent(usd(alarm.todayUsd), usd(alarm.budgetUsd))}
        action={action(RINGMASTER_PATHS.spend, T.changeBudget)}
        data-e2e="now-alarm"
      >
        {T.budgetSpentBody}
      </Notice>
    )
  }
  const name = runName(alarm, `${format.dayMonth(alarm.startedAt)} ${format.time(alarm.startedAt)}`)
  return (
    <Notice
      tone="danger"
      title={T.runFailed(name)}
      action={action(runHref(alarm.id), T.openRun)}
      data-e2e="now-alarm"
    >
      {FAILED_MEANING[alarm.status] ?? FAILED_MEANING.failed}
    </Notice>
  )
}

function AlarmBody({ children }: { children: ComponentChildren }): JSX.Element {
  return <span class="flex flex-col gap-1">{children}</span>
}

/** "Nothing is running", with Open projects when every lead limit is 0. */
function NothingRunning(
  { anyLeadLimit, navigate }: { anyLeadLimit: boolean; navigate?: Navigate },
): JSX.Element {
  if (anyLeadLimit) {
    return <p class="text-muted" data-e2e="now-nothing-running">{T.nothingRunning}</p>
  }
  return (
    <Card>
      <EmptyState
        inset
        description={T.allLimitsZero}
        action={
          <Button
            variant="secondary"
            href={RINGMASTER_PATHS.projects}
            navigate={navigate}
            class={TAP}
          >
            {T.openProjects}
          </Button>
        }
      />
    </Card>
  )
}

type CursorProps = ReturnType<ReturnType<typeof useRowCursor>[`rowProps`]>

/**
 * A running run: on a phone the mark and the issue, the title in two lines, then the "Now:" line,
 * the time and the cost; from `sm` the mark, issue and title, time and cost on one line, with the
 * project and the "Now:" line under it.
 */
function RunRow(
  { run, now, live, href, navigate, cursor }: {
    run: RunningRun
    now: number
    live: boolean
    href: string
    navigate?: Navigate
    cursor: CursorProps
  },
): JSX.Element {
  const issue = run.issue ? issueNumber(run.issue) : null
  const title = run.title ?? (issue ? null : runName(run, ``).replace(/, $/, ``))
  const elapsed = (
    <Elapsed
      start={run.startedAt}
      now={live ? undefined : now}
      labels={{ duration: (ms) => duration(ms / 1000) }}
    />
  )
  const figures = (
    <>
      {elapsed}
      {` · ${usd(run.costUsd)}`}
    </>
  )
  return (
    <CursorRowBox cursor={cursor} e2e="now-running-row">
      <Link href={href} navigate={navigate} class={ROW}>
        <span class="flex min-w-0 items-center gap-2">
          <EngineStatus label={runStatus(`running`)} />
          <span class="font-medium sm:hidden">
            {[run.project, issue].filter(Boolean).join(` `)}
          </span>
          <span class="hidden min-w-0 truncate font-medium sm:inline" dir="auto">
            {[issue, title].filter(Boolean).join(` `)}
          </span>
          <span class="ms-auto hidden shrink-0 text-sm text-muted sm:inline">
            {run.project} · {figures}
          </span>
        </span>
        {title
          ? <span class="line-clamp-2 wrap-anywhere sm:hidden" dir="auto">{title}</span>
          : null}
        <span class={`text-sm text-muted wrap-anywhere ${run.note ? `` : `sm:hidden`}`}>
          {run.note ? <span dir="auto">{T.nowNote(run.note)}</span> : null}
          <span class="sm:hidden">{run.note ? ` · ` : ``}{figures}</span>
        </span>
      </Link>
    </CursorRowBox>
  )
}

/**
 * The element the page's row cursor highlights and scrolls to. Preact passes no `ref` through
 * `Link`, so the cursor's props sit on this box around the row's link.
 */
function CursorRowBox(
  { cursor, e2e, children }: { cursor: CursorProps; e2e: string; children: ComponentChildren },
): JSX.Element {
  return (
    <div
      ref={cursor.ref}
      aria-current={cursor[`aria-current`]}
      class={cursor.class}
      data-e2e={e2e}
    >
      {children}
    </div>
  )
}

/** A "Needs you" row: its kind, title, project, age and when it was pushed, on one line from `sm`. */
function WaitingLine(
  { row, now, target, navigate, cursor }: {
    row: WaitingRow
    now: number
    target: CursorRow
    navigate?: Navigate
    cursor: CursorProps
  },
): JSX.Element {
  const format = useFormat()
  const badge = waitingBadge(row.kind)
  const meta = [
    row.project,
    age(now - Date.parse(row.since)),
    row.pushedAt ? T.pushed(format.time(row.pushedAt)) : null,
  ].filter(Boolean).join(` · `)
  const body = (
    <>
      <span class="flex min-w-0 items-center gap-2 sm:flex-1">
        <span class="shrink-0">
          <Badge text={badge.text} color={badge.color} type="outline" />
        </span>
        <span class="line-clamp-2 min-w-0 wrap-anywhere sm:line-clamp-1" dir="auto">
          {row.title}
        </span>
      </span>
      <span class="shrink-0 text-sm text-muted">{meta}</span>
    </>
  )
  const layout = `${ROW} sm:flex-row sm:items-center sm:gap-4`
  const href = target.page ?? target.github
  return (
    <CursorRowBox cursor={cursor} e2e="now-needs-row">
      {href === null ? <div class={layout}>{body}</div> : (
        <Link
          href={href}
          navigate={target.page !== null ? navigate : undefined}
          class={layout}
        >
          {body}
        </Link>
      )}
    </CursorRowBox>
  )
}
