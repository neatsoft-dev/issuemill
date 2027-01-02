/**
 * Now (spy4x/ringmaster-prototype#195): the operator's home. Its first line says whether anything needs the
 * owner; under it come today's spend, the alarms he can act on, the runs going now and "Needs you".
 * **Answer next** (`a`), or Enter on a "Needs you" row, hands the question to the decision dock
 * (`decision-dock.tsx`), which answers one row at a time.
 *
 * @module
 */
import type { ComponentChildren, JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Section, Stack } from "@spy4x/preact-ui/layout"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageAction, PageHeader } from "@spy4x/preact-ui/page-header"
import { IconChatBubble } from "@spy4x/preact-icons"
import { useRowCursor } from "@spy4x/preact-ui/row-cursor"
import { DashboardGroups } from "./dashboard-groups.tsx"
import { type CursorRow, RUNNING_GRID, RunRow, WaitingLine, waitingTarget } from "./engine-rows.tsx"
import { Link } from "@spy4x/preact-ui/link"
import { LINK, ReadFailure, SpentToday, unbroken } from "./engine-parts.tsx"
import {
  type EngineOverview,
  heldGroups,
  issueUrl,
  type Standstill,
  unansweredCount,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import type { ConnectionStatus } from "./shell/frame.tsx"
import { centsMicros, duration, usd } from "./engine-overview-text.ts"
import { perHundred } from "./engine-overview-screen.tsx"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Rich } from "@spy4x/preact-ui/i18n"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { useAppText } from "./shell/i18n.ts"
import {
  dayAwareTime,
  firstLine,
  LIVE_AGAIN_MS,
  NEEDS_YOU_SHOWN,
  type NowAlarm,
  nowAlarms,
  nowBanners,
} from "./now-text.ts"
import { useWaited } from "./notes/notes-screen.tsx"
import { type Navigate, RINGMASTER_PATHS } from "./shell/progressive.tsx"

/** Where the add-project page will live (ui-layout rule 2: creating is never a dialog). */
export const ADD_PROJECT_PATH = `${RINGMASTER_PATHS.projects}/new`

export interface NowScreenProps {
  /** The last overview read, or `null` while none has arrived. Kept while offline. */
  overview: EngineOverview | null
  /** Why the last read failed: the server refused, or it could not be reached; `null`: it did not. */
  failure: `refused` | `unreachable` | null
  /** Reads the overview again. */
  onRetry: () => void
  /** Whether the browser has a network. */
  online: boolean
  /**
   * When the device's copy shown was taken (ISO), online too, as when the server did not answer:
   * the page says it shows a copy, and running runs' times stop. `null` or left out: the overview
   * is the server's answer, or none.
   */
  readAt?: string | null
  /** Where the live connection stands. */
  connection: ConnectionStatus
  /** A run's page. */
  runHref: (id: string) => string
  /** Opens a GitHub address, for `o` and for Enter on a row with no run page. */
  onOpenUrl: (url: string) => void
  /** Follows an in-app link without a page load. */
  navigate?: Navigate
  /** Whether single-key shortcuts (`a`, `j`, `k`, `o`) are on. */
  singleKeys?: boolean
  /** Answer next: the decision dock expands, or blinks while it is open, on its next question. */
  onAnswerNext: () => void
  /** Enter or a click on an unanswered "Needs you" row: the decision dock opens on that row. */
  onOpenRow: (row: WaitingRow) => void
  /** The name of the group Now shows, for the title; left out while Now shows no one group. */
  group?: string
  /**
   * "All my groups": whether it is pressed, and what pressing it does. Left out, the person has
   * only one group and there is nothing to widen to. Pressed, the title says all groups.
   */
  allGroups?: { pressed: boolean; onToggle: () => void }
}

/** Where the answer to one row stands: saving, or failed with what to show in the dock. */
export interface AnswerState {
  /** The row as it was answered, to name it in a failure when no list holds it any more. */
  row: WaitingRow
  pending: boolean
  error: string | null
}

/**
 * Now: the first line, today's spend, alarms, banners, running runs and Needs you, with
 * **Answer next**, which hands the question to the decision dock.
 */
