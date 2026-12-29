/**
 * The decision dock (spy4x/ringmaster#473): everything that waits on the owner, of every kind,
 * across all projects and newest first, in preact-ui's `Dock` on every signed-in page, answered
 * one at a time with the answer form ({@link AnswerBody}). A filter narrows it to
 * one kind, and Previous and Next wrap around.
 *
 * A new item never expands a collapsed dock, never replaces the item being read and never takes
 * focus: the count changes and a polite live region says what arrived. An answer moves focus to
 * the next item; after the last one the line says "All answered." with Undo, and once the offer
 * ends the dock goes and focus returns to where it was before the dock, else the page's `h1`.
 *
 * @module
 */
import { type JSX } from "preact"
import { useEffect, useRef, useState } from "preact/hooks"
import { Dock } from "@spy4x/preact-ui/dock"
import { isolate } from "@spy4x/preact-ui/bdi"
import { hotkeyClickBinding, useHotkeys } from "@spy4x/preact-ui/hotkeys"
import { Link } from "@spy4x/preact-ui/link"
import { Notice } from "@spy4x/preact-ui/notice"
import { RadioChips } from "@spy4x/preact-ui/radio-chips"
import { IconArrowDown, IconArrowUp } from "@spy4x/preact-icons"
import { TOUCH_HEIGHT } from "@spy4x/preact-ui/touch-target"
import { waitingKey, type WaitingRow } from "@domain/engine"
import { issueNumber, WAITING_KIND_ORDER, waitingBadge } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import {
  AnswerBody,
  type AnswerNotes,
  type AnswerStatus,
  AnswerStatusLine,
  MOVE_KEYS,
  MoveButton,
  type NowAnswer,
} from "./now-answer-panel.tsx"
import type { AnswerState } from "./now-screen.tsx"
import type { Navigate } from "./shell/progressive.tsx"

/**
 * The rows the dock holds, newest first (rows that wait since the same time keep their order): the
 * unanswered rows of every kind among `rows`, without those of the run `skipRun`, whose page
 * answers them in place.
 */
export function dockRows(rows: readonly WaitingRow[], skipRun: string | null = null): WaitingRow[] {
  return rows
    .filter((row) => row.answer === null && (skipRun === null || row.runId !== skipRun))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since))
}

/**
 * Whether the dock shows: while a row waits, and, once the last one is answered, while the
 * expanded dock's answer is `saving` and then while its line still offers Undo of that answer.
 */
export function dockVisible(
  rows: readonly WaitingRow[] | null,
  open: boolean,
  status: AnswerStatus | null,
  saving = false,
): boolean {
  if (rows === null) return false
  return rows.length > 0 || (open && (saving || status?.undo === true))
}

/** What {@link DecisionDockProps.focusRequest} asks for: the next row, or the row with `key`. */
export interface FocusRequest {
  key: string | null
}

/** How long the open dock's panel shows its outline after a request. */
const BLINK_MS = 1000

/**
 * The panel's outline says "here" on a dock that is open already, in the accent, which marks
 * "current". It is an outline, not a ring, because the library panel's `shadow-popover` sets
 * `box-shadow` after `ring-2` and would hide a ring. The outline is always drawn, transparent
 * until a request, so where motion is safe its colour fades out over 200 ms when it goes.
 */
const PANEL =
  `outline-2 -outline-offset-2 motion-safe:transition-[outline-color] motion-safe:duration-200`
const IDLE = `${PANEL} outline-transparent`
const BLINK = `${PANEL} outline-accent-600`

export interface DecisionDockProps {
  /**
   * {@link dockRows} of the last read, with every run's rows; `null` before the first one, which
   * is never announced.
   */
  rows: readonly WaitingRow[] | null
  /**
   * The run whose page is open, whose rows the dock leaves out. A row hidden or shown again only
   * because this changed is neither answered elsewhere nor new.
   */
  skipRun?: string | null
  /** Whether the dock is expanded. */
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The present, for each row's age. */
  now: number
  /** Whether the device is online; offline, the rows stay readable and answering is disabled. */
  online: boolean
  /** Each answer being saved and each one that failed, by its row's {@link waitingKey}. */
  answering: ReadonlyMap<string, AnswerState>
  notes?: AnswerNotes
  /** The shared answer line: the last answer's confirmation and Undo, or a note. */
  status: AnswerStatus | null
  /**
   * Whether an answer given in the expanded dock is still being saved: its row may have left
   * already, and the dock stays until the line offers Undo.
   */
  saving?: boolean
  /** The `waitingKey` of each row answered from this app and not undone. */
  answeredHere: ReadonlySet<string>
  onAnswer: (row: WaitingRow, answer: NowAnswer) => void
  onUndo: () => void
  /**
   * Called once per failed answer whose card is not in view: another row is read, the dock is
   * collapsed, or `rows` does not hold the row (another group is selected). Never for a row of
   * `skipRun`, whose page shows the failure.
   */
  onAnswerFailed?: (row: WaitingRow, error: string) => void
  /** Called when the row being read left without an answer from here. */
  onAnsweredElsewhere?: () => void
  /** Whether single-key shortcuts are on; they act only while focus is inside the dock. */
  singleKeys: boolean
  /**
   * Raised by Answer next (`a`) with a `key` of `null`, or by a link to one row with that row's
   * {@link waitingKey}: the dock expands, or blinks while expanded, and the question takes focus.
   * A new object is a new request; a row that no longer waits changes nothing.
   */
  focusRequest?: FocusRequest | null
  runHref: (id: string) => string
  navigate?: Navigate
}

