/**
 * Now (spy4x/ringmaster#195): the operator's home. Its first line says whether anything needs the
 * owner; under it come today's spend, the alarms he can act on, the runs going now and "Needs you".
 * **Answer next** (`a`), or Enter on a "Needs you" row, opens the answer panel
 * ({@link AnswerPanel}): one unanswered row at a time, moving on to the next after each answer.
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
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { IconChatBubble } from "@spy4x/preact-icons"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { EngineStatus } from "./engine-parts.tsx"
import { UsageMeter } from "@spy4x/preact-ui/usage-meter"
import {
  type EngineOverview,
  githubHref,
  issueUrl,
  needsYouCount,
  type RunningRun,
  waitingKey,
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
import { AnswerPanel, type AnswerStatus, type NowAnswer } from "./now-answer-panel.tsx"
import {
  age,
  answeredWith,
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
  /** Whether single-key shortcuts (`a`, `j`, `k`, `o`, and the panel's keys) are on. */
  singleKeys?: boolean
  /** Saves an answer to a "Needs you" row; the row comes back with its `answer` once it is saved. */
  onAnswer: (row: WaitingRow, answer: NowAnswer) => void
  /** The answer being saved, or the last one that failed, and the row it is for. */
  answering?: AnswerState | null
  /**
   * What the panel says about the last answer while it is open: its confirmation with Undo, or
   * what an Undo came to. The app's toasts sit under the panel, so they cannot say it there.
   */
  status?: AnswerStatus | null
  /** Takes the last answer back, from the panel's Undo. */
  onUndo?: () => void
  /** Called with `true` when the answer panel opens and `false` when it closes. */
  onPanelChange?: (open: boolean) => void
  /**
   * Called once mounted with what opens the answer panel on the unanswered row with a
   * {@link waitingKey}, focused in it as **Answer next** does, and with `null` once unmounted: for a
   * command palette's pick. A key no row waits under opens nothing.
   */
  onAskOpener?: (open: ((key: string) => void) | null) => void
}

/** Where the answer to one row stands: saving, or failed with what to show in the panel. */
export interface AnswerState {
  /** The row's {@link waitingKey}. */
  key: string
  pending: boolean
  error: string | null
}

/** The row the answer panel shows, and where it sat in the list when last seen. */
interface OpenAsk {
  key: string
  index: number
}

/** One row the page's cursor moves over: where Enter and `o` take it. */
interface CursorRow {
  /** The in-app page, or `null` when the row opens on GitHub. */
  page: string | null
  /** The row's GitHub address, only ever `https://github.com/…`. */
  github: string | null
  /** An unanswered "Needs you" row, which Enter opens in the answer panel. */
  ask?: WaitingRow
}

/**
 * Now: the first line, today's spend, alarms, banners, running runs and Needs you, with
 * **Answer next** and the answer panel over them.
 */
export function NowScreen(props: NowScreenProps): JSX.Element {
  const { overview, error, online, answering, singleKeys = true } = props
  const rows = overview?.waiting.rows ?? []
  const queue = unanswered(rows)
  const [open, setOpen] = useState<OpenAsk | null>(null)
  const current = open === null ? null : currentAsk(queue, open)
  const shownKey = current === null ? null : waitingKey(current.row)
  const header = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  // The panel follows the row it shows; once that row is answered or gone it shows the next one.
  useEffect(() => {
    if (open === null) return
    if (current === null) setOpen(null)
    else if (shownKey !== open.key || current.index !== open.index) {
      setOpen({ key: shownKey!, index: current.index })
    }
  })
  // The panel closed with nothing focused, or on a row it answered: focus goes back to Now.
  useEffect(() => {
    if (wasOpen.current && current === null) focusAfterPanel(header.current)
    if (wasOpen.current !== (current !== null)) props.onPanelChange?.(current !== null)
    wasOpen.current = current !== null
  })
  const openAsk = (entry: QueueEntry) => setOpen({ key: waitingKey(entry.row), index: entry.index })
  const latest = useRef(queue)
  latest.current = queue
  useEffect(() => {
    props.onAskOpener?.((key) => {
      const entry = latest.current.find((waiting) => waitingKey(waiting.row) === key)
      if (entry) openAsk(entry)
    })
    return () => props.onAskOpener?.(null)
  }, [])
  const answerNext = overview !== null && overview.projects.length > 0 && queue.length > 0
    ? (
      <PageAction
        label={T.answerNext}
        Icon={IconChatBubble}
        onClick={() => openAsk(queue[0])}
        hotkey={singleKeys ? `a` : undefined}
        dataE2E="now-answer-next"
      />
    )
    : undefined
  return (
    <Stack gap="lg">
      <div ref={header}>
        <PageHeader
          title={T.title}
          subtitle={T.subtitle}
          titleDataE2E="now-title"
          action={answerNext}
        />
      </div>
      <Connection {...props} />
      {overview !== null
        ? (
          <NowBody
            {...props}
            overview={overview}
            onOpenAsk={(row) => openAsk({ row, index: rows.indexOf(row) })}
          />
        )
        : !online
        ? <EmptyState title={T.offlineEmpty} />
        : error !== null
        ? <SectionErrors onRetry={props.onRetry} />
        : <Loading />}
      {overview !== null && current !== null
        ? (
          <AnswerPanel
            row={current.row}
            position={current.position + 1}
            total={queue.length}
            now={Date.parse(overview.now)}
            pending={answering?.key === shownKey && answering.pending}
            error={answering?.key === shownKey ? answering.error : null}
            status={props.status ?? null}
            onUndo={props.onUndo}
            singleKeys={singleKeys}
            runHref={props.runHref}
            navigate={props.navigate}
            onAnswer={(answer) => props.onAnswer(current.row, answer)}
            onMove={(step) => {
              const next = queue[current.position + step]
              if (next) openAsk(next)
            }}
            onClose={() => setOpen(null)}
          />
        )
        : null}
    </Stack>
  )
}