export function NowScreen(props: NowScreenProps): JSX.Element {
  const { overview, failure, online, singleKeys = true } = props
  const t = useAppText()
  const waits = overview?.waiting.rows.some((row) => row.answer === null) ?? false
  const answerNext = overview !== null && (overview.projects?.length ?? 0) > 0 && waits
    ? (
      <PageAction
        label={t.t(`Now.answerNext`)}
        Icon={IconChatBubble}
        onClick={props.onAnswerNext}
        hotkey={singleKeys ? `a` : undefined}
        dataE2E="now-answer-next"
      />
    )
    : undefined
  const { group, allGroups } = props
  const title = allGroups?.pressed
    ? t.t(`Now.titleAll`)
    : group !== undefined
    ? t.t(`Now.titleGroup`, { group: isolate(group) })
    : t.t(`Now.title`)
  return (
    <Stack gap="lg">
      <PageHeader
        title={title}
        subtitle={t.t(`Now.subtitle`)}
        titleDataE2E="now-title"
        action={answerNext}
      />
      <DashboardGroups now allGroups={allGroups} />
      <Connection {...props} />
      {overview !== null
        ? <NowBody {...props} overview={overview} />
        : !online
        ? (
          <Card data-e2e="now-offline-empty">
            <EmptyState inset title={t.t(`Now.offlineEmpty`)} />
          </Card>
        )
        : failure !== null
        ? <SectionErrors failure={failure} onRetry={props.onRetry} />
        : <Loading />}
    </Stack>
  )
}

/**
 * The connection, only while it is not live (ui-layout rule 9), and "Live again." after. A copy
 * shown says so first, with the time it was taken, online too.
 */
function Connection(
  { overview, online, connection, readAt = null }: NowScreenProps,
): JSX.Element | null {
  const format = useFormat()
  const t = useAppText()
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
  // Offline before the copy's read answers, the overview's own time stands in for the copy's.
  const copyAt = overview === null ? null : readAt ?? (online ? null : overview.now)
  if (copyAt !== null) {
    return (
      <Notice tone="warning" data-e2e="now-offline">
        {t.t(`Now.offline`, { time: unbroken(dayAwareTime(format, copyAt, new Date())) })}
      </Notice>
    )
  }
  if (down) {
    return <Notice tone="warning" data-e2e="now-reconnecting">{t.t(`Now.reconnecting`)}</Notice>
  }
  if (back) {
    return <Notice tone="success" live data-e2e="now-live-again">{t.t(`Now.liveAgain`)}</Notice>
  }
  return null
}

/** One pulsing placeholder bar; the pulse stops under reduced motion. */
const BAR = `animate-pulse rounded bg-track motion-reduce:animate-none`

/** A section's skeleton: its title, then `rows` rows in a card, each as tall as a real row. */
function SkeletonSection({ rows }: { rows: number }): JSX.Element {
  return (
    <div class="flex flex-col gap-3">
      <div class={`${BAR} h-5 w-32`} />
      <Card class="divide-y divide-subtle overflow-hidden">
        {Array.from({ length: rows }, (_, index) => (
          <div
            key={index}
            class="flex min-h-14 items-center gap-2 px-4 py-3 sm:min-h-9 sm:px-6 sm:py-1"
            data-e2e="now-skeleton-row"
          >
            <div class={`${BAR} size-4 shrink-0 rounded-full`} />
            <div class={`${BAR} h-4 min-w-0 flex-1`} />
            <div class={`${BAR} hidden h-4 w-28 shrink-0 sm:block`} />
          </div>
        ))}
      </Card>
    </div>
  )
}

/**
 * Nothing for a fast read, then skeletons shaped like Now: the first line, the
 * "Today" meter, then Running now and Needs you as rows.
 */
function Loading(): JSX.Element {
  const t = useAppText()
  const shown = useWaited(true)
  return (
    <div role="status" aria-label={t.t(`Now.loading`)} data-e2e="now-loading">
      {shown
        ? (
          <div class="flex flex-col gap-6" aria-hidden="true">
            <div class="flex flex-col gap-4">
              <div class={`${BAR} h-6 w-56 max-w-full`} data-e2e="now-skeleton-first-line" />
              <div class="grid gap-4 sm:grid-cols-2" data-e2e="now-skeleton-today">
                <div class="flex flex-col gap-2">
                  <div class={`${BAR} h-4 w-40`} />
                  <div class={`${BAR} h-2 w-full rounded-full`} />
                </div>
              </div>
            </div>
            <SkeletonSection rows={2} />
            <SkeletonSection rows={3} />
          </div>
        )
        : null}
    </div>
  )
}

/**
 * The read failed with nothing to show: each section's area says so, with Try again. A refusal
 * covers the whole page, so it says so once.
 */
function SectionErrors(
  { failure, onRetry }: { failure: `refused` | `unreachable`; onRetry: () => void },
): JSX.Element {
  const t = useAppText()
  const messages = failure === `refused`
    ? [t.t(`Now.refused`)]
    : [t.t(`Now.errorToday`), t.t(`Now.errorRunning`), t.t(`Now.errorNeedsYou`)]
  return (
    <>
      {messages.map((message) => (
        <ReadFailure
          key={message}
          message={message}
          onRetry={onRetry}
          retryLabel={t.t(`Now.retry`)}
          dataE2E="now-error"
        />
      ))}
    </>
  )
}

