/**
 * The answer panel of Now (spy4x/ringmaster#250): one "Needs you" row at a time in a `Modal`, which
 * fills the screen on a phone. A decision is answered with one of its options or the owner's own
 * words, a question with an answer, and every other row with Mark done.
 *
 * @module
 */
import { Fragment, type JSX } from "preact"
import { useRef } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DecisionCard, type DecisionCardOption } from "@spy4x/preact-ui/decision-card"
import { Link } from "@spy4x/preact-ui/link"
import { Modal } from "@spy4x/preact-ui/modal"
import { Notice } from "@spy4x/preact-ui/notice"
import { IconArrowDown, IconArrowLeft, IconArrowUp } from "@spy4x/preact-icons"
import { githubHref, issueUrl, waitingKey, type WaitingRow } from "@domain/engine"
import { issueNumber, waitingBadge } from "./engine-overview-text.ts"
import { age, NOW_TEXT as T } from "./now-text.ts"
import type { Navigate } from "./progressive.tsx"

/** What answering a row sends: a decision's option index (from 0), a note, or both. */
export interface NowAnswer {
  option?: number
  note?: string
}

/** The panel's line about the last answer: its confirmation with Undo, or an Undo's outcome. */
export interface AnswerStatus {
  /** "Answer saved.", "Marked done." or "Undone. It needs you again.". */
  text: string
  /** The undo key's hint, such as "Ctrl+Z undoes it.", shown only with a fine pointer. */
  hint?: string
  /** Whether the line offers Undo. */
  undo: boolean
}

export interface AnswerPanelProps {
  row: WaitingRow
  /** The row's place among the unanswered rows, from 1. */
  position: number
  /** How many rows wait unanswered. */
  total: number
  /** The overview's time, for the row's age. */
  now: number
  /** Whether the answer to this row is being saved. */
  pending: boolean
  /** Why the last answer to this row failed, or `null`. */
  error: string | null
  /** What the panel says about the last answer, or `null`. */
  status?: AnswerStatus | null
  /** Takes the last answer back. */
  onUndo?: () => void
  /** Whether single-key shortcuts (`1`–`9`, `e`, `n`, `j`, `k`) are on. */
  singleKeys: boolean
  runHref: (id: string) => string
  navigate?: Navigate
  onAnswer: (answer: NowAnswer) => void
  /** Moves to the next (`1`) or previous (`-1`) unanswered row. */
  onMove: (step: 1 | -1) => void
  onClose: () => void
}

/** A `Modal` that is the whole page below `sm`, and a wider panel from `sm` up. */
const PANEL =
  `max-sm:m-0 max-sm:min-h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0 sm:max-w-xl`

/** The answer panel: Back, previous and next, then the row's `DecisionCard`. */
export function AnswerPanel(props: AnswerPanelProps): JSX.Element {
  const { row, position, total, singleKeys, onMove, onClose } = props
  return (
    <Modal open onClose={onClose} ariaLabel={row.title} dataE2E="now-answer-panel" class={PANEL}>
      <div class="flex flex-col gap-4">
        <div class="-mx-3 -mt-2 flex items-center gap-1">
          <Button variant="ghost" class="min-h-11 sm:min-h-9" onClick={onClose}>
            <IconArrowLeft class="size-4" aria-hidden="true" />
            {T.back}
          </Button>
          <span class="ms-auto" />
          <Button
            variant="icon"
            aria-label={T.previousAsk}
            title={T.previousAsk}
            class="size-11 sm:size-9"
            disabled={position <= 1}
            hotkey={singleKeys ? `k` : undefined}
            onClick={() =>
              onMove(-1)}
            data-e2e="now-panel-previous"
          >
            <IconArrowUp class="size-4" aria-hidden="true" />
          </Button>
          <Button
            variant="icon"
            aria-label={T.nextAsk}
            title={T.nextAsk}
            class="size-11 sm:size-9"
            disabled={position >= total}
            hotkey={singleKeys ? `j` : undefined}
            onClick={() =>
              onMove(1)}
            data-e2e="now-panel-next"
          >
            <IconArrowDown class="size-4" aria-hidden="true" />
          </Button>
        </div>
        {props.error !== null
          ? <Notice tone="danger" data-e2e="now-answer-error">{props.error}</Notice>
          : null}
        <AnswerStatusLine status={props.status ?? null} onUndo={props.onUndo} />
        <AnswerCard key={waitingKey(row)} {...props} />
      </div>
    </Modal>
  )
}

