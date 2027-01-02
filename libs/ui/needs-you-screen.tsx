/**
 * The Needs you page (`/needs-you`): everything waiting on the owner in two stable groups
 * ("Do first" and "When you can"), oldest first in each, with one open `DecisionCard` at a time.
 *
 * Designed so the open item never jumps:
 * - Closed, answered, and answered-elsewhere rows share a fixed height (`h-24 sm:h-16`).
 * - New arrivals above the open item adjust scroll in `useLayoutEffect` before paint.
 * - An item answered elsewhere stays in place as "Answered elsewhere." (or keeps the open item's
 *   text and note with a **Next** button).
 * - After answering, the next unanswered item opens at the same screen `y` (with a temporary bottom
 *   spacer when near the bottom of the page) and its `h3` receives focus without scrolling.
 * - Answering collapses the card into a fixed-height row with an inline **Undo** button.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Button } from "@spy4x/preact-ui/button"
import { Card } from "@spy4x/preact-ui/card"
import { DecisionCard, type DecisionCardOption } from "@spy4x/preact-ui/decision-card"
import { EmptyState } from "@spy4x/preact-ui/empty-state"
import { useFormat } from "@spy4x/preact-ui/format"
import { useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Stack } from "@spy4x/preact-ui/layout"
import { Link } from "@spy4x/preact-ui/link"
import { Notice } from "@spy4x/preact-ui/notice"
import { PageHeader } from "@spy4x/preact-ui/page-header"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import {
  doFirstCount,
  type EngineOverview,
  githubHref,
  issueUrl,
  MAX_NOTE_CHARS,
  needsYouOrder,
  noteText,
  waitingKey,
  type WaitingRow,
  whenYouCanCount,
} from "@domain/engine"
import { DashboardGroups } from "./dashboard-groups.tsx"
import { issueNumber, WAITING_KIND_ORDER, waitingBadge } from "./engine-overview-text.ts"
import { ReadFailure, WaitingKind } from "./engine-parts.tsx"
import { type AnswerNotes, MOVE_KEYS, type NowAnswer } from "./now-answer-panel.tsx"
import type { AnswerState } from "./now-screen.tsx"
import { age, answeredWith } from "./now-text.ts"
import { useWaited } from "./notes/notes-screen.tsx"
import { ProjectMark } from "./project-mark.tsx"
import { useAppText } from "./shell/i18n.ts"
import { type Navigate, RINGMASTER_PATHS } from "./shell/progressive.tsx"

/** Maximum rows shown per group before "Show {count} more". */
export const NEEDS_YOU_GROUP_CAP = 50

/** Maximum length for splitting a title into its first sentence. */
export const FIRST_SENTENCE_MAX = 140

/** Milliseconds after answering during which the newly opened card ignores answer clicks/keys. */
export const ANSWER_GUARD_MS = 500

/** Fixed row height shared by closed, answered, elsewhere, and skeleton rows. */
const FIXED_ROW = `h-24 sm:h-16`

/** Pulsing placeholder bar for loading skeletons. */
const BAR = `animate-pulse rounded bg-track motion-reduce:animate-none`

/**
 * Splits `text` into its first sentence (ending in `.`, `?`, or `!` followed by whitespace or end)
 * when that sentence is at most {@link FIRST_SENTENCE_MAX} characters; otherwise keeps the whole
 * text as the heading.
 */
export function splitFirstSentence(text: string): { heading: string; rest: string } {
  const trimmed = text.trim()
  const match = trimmed.match(/^(.+?[.!?])(?:\s+([\s\S]+))?$/)
  if (match && match[1].length <= FIRST_SENTENCE_MAX && match[2]) {
    return { heading: match[1], rest: match[2].trim() }
  }
  return { heading: trimmed, rest: `` }
}

/** An item kept on the page after it was answered or closed elsewhere, until leaving the page. */
interface SettledEntry {
  key: string
  row: WaitingRow
  state: `answered` | `elsewhere`
  answerId?: string
  answerText?: string
  undoError?: string | null
  undoRetry?: boolean
  undoing?: boolean
}

export interface NeedsYouUndoState {
  id: string
  error: string | null
  retry: boolean
  busy: boolean
}

