/**
 * Now (spy4x/ringmaster-prototype#195): the operator's home. Its first line says whether anything needs the
 * owner; under it come today's spend, the alarms he can act on, the runs going now and "Needs you".
 * **Answer next** (`a`), or Enter on a "Needs you" row, opens the answer panel
 * ({@link AnswerPanel}): one unanswered row at a time, moving on to the next after each answer.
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
import { type CursorRow, RunRow, WaitingLine, waitingTarget } from "./engine-rows.tsx"
import { Link } from "@spy4x/preact-ui/link"
import { LINK, ReadFailure, SpentToday, unbroken } from "./engine-parts.tsx"
import {
  type EngineOverview,
  heldGroups,
  issueUrl,
  unansweredCount,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import type { ConnectionStatus } from "./frame.tsx"
import { centsMicros, runName, usd } from "./engine-overview-text.ts"
import { perHundred } from "./engine-overview-screen.tsx"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Rich } from "@spy4x/preact-ui/i18n"
import { useAppText } from "./i18n.ts"
import { AnswerPanel, type AnswerStatus, type NowAnswer } from "./now-answer-panel.tsx"
import {
  failedBody,
  firstLine,
  LIVE_AGAIN_MS,
  NEEDS_YOU_SHOWN,
  type NowAlarm,
  nowAlarms,
  nowBanners,
  pauseEndLabel,
  SKELETON_DELAY_MS,
} from "./now-text.ts"
import { type Navigate, RINGMASTER_PATHS } from "./progressive.tsx"

/** Where the add-project page will live (ui-layout rule 2: creating is never a dialog). */
export const ADD_PROJECT_PATH = `${RINGMASTER_PATHS.projects}/new`

/** A link alone on its line: the house touch target (ui-layout rule 8). */
const TAP = `min-h-11 sm:min-h-9`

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

/**
 * Now: the first line, today's spend, alarms, banners, running runs and Needs you, with
 * **Answer next** and the answer panel over them.
 */
export function NowScreen(props: NowScreenProps): JSX.Element {
  const { overview, failure, online, answering, singleKeys = true } = props
  const t = useAppText()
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
        label={t.t(`Now.answerNext`)}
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
          title={t.t(`Now.title`)}
          subtitle={t.t(`Now.subtitle`)}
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
        ? (
          <Card data-e2e="now-offline-empty">
            <EmptyState inset title={t.t(`Now.offlineEmpty`)} />
          </Card>
        )
        : failure !== null
        ? <SectionErrors failure={failure} onRetry={props.onRetry} />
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
        {t.t(`Now.offline`, { time: unbroken(format.time(copyAt)) })}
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
 * Nothing for {@link SKELETON_DELAY_MS}, then skeletons shaped like Now: the first line, the
 * "Today" meter, then Running now and Needs you as rows.
 */
function Loading(): JSX.Element {
  const t = useAppText()
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])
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
  props: NowScreenProps & { overview: EngineOverview; onOpenAsk: (row: WaitingRow) => void },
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
    if (row.ask) props.onOpenAsk(row.ask)
    else if (row.page !== null) navigate ? navigate(row.page) : onOpenUrl(row.page)
    else if (row.github !== null) onOpenUrl(row.github)
  }
  const cursor = useRowCursor({
    count: rows.length,
    onOpen: (index) => open(rows[index]),
    enabled: singleKeys,
  })
  /**
   * Focus landing in row `row` (Tab, a click) moves the cursor there too, so one row stays
   * highlighted. `useRowCursor` has no setter, so this presses the keys it listens to, `j` or `k`,
   * once per row between, on the row itself.
   */
  const follow = (row: number) => (event: FocusEvent) => {
    const view = (event.currentTarget as Element | null)?.ownerDocument.defaultView
    if (row === cursor.index || !view) return
    // From no row (-1) the first `j` lands on row 0, so the count holds there too. With the row
    // keys off the cursor ignores these presses.
    const [key, code] = row > cursor.index ? [`j`, `KeyJ`] : [`k`, `KeyK`]
    for (let i = 0; i < Math.abs(row - cursor.index); i++) {
      event.currentTarget!.dispatchEvent(
        new view.KeyboardEvent(`keydown`, { key, code, bubbles: true, cancelable: true }),
      )
    }
  }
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
            title={t.t(`Now.noProjectsTitle`)}
            description={t.t(`Now.noProjectsBody`)}
            action={
              <Button href={ADD_PROJECT_PATH} navigate={navigate} class={TAP}>
                {t.t(`Now.addProject`)}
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
      {alarms.length > 0 || banners.length > 0
        ? (
          <div class="flex flex-col gap-2" data-e2e="now-alarms">
            {alarms.map((alarm) => (
              <Alarm key={alarmKey(alarm)} alarm={alarm} runHref={runHref} navigate={navigate} />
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
                                time: pauseEndLabel(format, banner.until, overview.now),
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
                    key={banner.kind === `stale` ? `stale` : banner.repo}
                    tone="warning"
                    data-e2e="now-banner"
                  >
                    {banner.kind === `stale`
                      ? t.t(`Now.stale`, { time: unbroken(format.time(banner.checkedAt)) })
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
            <Card class="divide-y divide-subtle overflow-hidden">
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
                    onOpenAsk={props.onOpenAsk}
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
                  class={`self-start ${TAP}`}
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
 * merged issues per $100 over 7 days, and last a quiet link to the daily digests, what the lead
 * reported each night.
 */
function Today(
  { overview, navigate }: { overview: EngineOverview; navigate?: Navigate },
): JSX.Element {
  const t = useAppText()
  const { merged7, cost7Micros } = overview.kpis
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
      <SpentToday
        usedMicros={overview.banner.todayMicros}
        limitsUsd={overview.banner.limitsUsd}
        heldGroups={heldGroups(overview.banner).length}
        dataE2E="now-group-limits"
      />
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
        /* The digests link is the strip's own last column, at its top right, so it reads as the
          strip's link rather than part of the ratio, and adds no row: 36 things that need the
          owner still fit one 1440 × 900 screen (e2e/dashboard.e2e.ts). */
      }
      {/* Pulled up by half its target's extra height, so its words line up with "Spent today". */}
      <p class="text-sm sm:col-start-3 sm:row-start-1 sm:-mt-2">
        <Link
          href={RINGMASTER_PATHS.digests}
          navigate={navigate}
          class={`${LINK} ${TAP} inline-flex items-center`}
          data-e2e="now-digests"
        >
          {t.t(`Now.digests`)}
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
  const format = useFormat()
  const t = useAppText()
  const action = (href: string, label: string) => (
    <Button variant="secondary" href={href} navigate={navigate} class={TAP}>{label}</Button>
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
  const when = `${format.dayMonth(alarm.startedAt)} ${format.time(alarm.startedAt)}`
  const name = runName(alarm, when, t)
  return (
    <Notice
      tone="danger"
      title={t.t(`Now.runFailed`, { name })}
      action={action(runHref(alarm.id), t.t(`Now.openRun`))}
      data-e2e="now-alarm"
    >
      {failedBody(alarm, t)}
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
  const t = useAppText()
  if (anyLeadLimit) {
    return <p class="text-muted" data-e2e="now-nothing-running">{t.t(`Now.nothingRunning`)}</p>
  }
  return (
    <Card>
      <EmptyState
        inset
        description={t.t(`Now.allLimitsZero`)}
        action={
          <Button
            variant="secondary"
            href={RINGMASTER_PATHS.projects}
            navigate={navigate}
            class={TAP}
          >
            {t.t(`Now.openProjects`)}
          </Button>
        }
      />
    </Card>
  )
}