function NowBody(
  props: NowScreenProps & { overview: EngineOverview },
): JSX.Element {
  const { overview, failure, online, runHref, onOpenUrl, navigate, singleKeys = true } = props
  // Live only online and on the server's answer: the device's copy never passes for live.
  const live = online && (props.readAt ?? null) === null
  const now = Date.parse(overview.now)
  const t = useAppText()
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
  // Its own rows only: a held group counts in the first line and the rail, but is no row here.
  const openCount = unansweredCount(overview.waiting.rows)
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
    if (row.ask) props.onOpenRow(row.ask)
    else if (row.page !== null) navigate ? navigate(row.page) : onOpenUrl(row.page)
    else if (row.github !== null) onOpenUrl(row.github)
  }
  const cursor = useRowCursor({
    count: rows.length,
    rowKeys: [
      ...overview.running.map((run) => `run:${run.id}`),
      ...shown.map((row) => `${row.kind}:${waitingKey(row)}`),
    ],
    onOpen: (index) => open(rows[index]),
    enabled: singleKeys,
  })
  /**
   * Focus landing in row `row` (Tab, a click) moves the cursor there too, so one row stays
   * highlighted. It sets the cursor with `moveTo`, only while the row keys are on: with them off
   * the highlight stays where it is.
   */
  const follow = (row: number) => () => {
    if (singleKeys && row !== cursor.index) cursor.moveTo(row)
  }
  useHotkeys([{
    keys: `o`,
    handler: () => {
      const github = rows[cursor.index]?.github
      if (github) onOpenUrl(github)
    },
  }], { enabled: singleKeys })

  if (overview.projects?.length === 0) {
    return (
      <>
        <FirstLine overview={overview} />
        <Card>
          <EmptyState
            inset
            title={t.t(`Now.noProjectsTitle`)}
            description={t.t(`Now.noProjectsBody`)}
            action={
              <Button href={ADD_PROJECT_PATH} navigate={navigate} class={TOUCH_HEIGHT}>
                {t.t(`Now.addProject`)}
              </Button>
            }
          />
        </Card>
      </>
    )
  }

  const alarms = nowAlarms(overview)
  const standstills = overview.standstills ?? []
  const banners = nowBanners(overview)
  const remaining = waiting.length - shown.length
  return (
    <>
      <div class="flex flex-col gap-4">
        <FirstLine overview={overview} />
        <Today overview={overview} navigate={navigate} />
      </div>
      {failure !== null && online
        ? (
          <ReadFailure
            message={failure === `refused` ? t.t(`Now.refused`) : t.t(`Now.errorPage`)}
            onRetry={props.onRetry}
            retryLabel={t.t(`Now.retry`)}
            dataE2E="now-error"
          />
        )
        : null}
      {alarms.length > 0 || standstills.length > 0 || banners.length > 0
        ? (
          <div class="flex flex-col gap-2" data-e2e="now-alarms">
            {alarms.map((alarm) => (
              <Alarm key={alarmKey(alarm)} alarm={alarm} runHref={runHref} navigate={navigate} />
            ))}
            {standstills.map((stretch) => (
              <StandstillLine
                key={stretch.id}
                stretch={stretch}
                now={overview.now}
                navigate={navigate}
              />
            ))}
            {banners.map((banner) =>
              banner.kind === `paused`
                ? (
                  <Notice
                    key="paused"
                    tone="warning"
                    title={t.t(`Now.paused`)}
                    data-e2e="now-paused"
                  >
                    <AlarmBody>
                      <span class="whitespace-pre-wrap wrap-anywhere" dir="auto">
                        {banner.reason}
                      </span>
                      {banner.until === null
                        ? <span>{t.t(`Now.pausedBody`)}</span>
                        : (
                          <span data-e2e="now-paused-until">
                            <Rich
                              parts={t.parts(`Now.resumesAt`, {
                                time: dayAwareTime(format, banner.until, overview.now),
                              })}
                              tags={{
                                value: (text) => <time dateTime={banner.until!}>{text}</time>,
                              }}
                            />
                          </span>
                        )}
                    </AlarmBody>
                  </Notice>
                )
                : (
                  <Notice
                    key={banner.kind === `unread` ? banner.repo : banner.kind}
                    tone="warning"
                    data-e2e="now-banner"
                  >
                    {banner.kind === `github`
                      ? t.t(`Now.githubUsedUp`, {
                        time: unbroken(dayAwareTime(format, banner.until, overview.now)),
                      })
                      : banner.kind === `stale`
                      ? t.t(`Now.stale`, {
                        time: unbroken(dayAwareTime(format, banner.checkedAt, new Date())),
                      })
                      : t.t(`Now.unread`, { repo: banner.repo })}
                  </Notice>
                )
            )}
          </div>
        )
        : null}
      <Section
        title={overview.running.length > 0
          ? t.t(`Now.runningTitle`, { count: overview.running.length })
          : t.t(`Now.runningEmptyTitle`)}
        data-e2e="now-running"
      >
        {overview.running.length > 0
          ? (
            <Card class={`${RUNNING_GRID} divide-y divide-subtle overflow-hidden`}>
              {overview.running.map((run, index) => (
                <RunRow
                  key={run.id}
                  run={run}
                  now={now}
                  live={live}
                  href={runHref(run.id)}
                  navigate={navigate}
                  cursor={{ ...cursor.rowProps(index), onFocusIn: follow(index) }}
                />
              ))}
            </Card>
          )
          : <NothingRunning anyLeadLimit={overview.anyLeadLimit} navigate={navigate} />}
      </Section>
      {waiting.length > 0
        ? (
          <Section
            title={openCount > 0
              ? t.t(`Now.needsYouTitle`, { count: openCount })
              : t.t(`AnswerPanel.answeredTitle`)}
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
                    onOpenAsk={props.onOpenRow}
                    cursor={{
                      ...rowProps,
                      onFocusIn: follow(overview.running.length + index),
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
                  class={`self-start ${TOUCH_HEIGHT}`}
                  onClick={() => setExpanded(true)}
                  data-e2e="now-show-more"
                >
                  {t.t(`Now.showMore`, { count: remaining })}
                </Button>
              )
              : null}
          </Section>
        )
        : null}
    </>
  )
}