/**
 * The last answer's confirmation and its Undo, in a polite live region (`role="status"`) that
 * stays mounted so each new line is read. After Undo, focus goes to the line, which then says the
 * row needs the owner again, since the button it was on is gone.
 */
function AnswerStatusLine(
  { status, onUndo }: { status: AnswerStatus | null; onUndo?: () => void },
): JSX.Element {
  const line = useRef<HTMLParagraphElement>(null)
  return (
    // Out of the layout while empty, yet still in the page, so the live region is never remounted.
    <div class={status === null ? `sr-only` : `flex min-h-11 items-center gap-2 sm:min-h-9`}>
      <p
        ref={line}
        role="status"
        tabIndex={-1}
        class="min-w-0 flex-1 text-sm text-muted focus:outline-hidden"
        data-e2e="now-answer-status"
      >
        {status?.text}
        {status?.hint ? <span class="hidden pointer-fine:inline">{` ${status.hint}`}</span> : null}
      </p>
      {status?.undo && onUndo
        ? (
          <Button
            variant="ghost"
            class="min-h-11 sm:min-h-9"
            onClick={() => {
              line.current?.focus()
              onUndo()
            }}
            data-e2e="now-answer-status-undo"
          >
            {T.undo}
          </Button>
        )
        : null}
    </div>
  )
}

/** The row as a `DecisionCard`, its actions picked by its kind. */
function AnswerCard(
  { row, position, total, now, pending, singleKeys, runHref, navigate, onAnswer }: AnswerPanelProps,
): JSX.Element {
  const send = (note: string) => onAnswer(note === `` ? {} : { note })
  const decision = row.kind === `decision` && row.options.length > 0
  const options: DecisionCardOption[] = decision
    ? row.options.map((option, index) => ({
      id: String(index),
      label: option.label,
      description: option.detail === `` ? undefined : option.detail,
      // The engine lists the recommended option first.
      recommended: index === 0,
    }))
    : []
  const answers = decision
    ? {
      options,
      onChoose: (option: DecisionCardOption, note: string) =>
        onAnswer({ option: Number(option.id), ...(note === `` ? {} : { note }) }),
      onSend: send,
    }
    : row.kind === `question` || row.kind === `decision`
    ? { onSend: send }
    : { onDone: send }
  return (
    <DecisionCard
      title={row.title}
      kind={waitingBadge(row.kind).text}
      position={T.position(position, total)}
      meta={<AnswerMeta row={row} now={now} runHref={runHref} navigate={navigate} />}
      context={row.kind === `decision` ? row.context : row.reason}
      notice={row.kind === `outside` ? T.outsideNotice : undefined}
      pending={pending}
      headingLevel={2}
      autoFocus
      hotkeys={singleKeys}
      {...answers}
    />
  )
}

/** "ringmaster · run on #191 · 2 h ago · Open on GitHub", with the run and GitHub as links. */
function AnswerMeta(
  { row, now, runHref, navigate }: {
    row: WaitingRow
    now: number
    runHref: (id: string) => string
    navigate?: Navigate
  },
): JSX.Element {
  const issue = row.issue ? issueNumber(row.issue) : null
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const parts: (string | JSX.Element)[] = [row.project]
  if (row.runId !== null) {
    parts.push(
      <Link href={runHref(row.runId)} navigate={navigate} class="pc-link">
        {T.runOn(issue)}
      </Link>,
    )
  } else if (issue !== null) parts.push(issue)
  parts.push(T.ago(age(now - Date.parse(row.since))))
  if (github !== null) {
    parts.push(
      <a href={github} target="_blank" rel="noopener noreferrer" class="pc-link">
        {T.openOnGitHub}
      </a>,
    )
  }
  return (
    <span class="wrap-anywhere" data-e2e="now-answer-meta">
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? ` · ` : null}
          {part}
        </Fragment>
      ))}
    </span>
  )
}