/** The question's heading inside the dock's body: `DecisionCard`'s focusable heading. */
const QUESTION = `[data-e2e=dock-body] h2[tabindex="-1"]`

/** The answer line, which takes focus after the last answer. */
const LINE = `[data-e2e=dock-body] [data-e2e=now-answer-status]`

/** The decision dock. See the module's documentation. */
export function DecisionDock(props: DecisionDockProps): JSX.Element {
  const { rows, open, onOpenChange, status, singleKeys } = props
  const t = useAppText()
  const root = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  // The row being read, and its place, so a row that leaves gives way to the one after it.
  const current = useRef<string | null>(null)
  const place = useRef(0)
  // Every key seen while mounted: only a key never seen is news, so an undone row is not.
  const known = useRef<Set<string> | null>(null)
  const announcement = useRef(``)
  // The Dock scopes printable keys, so manual steps can bind E before focus enters.
  // Other cards need the focus check for Mod+Enter, which is not scoped.
  const [inside, setInside] = useState(false)
  const [, rerender] = useState(0)
  // Whether the dock holds focus, and what had it before, to give it back when the dock goes.
  const holds = useRef(false)
  const before = useRef<HTMLElement | null>(null)
  const focusNext = useRef<`question` | `line` | null>(null)
  const elsewhere = useRef(false)
  const wasVisible = useRef(false)

  // The kind the owner narrowed to (`` is All); not kept, and All again once none of it waits.
  const [kind, setKind] = useState(``)

  const shown = rows === null ? null : dockRows(rows, props.skipRun ?? null)
  const all = shown ?? []
  const kinds = [...new Set(all.map((row) => row.kind))].sort((a, b) => {
    const rank = (k: string) => WAITING_KIND_ORDER.indexOf(k) >>> 0
    return rank(a) - rank(b)
  })
  // A request for one row reads that row, in All when its kind is filtered out; nothing if it is gone.
  const request = useRef(props.focusRequest)
  const asked = props.focusRequest === request.current ? null : props.focusRequest?.key ?? null
  const target = asked === null ? undefined : all.find((row) => waitingKey(row) === asked)
  if (target) current.current = asked
  const keep = kinds.includes(kind) && (!target || target.kind === kind)
  const filter = kinds.length > 1 && keep ? kind : ``
  const list = filter === `` ? all : all.filter((row) => row.kind === filter)
  // Forget a choice the dock fell back from, so a new row of that kind never turns it back on.
  useEffect(() => {
    if (filter !== kind) setKind(filter)
  }, [filter, kind])
  const visible = dockVisible(shown, open, status, props.saving)

  // What arrived since the last render, announced in every state. Every run's rows count, so a
  // skipped run's row that shows again is not news.
  if (rows !== null) {
    if (known.current === null) known.current = new Set(rows.map(waitingKey))
    else {
      const fresh = rows.filter((row) => !known.current!.has(waitingKey(row)))
      for (const row of fresh) known.current.add(waitingKey(row))
      const newest = fresh.at(-1)
      if (newest) {
        const project = isolate(newest.project)
        announcement.current = newest.kind === `decision` || newest.kind === `question`
          ? t.t(
            newest.kind === `question` ? `DecisionDock.newQuestion` : `DecisionDock.newDecision`,
            { project },
          )
          : t.t(`DecisionDock.newItem`, { kind: waitingBadge(newest.kind, t).text, project })
      }
    }
  }

  // The row being read: the same one while it waits, else the one that took its place.
  let index = list.findIndex((row) => waitingKey(row) === current.current)
  if (index === -1) {
    const left = current.current
    // A row the page now skips still waits: the next one takes its place in silence.
    const skipped = rows?.some((row) => waitingKey(row) === left) ?? false
    if (left !== null && !skipped) {
      if (props.answeredHere.has(left)) focusNext.current = list.length > 0 ? `question` : `line`
      else {
        elsewhere.current = true
        // Collapsed, the line is not drawn, so the dock's own live region says it.
        if (!open) announcement.current = t.t(`DecisionDock.answeredElsewhere`)
        if (holds.current) focusNext.current = list.length > 0 ? `question` : null
      }
    }
    index = list.length === 0 ? -1 : Math.min(place.current, list.length - 1)
  }
  const row = index === -1 ? null : list[index]
  current.current = row === null ? null : waitingKey(row)
  if (index !== -1) place.current = index

  useEffect(() => {
    if (!elsewhere.current) return
    elsewhere.current = false
    props.onAnsweredElsewhere?.()
  })

  // A failure whose card shows it, here or on its run's page, is seen; any other is reported.
  const seen = useRef(new WeakSet<AnswerState>())
  useEffect(() => {
    for (const [key, state] of props.answering) {
      if (state.error === null || seen.current.has(state)) continue
      seen.current.add(state)
      if (open && row !== null && waitingKey(row) === key) continue
      if (props.skipRun && state.row.runId === props.skipRun) continue
      props.onAnswerFailed?.(state.row, state.error)
    }
  })

  // A request: expand, or blink while expanded already, then put focus on the question.
  const [blinking, setBlinking] = useState(false)
  const blinkTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(blinkTimer.current), [])
  useEffect(() => {
    if (request.current === props.focusRequest) return
    request.current = props.focusRequest
    if (!props.focusRequest || (asked === null ? row === null : !target)) return
    focusNext.current = `question`
    if (!open) return onOpenChange(true)
    setBlinking(true)
    clearTimeout(blinkTimer.current)
    blinkTimer.current = setTimeout(() => setBlinking(false), BLINK_MS)
  }, [props.focusRequest])

  useEffect(() => {
    const target = focusNext.current
    if (target === null || !open) return
    const element = root.current?.querySelector<HTMLElement>(target === `line` ? LINE : QUESTION)
    if (!element) return
    focusNext.current = null
    element.focus()
  })

  // The dock went while it held focus: give focus back to what had it, else the page's title.
  useEffect(() => {
    const went = wasVisible.current && !visible
    wasVisible.current = visible
    if (!went || !holds.current) return
    holds.current = false
    const page = root.current?.ownerDocument
    if (!page) return
    const active = page.activeElement
    if (active !== null && active !== page.body) return
    const back = before.current?.isConnected ? before.current : page.querySelector(`h1`)
    if (back instanceof HTMLElement) {
      if (!back.hasAttribute(`tabindex`) && back.tagName === `H1`) back.tabIndex = -1
      back.focus()
    }
    before.current = null
  })

  // `j`, `k` and Alt with an arrow, only while focus is inside the dock.
  useHotkeys([
    ...(singleKeys
      ? [
        hotkeyClickBinding(MOVE_KEYS.previous.single, () => previous.current),
        hotkeyClickBinding(MOVE_KEYS.next.single, () => next.current),
      ]
      : []),
    { ...hotkeyClickBinding(MOVE_KEYS.previous.chord, () => previous.current), inFields: true },
    { ...hotkeyClickBinding(MOVE_KEYS.next.chord, () => next.current), inFields: true },
  ], { enabled: inside && open && list.length > 1 })

  const move = (step: 1 | -1) => {
    const to = (index + step + list.length) % list.length
    current.current = waitingKey(list[to])
    place.current = to
    focusNext.current = `question`
    rerender((count) => count + 1)
  }

  // A new filter shows its newest row.
  const filterBy = (value: string) => {
    const first = (value === `` ? all : all.filter((row) => row.kind === value))[0]
    current.current = waitingKey(first)
    place.current = 0
    setKind(value)
  }

  const live = (
    <p role="status" class="sr-only" data-e2e="decision-dock-announce">
      {announcement.current}
    </p>
  )
  if (!visible) return <div ref={root}>{live}</div>

  const mine = row === null ? undefined : props.answering.get(waitingKey(row))
  const pending = mine?.pending ?? false
  const error = mine?.error ?? null
  // Why an Undo failed stays on the line, also after the last row.
  const line: AnswerStatus | null = row === null && status?.undo && !status.failed
    ? { ...status, text: t.t(`DecisionDock.allAnswered`) }
    : status

  return (
    <div
      ref={root}
      onFocusIn={(event) => {
        holds.current = true
        const from = event.relatedTarget
        if (from instanceof HTMLElement && !root.current?.contains(from)) before.current = from
      }}
      onFocusOut={(event) => {
        const to = event.relatedTarget
        if (to instanceof Node && !root.current?.contains(to)) holds.current = false
      }}
    >
      {live}
      <Dock
        open={open}
        onOpenChange={onOpenChange}
        class={blinking ? BLINK : IDLE}
        label={t.t(`DecisionDock.title`)}
        // No badge for 0: "All answered." already says it, and a 0 badge carries no meaning.
        count={all.length > 0 ? all.length : undefined}
        labels={{ toggle: (_label, count) => t.t(`DecisionDock.toggle`, { count }) }}
        onFocusWithinChange={setInside}
        header={row === null ? undefined : (
          <div class="flex flex-wrap items-center gap-1">
            <RunLink row={row} runHref={props.runHref} navigate={props.navigate} />
            <span class="ms-auto" />
            {list.length > 1 && (
              <>
                <span
                  class="px-1 text-sm text-muted tabular-nums"
                  data-e2e="decision-dock-position"
                >
                  {t.t(`DecisionDock.position`, { index: index + 1, total: list.length })}
                </span>
                <MoveButton
                  buttonRef={previous}
                  label={t.t(`DecisionDock.previous`)}
                  keys={MOVE_KEYS.previous}
                  singleKeys={singleKeys}
                  disabled={false}
                  onClick={() => move(-1)}
                  e2e="decision-dock-previous"
                >
                  <IconArrowUp class="size-4" aria-hidden="true" />
                </MoveButton>
                <MoveButton
                  buttonRef={next}
                  label={t.t(`DecisionDock.next`)}
                  keys={MOVE_KEYS.next}
                  singleKeys={singleKeys}
                  disabled={false}
                  onClick={() => move(1)}
                  e2e="decision-dock-next"
                >
                  <IconArrowDown class="size-4" aria-hidden="true" />
                </MoveButton>
              </>
            )}
          </div>
        )}
      >
        <div class="flex flex-col gap-4" data-e2e="decision-dock">
          {kinds.length > 1 && (
            // A chip's radio is a 1 px hidden box, so the browser would bring only that into view.
            <div
              onFocusIn={(event) =>
                (event.target as Element).closest(`label`)?.scrollIntoView({
                  block: `nearest`,
                  inline: `nearest`,
                })}
            >
              <RadioChips
                legend={t.t(`DecisionDock.filterLegend`)}
                hideLegend
                // While the dock is a sheet, the chips scroll sideways (ui-layout.md): `min-w-0` lets
                // the fieldset shrink below its chips, and the padding keeps the focus ring.
                class="min-w-0"
                optionsClass="max-md:flex-nowrap max-md:overflow-x-auto max-md:-m-1 max-md:p-1"
                name="decision-dock-kind"
                value={filter}
                onChange={filterBy}
                options={[``, ...kinds].map((value) => ({
                  value,
                  label: t.t(`DecisionDock.filterOption`, {
                    label: value === ``
                      ? t.t(`DecisionDock.filterAll`)
                      : waitingBadge(value, t).text,
                    count: value === ``
                      ? all.length
                      : all.filter((row) => row.kind === value).length,
                  }),
                  inputAttributes: { "data-e2e": `decision-dock-filter-${value || `all`}` },
                }))}
              />
            </div>
          )}
          <AnswerStatusLine status={line} onUndo={props.onUndo} />
          {!props.online && row !== null
            ? (
              <Notice tone="info" data-e2e="decision-dock-offline">
                {t.t(`DecisionDock.offline`)}
              </Notice>
            )
            : null}
          {row !== null && (
            <AnswerBody
              notes={props.notes}
              row={row}
              now={props.now}
              pending={pending || !props.online}
              error={error}
              singleKeys={singleKeys && (row.kind === `manual` || inside)}
              onAnswer={(input) => props.onAnswer(row, input)}
              briefMeta
            />
          )}
        </div>
      </Dock>
    </div>
  )
}

/**
 * "{project} · #{issue}" (or "{project} · run") as a link to the row's run, titled "Open the
 * run"; the project alone without a run.
 */
function RunLink(
  { row, runHref, navigate }: {
    row: WaitingRow
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const t = useAppText()
  const project = isolate(row.project)
  const text = row.issue
    ? t.t(`DecisionDock.issue`, { project, issue: issueNumber(row.issue).slice(1) })
    : t.t(`DecisionDock.run`, { project })
  if (row.runId === null) {
    return (
      <span class="min-w-0 text-sm font-medium wrap-anywhere">{row.issue ? text : project}</span>
    )
  }
  return (
    <Link
      href={runHref(row.runId)}
      navigate={navigate}
      title={t.t(`DecisionDock.openRun`)}
      class={`pc-link inline-flex min-w-0 items-center text-sm font-medium wrap-anywhere ${TOUCH_HEIGHT}`}
      data-e2e="decision-dock-run"
    >
      {text}
    </Link>
  )
}