export interface NeedsYouScreenProps {
  /** The last overview read, or `null` while none has arrived. */
  overview: EngineOverview | null
  /** Why the last read failed, or `null`. */
  failure: `refused` | `unreachable` | null
  /** Reads the overview again. */
  onRetry: () => void
  /** Whether the browser has a network. */
  online: boolean
  /** Each answer being saved or failed, keyed by `waitingKey(row)`. */
  answering: ReadonlyMap<string, AnswerState>
  /** Draft notes shared across switching items. */
  notes?: AnswerNotes
  /** Keys of rows answered from this app and not undone. */
  answeredHere: ReadonlySet<string>
  /** Per-answer undo states (busy / error / retryable), keyed by answer id. */
  undoStates?: ReadonlyMap<string, NeedsYouUndoState>
  /** Answers a row. */
  onAnswer: (row: WaitingRow, answer: NowAnswer) => Promise<void> | void
  /** Undoes a specific answered row by its answer id. */
  onUndo: (answerId: string) => Promise<void> | void
  /** Undoes the most recent answer (`Ctrl+Z`). */
  onUndoLatest?: () => Promise<void> | void
  /** Optional `item` query parameter (`waitingKey`) to open initially. */
  initialItemKey?: string | null
  /** Whether single-key shortcuts (`j`, `k`, `1`-`9`, `e`, `n`) are on. */
  singleKeys?: boolean
  /** A run's page href. */
  runHref: (id: string) => string
  /** Follows an in-app link without a page load. */
  navigate?: Navigate
  /** The group name for the title when group-scoped. */
  group?: string
  /** "All my groups" toggle when the operator has multiple groups. */
  allGroups?: { pressed: boolean; onToggle: () => void }
  /** Optional announcement pushed by the parent view (e.g., undone). */
  announcement?: string | null
}

/** What the answer does on GitHub or locally, shown quietly at the bottom of the card. */
function effectLine(row: WaitingRow, note: string, t: Translator<string>): string {
  if (row.kind === `outside`) return t.t(`AnswerPanel.outsideNotice`)
  if (row.kind === `injection`) return t.t(`AnswerPanel.effectLocal`)
  if (row.issue) return t.t(`AnswerPanel.effectComment`, { issue: isolate(row.issue) })
  if (note === ``) return t.t(`AnswerPanel.effectLocal`)
  return t.t(`AnswerPanel.effectFile`, { project: isolate(row.project) })
}

export function NeedsYouScreen(props: NeedsYouScreenProps): JSX.Element {
  const { overview, failure, online, group, allGroups } = props
  const t = useAppText()
  const title = allGroups?.pressed
    ? t.t(`NeedsYou.titleAll`)
    : group !== undefined
    ? t.t(`NeedsYou.titleGroup`, { group: isolate(group) })
    : t.t(`NeedsYou.title`)

  return (
    <Stack gap="lg">
      <PageHeader title={title} titleDataE2E="needs-you-title" />
      <DashboardGroups now allGroups={allGroups} />
      {overview !== null
        ? <NeedsYouBody {...props} overview={overview} />
        : !online
        ? (
          <Card data-e2e="needs-you-offline-empty">
            <EmptyState inset title={t.t(`NeedsYou.offlineEmpty`)} />
          </Card>
        )
        : failure !== null
        ? (
          <ReadFailure
            message={failure === `refused` ? t.t(`NeedsYou.refused`) : t.t(`NeedsYou.errorPage`)}
            onRetry={props.onRetry}
            retryLabel={t.t(`Now.retry`)}
            dataE2E="needs-you-error"
          />
        )
        : <NeedsYouLoading />}
    </Stack>
  )
}

function NeedsYouLoading(): JSX.Element {
  const t = useAppText()
  const shown = useWaited(true)
  return (
    <div role="status" aria-label={t.t(`NeedsYou.loading`)} data-e2e="needs-you-loading">
      {shown
        ? (
          <div class="flex flex-col gap-4" aria-hidden="true">
            <div class={`${BAR} h-6 w-64 max-w-full`} />
            <Card class="divide-y divide-subtle overflow-hidden">
              {Array.from({ length: 4 }, (_, index) => (
                <div
                  key={index}
                  class={`flex items-center gap-3 px-4 py-3 sm:px-6 ${FIXED_ROW}`}
                  data-e2e="needs-you-skeleton-row"
                >
                  <div class={`${BAR} h-5 w-20 shrink-0`} />
                  <div class={`${BAR} h-4 min-w-0 flex-1`} />
                </div>
              ))}
            </Card>
          </div>
        )
        : null}
    </div>
  )
}