/** An unanswered "Needs you" row and its place in the whole list. */
interface QueueEntry {
  row: WaitingRow
  index: number
}

/** The rows that wait unanswered, oldest first: the panel's queue. */
function unanswered(rows: readonly WaitingRow[]): QueueEntry[] {
  return rows.flatMap((row, index) => row.answer === null ? [{ row, index }] : [])
}

/**
 * The row the panel shows: the open one while it waits, else the first unanswered row at or after
 * the place it had, else the first one; `null` when nothing waits.
 */
function currentAsk(
  queue: readonly QueueEntry[],
  open: OpenAsk,
): (QueueEntry & { position: number }) | null {
  if (queue.length === 0) return null
  const same = queue.findIndex((entry) => waitingKey(entry.row) === open.key)
  const position = same >= 0
    ? same
    : Math.max(0, queue.findIndex((entry) => entry.index >= open.index))
  return { ...queue[position], position }
}

/**
 * Where focus goes when the panel closes and left it nowhere (on the page's body, or on a row that
 * is gone): Answer next while something still waits, else Now's heading.
 */
function focusAfterPanel(header: HTMLElement | null): void {
  const active = header?.ownerDocument.activeElement
  if (!header || (active && active !== header.ownerDocument.body && active.isConnected)) return
  const next = header.querySelector<HTMLElement>(`[data-e2e="now-answer-next"]`)
  if (next) return next.focus()
  const heading = header.querySelector<HTMLElement>(`h1`)
  if (!heading) return
  heading.tabIndex = -1
  heading.focus()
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

function NowBody(
  props: NowScreenProps & { overview: EngineOverview; onOpenAsk: (row: WaitingRow) => void },
): JSX.Element {
  const { overview, error, online, runHref, onOpenUrl, navigate, singleKeys = true } = props
  const now = Date.parse(overview.now)
  const format = useFormat()
  const [expanded, setExpanded] = useState(false)
  const firstMore = useRef<HTMLElement | null>(null)
  const moreShown = useRef(false)
  // "Show N more" disappears once pressed, so focus moves to the first row it revealed.
  useEffect(() => {
    if (expanded && !moreShown.current) {
      ;(firstMore.current?.querySelector<HTMLElement>(`a, button`) ?? firstMore.current)?.focus()
    }
    moreShown.current = expanded
  }, [expanded])

  // Answered rows stay listed, after the ones that still wait.
  const waiting = [
    ...overview.waiting.rows.filter((row) => row.answer === null),
    ...overview.waiting.rows.filter((row) => row.answer !== null),
  ]
  const unansweredCount = needsYouCount(overview)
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
    if (row.ask) props.onOpenAsk(row.ask)
    else if (row.page !== null) navigate ? navigate(row.page) : onOpenUrl(row.page)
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
          <Section
            title={unansweredCount > 0 ? T.needsYouTitle(unansweredCount) : T.answeredTitle}
            data-e2e="now-needs-you"
          >
            <Card class="divide-y divide-subtle overflow-hidden">
              {shown.map((row, index) => {
                const rowProps = cursor.rowProps(overview.running.length + index)
                return (
                  <WaitingLine
                    key={`${row.kind}:${waitingKey(row)}`}
                    row={row}
                    now={now}
                    target={rows[overview.running.length + index]}
                    navigate={navigate}
                    onOpenAsk={props.onOpenAsk}
                    cursor={{
                      ...rowProps,
                      ref: (element) => {
                        rowProps.ref(element)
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

/**
 * Where a "Needs you" row leads: an unanswered one to the answer panel, an answered one to its
 * run's page, else its GitHub address.
 */
function waitingTarget(row: WaitingRow, runHref: (id: string) => string): CursorRow {
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const page = row.runId ? runHref(row.runId) : null
  return row.answer === null ? { page, github, ask: row } : { page, github }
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

/**
 * A "Needs you" row: its kind, title, project, age and when it was pushed, on one line from `sm`.
 * An unanswered row is a button that opens the answer panel; an answered one says what it was
 * answered with and when, and links to its run or GitHub.
 */
function WaitingLine(
  { row, now, target, navigate, cursor, onOpenAsk }: {
    row: WaitingRow
    now: number
    target: CursorRow
    navigate?: Navigate
    cursor: CursorProps
    onOpenAsk: (row: WaitingRow) => void
  },
): JSX.Element {
  const format = useFormat()
  const badge = waitingBadge(row.kind)
  const meta = [
    row.project,
    row.answer !== null
      ? T.answered(answeredWith(row.kind, row.answer), format.time(row.answer.at))
      : age(now - Date.parse(row.since)),
    row.answer === null && row.pushedAt ? T.pushed(format.time(row.pushedAt)) : null,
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
      {target.ask
        ? (
          <button
            type="button"
            class={`${layout} w-full cursor-pointer text-start`}
            onClick={() => onOpenAsk(row)}
          >
            {body}
          </button>
        )
        : href === null
        ? <div class={layout}>{body}</div>
        : (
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