function alarmKey(alarm: NowAlarm): string {
  return `${alarm.kind}:${alarm.id}`
}

/** The first line, always: "Nothing needs you. 2 runs working." or "3 things need you · 2 running". */
function FirstLine({ overview }: { overview: EngineOverview }): JSX.Element {
  const t = useAppText()
  return <p class="text-lg font-semibold" data-e2e="now-first-line">{firstLine(overview, t)}</p>
}

/**
 * The muted "Today" strip: spent today of the group limits' sum, red while a group is held,
 * merged issues per $100 over 7 days, and last two quiet links: the daily digests, what the lead
 * reported each night, and the weekly messages, what shipped and the ideas to approve.
 */
function Today(
  { overview, navigate }: { overview: EngineOverview; navigate?: Navigate },
): JSX.Element {
  const t = useAppText()
  const { merged7, cost7Micros } = overview.kpis ?? { merged7: 0, cost7Micros: 0 }
  // No merged issue or no spend has no ratio, so the fact hides rather than show a dash.
  const merged = merged7 > 0 && cost7Micros > 0
    ? {
      value: perHundred(merged7, cost7Micros, t).value,
      sub: t.t(`Now.mergedFor`, { count: merged7, cost: centsMicros(cost7Micros) }),
    }
    : null
  return (
    <div
      class="grid gap-4 text-muted sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:gap-x-8"
      data-e2e="now-today"
    >
      {overview.banner && (
        <SpentToday
          usedMicros={overview.banner.todayMicros}
          limitsUsd={overview.banner.limitsUsd}
          heldGroups={heldGroups(overview.banner).length}
          dataE2E="now-group-limits"
        />
      )}
      {merged
        ? (
          <p class="flex flex-col gap-1 text-sm" data-e2e="now-merged">
            <span class="font-medium">{t.t(`Now.merged7`)}</span>
            <span>
              <span class="font-semibold">{merged.value}</span> · {merged.sub}
            </span>
          </p>
        )
        : null}
      {
        /* The links are the strip's own last column, at its top right, so they read as the
          strip's links rather than part of the ratio, and add no row: 36 things that need the
          owner still fit one 1440 × 900 screen (e2e/dashboard.e2e.ts). */
      }
      {/* Pulled up by half its target's extra height, so the words line up with "Spent today". */}
      <p class="flex flex-wrap gap-x-4 text-sm sm:col-start-3 sm:row-start-1 sm:-mt-2">
        <Link
          href={RINGMASTER_PATHS.digests}
          navigate={navigate}
          class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
          data-e2e="now-digests"
        >
          {t.t(`Now.digests`)}
        </Link>
        <Link
          href={RINGMASTER_PATHS.weekly}
          navigate={navigate}
          class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
          data-e2e="now-weekly"
        >
          {t.t(`Now.weekly`)}
        </Link>
      </p>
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
  const t = useAppText()
  const action = (href: string, label: string) => (
    <Button variant="secondary" href={href} navigate={navigate} class={TOUCH_HEIGHT}>
      {label}
    </Button>
  )
  if (alarm.kind === `held`) {
    return (
      <Notice
        tone="danger"
        // The name isolated: an English page's translator leaves its values as they are, and a
        // name in a right-to-left script would turn the sentence around.
        title={t.t(`Now.groupHeld`, { group: isolate(alarm.name), limit: usd(alarm.limitUsd) })}
        action={action(RINGMASTER_PATHS.limits, t.t(`Now.openLimits`))}
        data-e2e="now-held"
      >
        {t.t(`Now.groupHeldBody`)}
      </Notice>
    )
  }
  return (
    <Notice
      tone="danger"
      class="wrap-anywhere"
      title={t.t(`Now.signIn`, { account: isolate(alarm.account) })}
      action={action(runHref(alarm.id), t.t(`Now.openRun`))}
      data-e2e="now-alarm"
    >
      <bdi class="wrap-anywhere">{alarm.name}</bdi>
    </Notice>
  )
}

/**
 * A group that stands still (docs/queue-pushes.md, "Standstill pushes"): for how many whole hours
 * by the overview's own `now`, why, and a link where the way out is known. It informs, so it is no
 * task and "Needs you" does not count it.
 */
function StandstillLine(
  { stretch, now, navigate }: { stretch: Standstill; now: string; navigate?: Navigate },
): JSX.Element {
  const t = useAppText()
  const hours = Math.floor((Date.parse(now) - Date.parse(stretch.startedAt)) / 3600_000)
  return (
    <Notice
      tone="warning"
      class="wrap-anywhere"
      title={t.t(`Now.standstill`, {
        group: isolate(stretch.group.name),
        // The number and its unit stay on one line.
        length: duration(hours * 3600, t.language).replace(/\s/g, `\u00a0`),
      })}
      action={stretch.ceiling
        ? (
          <Button
            variant="secondary"
            href={RINGMASTER_PATHS.runs}
            navigate={navigate}
            class={TOUCH_HEIGHT}
          >
            {t.t(`Now.openRuns`)}
          </Button>
        )
        : undefined}
      data-e2e="now-standstill"
    >
      <AlarmBody>
        <span class="whitespace-pre-wrap wrap-anywhere" dir="auto">{stretch.cause}</span>
        {stretch.redMains.map(({ repo, issue }) => {
          // A dot segment would change the destination even on a fixed GitHub origin.
          const safe = /^[a-zA-Z0-9][\w-]*\/(?!\.{1,2}$)[\w.-]{1,100}$/.test(repo)
          const fix = issue && issue.startsWith(`${repo}#`) && issueUrl(issue)
          const commits = t.t(`Now.viewCommits`)
          return (
            <span key={repo} class="flex flex-wrap items-center gap-x-2 wrap-anywhere">
              <span>{t.t(`Now.redMain`, { repo: isolate(repo) })}</span>
              {safe
                ? (
                  <a
                    class={`${LINK} ${TOUCH_HEIGHT} inline-flex items-center`}
                    href={fix || `https://github.com/${repo}/commits`}
                    aria-label={fix ? undefined : `${commits}, ${isolate(repo)}`}
                  >
                    {fix
                      ? t.t(`Now.openFix`, { issue: isolate(issue.split(`/`).pop()!) })
                      : commits}
                  </a>
                )
                : null}
            </span>
          )
        })}
      </AlarmBody>
    </Notice>
  )
}

function AlarmBody({ children }: { children: ComponentChildren }): JSX.Element {
  return <span class="flex flex-col gap-1">{children}</span>
}

/** "Nothing is running", with Open projects when no project is live. */
function NothingRunning(
  { anyLeadLimit, navigate }: { anyLeadLimit: boolean; navigate?: Navigate },
): JSX.Element {
  const t = useAppText()
  if (anyLeadLimit) {
    return <p class="text-muted" data-e2e="now-nothing-running">{t.t(`Now.nothingRunning`)}</p>
  }
  return (
    <Card>
      <EmptyState
        inset
        description={t.t(`Now.noLiveProjects`)}
        action={
          <Button
            variant="secondary"
            href={RINGMASTER_PATHS.projects}
            navigate={navigate}
            class={TOUCH_HEIGHT}
          >
            {t.t(`Now.openProjects`)}
          </Button>
        }
      />
    </Card>
  )
}