function NeedsYouBody(
  props: NeedsYouScreenProps & { overview: EngineOverview },
): JSX.Element {
  const {
    overview,
    online,
    singleKeys = true,
    initialItemKey = null,
    runHref,
    navigate,
    answeredHere,
    undoStates,
  } = props
  const t = useAppText()
  const now = Date.parse(overview.now)

  // Snapshot of every row we have seen since mounting, so rows answered or closed elsewhere stay
  // visible in place until the person leaves the page.
  const snapshots = useRef<Map<string, WaitingRow>>(new Map())
  const knownKeys = useRef<Set<string> | null>(null)
  const [settled, setSettled] = useState<ReadonlyMap<string, SettledEntry>>(() => new Map())
  const [announcement, setAnnouncement] = useState(``)
  const [linkedGone, setLinkedGone] = useState(false)
  const [kindFilter, setKindFilter] = useState(``)
  const [doFirstCap, setDoFirstCap] = useState(NEEDS_YOU_GROUP_CAP)
  const [whenYouCanCap, setWhenYouCanCap] = useState(NEEDS_YOU_GROUP_CAP)
  const [guardAfterAnswer, setGuardAfterAnswer] = useState(false)

  // The currently open item's key; initialized once from initialItemKey or the first unanswered row.
  const [openKey, setOpenKey] = useState<string | null>(() => {
    const liveUnanswered = overview.waiting.rows.filter((r) => r.answer === null)
    if (initialItemKey) {
      if (liveUnanswered.some((r) => waitingKey(r) === initialItemKey)) return initialItemKey
    }
    const ordered = needsYouOrder(liveUnanswered)
    const first = ordered.doFirst[0] ?? ordered.whenYouCan[0]
    return first ? waitingKey(first) : null
  })
  const initialChecked = useRef(false)

  // Scroll anchoring refs
  const openItemRef = useRef<HTMLDivElement | null>(null)
  const prevOpenTop = useRef<number | null>(null)
  const prevOpenKey = useRef<string | null>(openKey)
  const anchorNextOpen = useRef<number | null>(null)
  const focusNextKey = useRef<string | null>(null)
  const [spacerHeight, setSpacerHeight] = useState(0)

  // Track live unanswered rows and detect arrivals, answered-here, and answered-elsewhere.
  const liveRows = overview.waiting.rows
  const liveUnanswered = useMemo(
    () => liveRows.filter((row) => row.answer === null),
    [liveRows],
  )
  const liveUnansweredMap = useMemo(() => {
    const map = new Map<string, WaitingRow>()
    for (const row of liveUnanswered) map.set(waitingKey(row), row)
    return map
  }, [liveUnanswered])

  // Check initial ?item= query param once on mount.
  useEffect(() => {
    if (initialChecked.current) return
    initialChecked.current = true
    if (initialItemKey && !liveUnansweredMap.has(initialItemKey)) {
      setLinkedGone(true)
    }
  }, [initialItemKey, liveUnansweredMap])

  // Update snapshots, detect new arrivals & rows that left (answered here or elsewhere).
  useEffect(() => {
    const freshArrivals: WaitingRow[] = []
    if (knownKeys.current === null) {
      knownKeys.current = new Set(liveUnanswered.map(waitingKey))
    } else {
      for (const row of liveUnanswered) {
        const key = waitingKey(row)
        if (!knownKeys.current.has(key)) {
          knownKeys.current.add(key)
          freshArrivals.push(row)
        }
      }
      const newest = freshArrivals.at(-1)
      if (newest) {
        const project = isolate(newest.project)
        setAnnouncement(
          newest.kind === `decision` || newest.kind === `question`
            ? t.t(
              newest.kind === `question` ? `NeedsYou.newQuestion` : `NeedsYou.newDecision`,
              { project },
            )
            : t.t(`NeedsYou.newItem`, { kind: waitingBadge(newest.kind, t).text, project }),
        )
      }
    }

    // Store snapshots for live unanswered rows.
    for (const row of liveUnanswered) {
      snapshots.current.set(waitingKey(row), row)
    }

    // Any previously seen row that is no longer unanswered becomes settled (answered or elsewhere).
    let changed = false
    const nextSettled = new Map(settled)

    // Remove any settled row that became unanswered again (e.g., after Undo).
    let reopenedKey: string | null = null
    for (const [key, entry] of nextSettled) {
      if (liveUnansweredMap.has(key)) {
        if (entry.state === `answered`) reopenedKey = key
        nextSettled.delete(key)
        changed = true
      }
    }

    for (const [key, prevRow] of snapshots.current) {
      if (liveUnansweredMap.has(key)) continue
      const existing = nextSettled.get(key)
      const answeredRow = liveRows.find((r) => waitingKey(r) === key && r.answer !== null)
      if (answeredRow?.answer && answeredHere.has(key)) {
        const text = answeredWith(answeredRow.kind, answeredRow.answer, t)
        if (
          !existing || existing.state !== `answered` || existing.answerId !== answeredRow.answer.id
        ) {
          nextSettled.set(key, {
            key,
            row: answeredRow,
            state: `answered`,
            answerId: answeredRow.answer.id,
            answerText: text,
          })
          changed = true
        }
      } else if (!existing) {
        // Closed or answered elsewhere while on this page.
        nextSettled.set(key, {
          key,
          row: prevRow,
          state: answeredHere.has(key) ? `answered` : `elsewhere`,
        })
        changed = true
      }
    }

    if (changed) {
      setSettled(nextSettled)
      if (reopenedKey !== null) {
        setGuardAfterAnswer(false)
        setOpenKey(reopenedKey)
        focusNextKey.current = reopenedKey
      } else if (openKey !== null && nextSettled.get(openKey)?.state === `answered`) {
        const nextUnanswered = liveUnanswered.find((r) => waitingKey(r) !== openKey)
        setOpenKey(nextUnanswered ? waitingKey(nextUnanswered) : null)
      }
    }
  }, [liveRows, liveUnanswered, liveUnansweredMap, answeredHere])

  // Forward parent announcements (e.g. "Undone. It needs you again.")
  useEffect(() => {
    if (props.announcement) setAnnouncement(props.announcement)
  }, [props.announcement])

  // Combine live unanswered rows and settled rows kept on the page, sorted in Needs you order.
  const allDisplayRows = useMemo(() => {
    const byKey = new Map<string, WaitingRow>()
    for (const row of liveUnanswered) byKey.set(waitingKey(row), row)
    for (const [key, entry] of settled) {
      if (!byKey.has(key)) byKey.set(key, entry.row)
    }
    return [...byKey.values()]
  }, [liveUnanswered, settled])

  // Kind filter counts come from live unanswered rows (plus settled items stay visible in "All").
  const kinds = useMemo(() => {
    const set = new Set(liveUnanswered.map((row) => row.kind))
    return [...set].sort((a, b) => {
      const rank = (k: string) => WAITING_KIND_ORDER.indexOf(k) >>> 0
      return rank(a) - rank(b)
    })
  }, [liveUnanswered])

  const filteredRows = kindFilter === ``
    ? allDisplayRows
    : allDisplayRows.filter((row) => row.kind === kindFilter)

  const orderedAll = useMemo(() => needsYouOrder(filteredRows), [filteredRows])
  const liveOrdered = useMemo(() => needsYouOrder(liveUnanswered), [liveUnanswered])
  const visibleUnanswered = useMemo(
    () => [
      ...orderedAll.doFirst.filter((r) => liveUnansweredMap.has(waitingKey(r))),
      ...orderedAll.whenYouCan.filter((r) => liveUnansweredMap.has(waitingKey(r))),
    ],
    [orderedAll, liveUnansweredMap],
  )

  const doFirstTotal = doFirstCount(liveUnanswered)
  const whenYouCanTotal = whenYouCanCount(liveUnanswered)

  // Save the open item's top edge before paint so new arrivals above it adjust scroll seamlessly.
  useLayoutEffect(() => {
    const el = openItemRef.current
    if (!el) {
      prevOpenTop.current = null
      prevOpenKey.current = openKey
      anchorNextOpen.current = null
      return
    }
    const newTop = el.getBoundingClientRect().top
    const targetTop = anchorNextOpen.current !== null
      ? anchorNextOpen.current
      : prevOpenKey.current === openKey && prevOpenTop.current !== null
      ? prevOpenTop.current
      : null
    if (targetTop !== null) {
      const delta = newTop - targetTop
      if (Math.abs(delta) > 0.5) {
        if (delta > 0) {
          const doc = el.ownerDocument?.documentElement
          const maxScroll = doc
            ? Math.max(
              0,
              doc.scrollHeight - (globalThis.innerHeight ?? 0) - (globalThis.scrollY ?? 0),
            )
            : 0
          if (maxScroll < delta) {
            setSpacerHeight((h) => h + Math.ceil(delta - maxScroll))
            return
          }
        }
        globalThis.scrollBy?.(0, delta)
        if (Math.abs(el.getBoundingClientRect().top - targetTop) <= 1) {
          anchorNextOpen.current = null
        }
      } else {
        anchorNextOpen.current = null
      }
    }
    prevOpenTop.current = el.getBoundingClientRect().top
    prevOpenKey.current = openKey
  })

  // Record the open item's position continuously on scroll and resize.
  useEffect(() => {
    const record = () => {
      const el = openItemRef.current
      if (el) prevOpenTop.current = el.getBoundingClientRect().top
    }
    globalThis.addEventListener?.(`scroll`, record, { passive: true })
    globalThis.addEventListener?.(`resize`, record, { passive: true })
    return () => {
      globalThis.removeEventListener?.(`scroll`, record)
      globalThis.removeEventListener?.(`resize`, record)
    }
  }, [])

  // Clear bottom spacer when the person scrolls upward.
  useEffect(() => {
    if (spacerHeight <= 0) return
    let lastY = globalThis.scrollY ?? 0
    const onScroll = () => {
      const y = globalThis.scrollY ?? 0
      if (y < lastY - 4) setSpacerHeight(0)
      lastY = y
    }
    globalThis.addEventListener?.(`scroll`, onScroll, { passive: true })
    return () => globalThis.removeEventListener?.(`scroll`, onScroll)
  }, [spacerHeight])

  // Move focus to the newly opened item's h3 after an answer, without scrolling.
  useEffect(() => {
    const target = focusNextKey.current
    if (target === null) return
    const doc = openItemRef.current?.ownerDocument
    if (target === `__h1__`) {
      focusNextKey.current = null
      const h1 = doc?.querySelector(`h1`) as HTMLElement | null
      if (h1 && typeof h1.focus === `function`) {
        if (!h1.hasAttribute(`tabindex`)) h1.tabIndex = -1
        h1.focus({ preventScroll: true })
      }
      return
    }
    if (openKey !== target) return
    const heading = openItemRef.current?.querySelector(`h3[tabindex="-1"]`) as HTMLElement | null
    if (heading && typeof heading.focus === `function`) {
      focusNextKey.current = null
      heading.focus({ preventScroll: true })
    }
  })

  // Advance to the next unanswered row (nothing below -> first one left; nothing left -> h1).
  const advanceAfter = (leftKey: string) => {
    const prevTop = openItemRef.current?.getBoundingClientRect().top ?? null
    const list = visibleUnanswered
    const idx = list.findIndex((r) => waitingKey(r) === leftKey)
    const remaining = list.filter((r) => waitingKey(r) !== leftKey)
    let next: WaitingRow | undefined
    if (idx !== -1 && idx + 1 < list.length) next = list[idx + 1]
    else next = remaining[0]

    if (next) {
      const nextKey = waitingKey(next)
      setGuardAfterAnswer(true)
      setOpenKey(nextKey)
      focusNextKey.current = nextKey
      // Keep the new open item at the same screen y; useLayoutEffect adds a bottom spacer if needed.
      if (prevTop !== null) {
        prevOpenTop.current = prevTop
        anchorNextOpen.current = prevTop
      }
    } else {
      setOpenKey(null)
      focusNextKey.current = `__h1__`
    }
  }

  // Navigate between unanswered items with j/k and Alt+Arrows (stops at ends).
  const move = (step: 1 | -1) => {
    if (visibleUnanswered.length === 0) return
    const idx = visibleUnanswered.findIndex((r) => waitingKey(r) === openKey)
    if (idx === -1) {
      const target = step === 1 ? visibleUnanswered[0] : visibleUnanswered.at(-1)!
      const key = waitingKey(target)
      setGuardAfterAnswer(false)
      setOpenKey(key)
      focusNextKey.current = key
      return
    }
    const nextIdx = idx + step
    if (nextIdx < 0 || nextIdx >= visibleUnanswered.length) return
    const key = waitingKey(visibleUnanswered[nextIdx])
    setGuardAfterAnswer(false)
    setOpenKey(key)
    focusNextKey.current = key
  }

  useHotkeys([
    ...(singleKeys
      ? [
        { keys: MOVE_KEYS.next.single, handler: () => move(1) },
        { keys: MOVE_KEYS.previous.single, handler: () => move(-1) },
      ]
      : []),
    { keys: MOVE_KEYS.next.chord, handler: () => move(1), inFields: true },
    { keys: MOVE_KEYS.previous.chord, handler: () => move(-1), inFields: true },
    ...(props.onUndoLatest
      ? [{ keys: `mod+z`, handler: () => void props.onUndoLatest?.(), inFields: false }]
      : []),
  ], { enabled: true })

  const handleAnswer = (row: WaitingRow, input: NowAnswer) => {
    const key = waitingKey(row)
    setAnnouncement(t.t(`NeedsYou.saving`))
    const promise = props.onAnswer(row, input)
    advanceAfter(key)
    return promise
  }

  // First line: always one fixed single-line slot.
  const firstLineText = linkedGone
    ? t.t(`NeedsYou.linkedGone`)
    : !online && liveUnanswered.length > 0
    ? t.t(`NeedsYou.offlineWithItems`)
    : t.t(`NeedsYou.summary`, { doFirst: doFirstTotal, whenYouCan: whenYouCanTotal })

  const hasAny = allDisplayRows.length > 0

  if (!hasAny && !props.failure) {
    return (
      <Stack gap="lg">
        <p class="min-h-6 truncate text-sm text-muted" data-e2e="needs-you-first-line">
          {linkedGone ? t.t(`NeedsYou.linkedGone`) : firstLineText}
        </p>
        <p role="status" class="sr-only" data-e2e="needs-you-announce">{announcement}</p>
        <Card data-e2e="needs-you-empty">
          <EmptyState
            inset
            title={t.t(`NeedsYou.emptyTitle`)}
            description={t.t(`NeedsYou.emptyBody`)}
            action={
              <Button href={RINGMASTER_PATHS.now} navigate={navigate} class={TOUCH_HEIGHT}>
                {t.t(`NotFound.toNow`)}
              </Button>
            }
          />
        </Card>
      </Stack>
    )
  }

  const doFirstShown = orderedAll.doFirst.slice(0, doFirstCap)
  const doFirstMore = orderedAll.doFirst.length - doFirstShown.length
  const whenYouCanShown = orderedAll.whenYouCan.slice(0, whenYouCanCap)
  const whenYouCanMore = orderedAll.whenYouCan.length - whenYouCanShown.length

  const renderGroup = (
    id: `do-first` | `when-you-can`,
    heading: string,
    rows: readonly WaitingRow[],
    moreCount: number,
    onMore: () => void,
  ) => {
    if (rows.length === 0) return null
    return (
      <section class="flex flex-col gap-3" data-e2e={`needs-you-group-${id}`}>
        <h2 class="text-base font-semibold" data-e2e={`needs-you-heading-${id}`}>{heading}</h2>
        <Card class="divide-y divide-subtle overflow-hidden">
          {rows.map((row) => {
            const key = waitingKey(row)
            const entry = settled.get(key)
            const isOpen = openKey === key
            const mine = props.answering.get(key)
            const isPending = mine?.pending ?? false
            const error = mine?.error ?? null
            const undoState = entry?.answerId ? undoStates?.get(entry.answerId) : undefined

            if (isOpen) {
              if (entry?.state === `elsewhere`) {
                const savedNote = props.notes?.get(key) ?? ``
                return (
                  <div
                    key={key}
                    ref={openItemRef}
                    class="flex flex-col gap-3 px-4 py-4 sm:px-6"
                    data-e2e="needs-you-open-elsewhere"
                  >
                    <h3 tabIndex={-1} class="text-base font-semibold focus:outline-hidden">
                      {row.title}
                    </h3>
                    {(row.kind === `decision` ? row.context : row.reason) && (
                      <p class="whitespace-pre-wrap text-sm text-muted">
                        {row.kind === `decision` ? row.context : row.reason}
                      </p>
                    )}
                    {savedNote && (
                      <p class="text-sm text-muted" data-e2e="needs-you-kept-note">
                        {savedNote}
                      </p>
                    )}
                    <div class="flex flex-wrap items-center gap-3">
                      <span class="text-sm text-muted">{t.t(`NeedsYou.answeredElsewhere`)}</span>
                      <Button
                        variant="secondary"
                        class={TOUCH_HEIGHT}
                        onClick={() => advanceAfter(key)}
                        data-e2e="needs-you-next"
                      >
                        {t.t(`NeedsYou.next`)}
                      </Button>
                    </div>
                  </div>
                )
              }

              return (
                <div
                  key={key}
                  ref={openItemRef}
                  class="px-4 py-4 sm:px-6"
                  data-e2e="needs-you-open-card"
                >
                  {error !== null && (
                    <div class="mb-3">
                      <Notice tone="danger" data-e2e="needs-you-answer-error">{error}</Notice>
                    </div>
                  )}
                  <NeedsYouCard
                    key={key}
                    row={row}
                    now={now}
                    notes={props.notes}
                    pending={isPending || !online}
                    singleKeys={singleKeys}
                    guardMs={guardAfterAnswer ? ANSWER_GUARD_MS : 0}
                    runHref={runHref}
                    navigate={navigate}
                    onAnswer={(input) => handleAnswer(row, input)}
                  />
                </div>
              )
            }

            if (entry?.state === `answered`) {
              const label = row.answer?.kind === `done` || entry.row.answer?.kind === `done`
                ? t.t(`NeedsYou.markedDoneRow`, { title: entry.row.title })
                : t.t(`NeedsYou.answeredRow`, { answer: entry.answerText ?? `` })
              const undoId = entry.answerId
              const showUndo = undoId !== undefined &&
                (undoState === undefined || undoState.retry || undoState.busy)
              return (
                <div
                  key={key}
                  class={`flex items-center justify-between gap-3 px-4 py-3 sm:px-6 ${FIXED_ROW}`}
                  data-e2e="needs-you-answered-row"
                >
                  <div class="min-w-0 flex-1">
                    <p class="truncate text-sm font-medium text-foreground">{label}</p>
                    {undoState?.error && (
                      <p class="truncate text-xs text-danger" data-e2e="needs-you-undo-error">
                        {undoState.error}
                      </p>
                    )}
                  </div>
                  {showUndo && undoId && (
                    <Button
                      variant="ghost"
                      class={`shrink-0 ${TOUCH_HEIGHT}`}
                      disabled={undoState?.busy}
                      onClick={() => void props.onUndo(undoId)}
                      data-e2e="needs-you-row-undo"
                    >
                      {t.t(`UndoToast.undo`)}
                    </Button>
                  )}
                </div>
              )
            }

            if (entry?.state === `elsewhere`) {
              return (
                <div
                  key={key}
                  class={`flex items-center justify-between gap-3 px-4 py-3 sm:px-6 ${FIXED_ROW}`}
                  data-e2e="needs-you-elsewhere-row"
                >
                  <span class="min-w-0 flex-1 truncate text-sm text-muted">
                    {t.t(`NeedsYou.answeredElsewhere`)}
                  </span>
                </div>
              )
            }

            return (
              <button
                key={key}
                type="button"
                aria-expanded="false"
                class={`flex w-full cursor-pointer flex-col justify-center gap-1 px-4 py-3 text-start hover:bg-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus sm:flex-row sm:items-center sm:gap-3 sm:px-6 ${FIXED_ROW}`}
                onClick={() => {
                  setGuardAfterAnswer(false)
                  setOpenKey(key)
                }}
                data-e2e="needs-you-closed-row"
              >
                <span class="flex min-w-0 items-center gap-2 sm:max-w-[45%] sm:shrink-0">
                  <span class="shrink-0">
                    <WaitingKind kind={row.kind} />
                  </span>
                  <span class="flex min-w-0 items-center font-medium">
                    <ProjectMark name={row.project} />
                    <span class="min-w-0 truncate" dir="auto">{row.project}</span>
                    {row.issue
                      ? <span class="shrink-0 whitespace-pre">{` ${issueNumber(row.issue)}`}</span>
                      : null}
                  </span>
                </span>
                <span class="line-clamp-2 min-w-0 flex-1 wrap-anywhere sm:line-clamp-1" dir="auto">
                  {row.title}
                </span>
                <span class="shrink-0 text-sm text-muted">
                  {t.t(`AnswerPanel.ago`, { time: age(now - Date.parse(row.since)) })}
                </span>
              </button>
            )
          })}
        </Card>
        {moreCount > 0 && (
          <Button
            variant="ghost"
            class={`self-start ${TOUCH_HEIGHT}`}
            onClick={onMore}
            data-e2e={`needs-you-show-more-${id}`}
          >
            {t.t(`Now.showMore`, { count: moreCount })}
          </Button>
        )}
      </section>
    )
  }

  const filterEmpty = kindFilter !== `` && orderedAll.doFirst.length === 0 &&
    orderedAll.whenYouCan.length === 0

  return (
    <Stack gap="lg">
      <p class="min-h-6 truncate text-sm text-muted" data-e2e="needs-you-first-line">
        {firstLineText}
      </p>
      <p role="status" class="sr-only" data-e2e="needs-you-announce">{announcement}</p>
      {kinds.length > 0 && (
        <div
          class="overflow-x-auto"
          data-e2e="needs-you-filter"
          onFocusIn={(event) =>
            (event.target as Element).closest(`label`)?.scrollIntoView({
              block: `nearest`,
              inline: `nearest`,
            })}
        >
          <RadioChips
            legend={t.t(`NeedsYou.filterLegend`)}
            hideLegend
            class="min-w-0"
            optionsClass="flex-nowrap overflow-x-auto -m-1 p-1"
            name="needs-you-kind"
            value={kindFilter}
            onChange={(value) => setKindFilter(value)}
            options={[``, ...kinds].map((value) => ({
              value,
              label: t.t(`NeedsYou.filterOption`, {
                label: value === `` ? t.t(`NeedsYou.filterAll`) : waitingBadge(value, t).text,
                count: value === ``
                  ? liveUnanswered.length
                  : liveUnanswered.filter((row) => row.kind === value).length,
              }),
              inputAttributes: { "data-e2e": `needs-you-filter-${value || `all`}` },
            }))}
          />
        </div>
      )}
      {filterEmpty
        ? (
          <Card data-e2e="needs-you-filter-empty">
            <EmptyState
              inset
              title={t.t(`NeedsYou.filterEmpty`)}
              action={
                <Button
                  variant="secondary"
                  class={TOUCH_HEIGHT}
                  onClick={() => setKindFilter(``)}
                  data-e2e="needs-you-show-all-kinds"
                >
                  {t.t(`NeedsYou.showAllKinds`)}
                </Button>
              }
            />
          </Card>
        )
        : (
          <>
            {renderGroup(
              `do-first`,
              t.t(`NeedsYou.doFirstHeading`, { count: doFirstTotal }),
              doFirstShown,
              doFirstMore,
              () => setDoFirstCap((cap) => cap + NEEDS_YOU_GROUP_CAP),
            )}
            {renderGroup(
              `when-you-can`,
              t.t(`NeedsYou.whenYouCanHeading`, { count: whenYouCanTotal }),
              whenYouCanShown,
              whenYouCanMore,
              () => setWhenYouCanCap((cap) => cap + NEEDS_YOU_GROUP_CAP),
            )}
            {!liveOrdered.doFirst.length && !liveOrdered.whenYouCan.length && !hasAny && (
              <Card data-e2e="needs-you-empty">
                <EmptyState inset title={t.t(`NeedsYou.emptyTitle`)} />
              </Card>
            )}
          </>
        )}
      {spacerHeight > 0 && (
        <div
          aria-hidden="true"
          style={{ height: `${spacerHeight}px` }}
          data-e2e="needs-you-spacer"
        />
      )}
    </Stack>
  )
}

/** One open item rendered with `DecisionCard@20.14.0`. */
function NeedsYouCard(
  { row, now, notes, pending, singleKeys, guardMs, runHref, navigate, onAnswer }: {
    row: WaitingRow
    now: number
    notes?: AnswerNotes
    pending: boolean
    singleKeys: boolean
    guardMs: number
    runHref: (id: string) => string
    navigate?: Navigate
    onAnswer: (answer: NowAnswer) => void
  },
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const send = (note: string) => onAnswer(note === `` ? {} : { note })
  const key = waitingKey(row)
  const [note, setNote] = useState(() => noteText(notes?.get(key) ?? ``))
  const tooLong = note.length > MAX_NOTE_CHARS
  const max = format.number(MAX_NOTE_CHARS)

  const { heading, rest } = splitFirstSentence(row.title)
  const baseContext = row.kind === `decision` ? row.context : row.reason
  const context = rest ? (baseContext ? `${rest}\n\n${baseContext}` : rest) : baseContext

  const decision = (row.kind === `decision` || row.kind === `question`) && row.options.length > 0
  const options: DecisionCardOption[] = decision
    ? row.options.map((option, index) => ({
      id: String(index),
      label: option.label,
      description: option.detail === `` ? undefined : option.detail,
      recommended: index === 0,
    }))
    : []
  const open = !decision && (row.kind === `question` || row.kind === `decision`)
  const answers = decision
    ? {
      options,
      onChoose: (option: DecisionCardOption, text: string) =>
        onAnswer({ option: Number(option.id), ...(text === `` ? {} : { note: text }) }),
      onSend: send,
    }
    : open
    ? { onSend: send }
    : { onDone: send }

  const tickOff = !decision && !open
  const issue = row.issue ? issueNumber(row.issue) : null
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const metaParts: (string | JSX.Element)[] = [row.project]
  if (row.runId !== null) {
    metaParts.push(
      <Link href={runHref(row.runId)} navigate={navigate} class="pc-link">
        {issue ? t.t(`AnswerPanel.runOn`, { issue }) : t.t(`AnswerPanel.itsRun`)}
      </Link>,
    )
  } else if (issue !== null) {
    metaParts.push(issue)
  }
  metaParts.push(t.t(`AnswerPanel.ago`, { time: age(now - Date.parse(row.since)) }))
  if (github !== null) {
    metaParts.push(
      <a href={github} target="_blank" rel="noopener noreferrer" class="pc-link">
        {t.t(`AnswerPanel.openOnGitHub`)}
      </a>,
    )
  }

  return (
    <DecisionCard
      defaultNote={notes?.get(key)}
      onNote={(text) => {
        setNote(noteText(text))
        notes?.set(key, text)
      }}
      labels={{
        note: t.t(`AnswerPanel.noteLabel`, { max }),
        noteOrAnswer: t.t(`AnswerPanel.noteOrAnswerLabel`, { max }),
        answer: t.t(`AnswerPanel.answerLabel`, { max }),
      }}
      title={heading}
      kind={waitingBadge(row.kind, t).text}
      meta={
        <span class="wrap-anywhere" data-e2e="needs-you-answer-meta">
          {metaParts.map((part, index) => (
            <Fragment key={index}>
              {index > 0 ? ` · ` : null}
              {part}
            </Fragment>
          ))}
        </span>
      }
      context={context}
      notice={tooLong
        ? (
          <>
            <span role="alert" class="font-medium text-danger">
              {t.t(`AnswerPanel.noteTooLong`, { max })}
            </span>{" "}
            <span class="whitespace-nowrap tabular-nums">
              {t.t(`TextComposer.count`, { count: format.number(note.length), max })}
            </span>
          </>
        )
        : (
          <>
            {note !== `` && !open && (
              <>
                <span class="font-medium text-foreground">{t.t(`AnswerPanel.noteIncluded`)}</span>
                {" "}
              </>
            )}
            {effectLine(row, note, t)}
          </>
        )}
      pending={pending || tooLong}
      headingLevel={3}
      actionsPlacement={tickOff ? `top` : `bottom`}
      guardMs={guardMs}
      hotkeys={singleKeys}
      {...answers}
    />
  )
}
