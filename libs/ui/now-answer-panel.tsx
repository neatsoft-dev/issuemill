/**
 * The answer form of a "Needs you" row ({@link AnswerBody}), in the decision dock and in place on a
 * run's page: a decision is answered with one of its options or the owner's own words, a question
 * with an answer, and every other row with Mark done.
 *
 * @module
 */
import { type ComponentChildren, Fragment, type JSX, type RefObject } from "preact"
import { useRef, useState } from "preact/hooks"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { isolate } from "@spy4x/preact-ui/bdi"
import { Button } from "@spy4x/preact-ui/button"
import { DecisionCard, type DecisionCardOption } from "@spy4x/preact-ui/decision-card"
import { useFormat } from "@spy4x/preact-ui/format"
import { ariaKeyShortcutList, useApplePlatform } from "@spy4x/preact-ui/hotkeys"
import { keyFaces } from "@spy4x/preact-ui/kbd"
import { Link } from "@spy4x/preact-ui/link"
import { Notice } from "@spy4x/preact-ui/notice"
import { Tooltip } from "@spy4x/preact-ui/tooltip"
import { TOUCH_HEIGHT, TOUCH_TARGET } from "@spy4x/preact-ui/touch-target"
import {
  githubHref,
  issueUrl,
  MAX_NOTE_CHARS,
  noteText,
  waitingKey,
  type WaitingRow,
} from "@domain/engine"
import { issueNumber, waitingBadge } from "./engine-overview-text.ts"
import { useAppText } from "./shell/i18n.ts"
import { age } from "./now-text.ts"
import type { Navigate } from "./shell/progressive.tsx"

/** What answering a row sends: a decision's option index (from 0), a note, or both. */
export interface NowAnswer {
  option?: number
  note?: string
}

/** The unfinished notes shared by the dock and run pages, by waitingKey. */
export interface AnswerNotes {
  get(key: string): string | undefined
  set(key: string, text: string): void
}

/** The dock's line about the last answer: its confirmation with Undo, or an Undo's outcome. */
export interface AnswerStatus {
  /** "Answer saved.", "Marked done.", "Undone. It needs you again." or why an Undo failed. */
  text: string
  /** The undo key's hint, such as "Ctrl+Z undoes it.", shown only with a fine pointer. */
  hint?: string
  /** Whether the line offers Undo. */
  undo: boolean
  /** Whether `text` says why the last Undo failed, which the dock keeps after its last row. */
  failed?: boolean
  /** Whether an Undo is in flight, so its button cannot be pressed. */
  busy?: boolean
}

/** One row's answer form ({@link AnswerBody}): the dock's body, and a run page's "Needs you". */
export interface AnswerBodyProps {
  row: WaitingRow
  notes?: AnswerNotes
  /** The row's place among the unanswered rows, from 1; left out with `total`, none is shown. */
  position?: number
  /** How many rows wait unanswered. */
  total?: number
  /** The overview's time, for the row's age. */
  now: number
  /** Whether the answer to this row is being saved. */
  pending: boolean
  /** Why the last answer to this row failed, or `null`. */
  error: string | null
  /**
   * What the line says about the last answer, or `null`. Left out, the body draws no line: a run's
   * page offers Undo in the toast, and the dock draws its own line, which outlives its last row.
   */
  status?: AnswerStatus | null
  /** Takes the last answer back. */
  onUndo?: () => void
  /** Whether single-key shortcuts (`1`–`9`, `e`, `n`, and the dock's `j`, `k`) are on. */
  singleKeys: boolean
  /** The address of the row's run, for a link to it; left out, the row's issue stands there. */
  runHref?: (id: string) => string
  navigate?: Navigate
  onAnswer: (answer: NowAnswer) => void
  /** Whether the question takes focus when it appears. */
  autoFocus?: boolean
  /** The question's heading level; 2 by default. */
  headingLevel?: 2 | 3
  /**
   * Whether the meta line keeps only the age and "Open on GitHub", for a place that names the
   * project and the run already, such as the decision dock's header.
   */
  briefMeta?: boolean
}

/**
 * The keys of Previous and Next: `k` and `j` while single keys are on, and Alt with an arrow
 * always, which also works while the note field has focus, since it types no character.
 */
export const MOVE_KEYS = {
  previous: { single: `k`, chord: `alt+arrowup` },
  next: { single: `j`, chord: `alt+arrowdown` },
} as const

/**
 * Previous or Next: its arrow, with every key in `aria-keyshortcuts` and in a tooltip, which shows
 * on hover and keyboard focus where the pointer is fine (a phone has no keyboard).
 */
export function MoveButton(
  { buttonRef, label, keys, singleKeys, disabled, onClick, e2e, children }: {
    buttonRef: RefObject<HTMLButtonElement>
    label: string
    keys: { single: string; chord: string }
    singleKeys: boolean
    disabled: boolean
    onClick: () => void
    e2e: string
    children: ComponentChildren
  },
): JSX.Element {
  const t = useAppText()
  const apple = useApplePlatform()
  const shown = singleKeys ? [keys.single, keys.chord] : [keys.chord]
  const [first, second] = shown.map((each) =>
    keyFaces(each, apple).map((face) => face.text).join(apple ? `` : `+`)
  )
  // "Next ask (J or Alt+↓)": the tooltip names every key the button answers to.
  const title = second === undefined
    ? t.t(`AnswerPanel.withKey`, { label, key: first })
    : t.t(`AnswerPanel.withKeys`, { label, first, second })
  return (
    <Tooltip
      ariaLabel={label}
      content={title}
      focusable={false}
      // It covers the dock's toggle, so a click goes through it.
      contentClass="pointer-events-none hidden pointer-fine:block"
    >
      <Button
        ref={buttonRef}
        variant="ghost"
        aria-label={label}
        aria-keyshortcuts={ariaKeyShortcutList(shown, apple)}
        class={`px-2 ${TOUCH_TARGET}`}
        disabled={disabled}
        onClick={onClick}
        data-e2e={e2e}
      >
        {children}
      </Button>
    </Tooltip>
  )
}

/**
 * One row's answer form: why the last answer failed, the last answer's line, and the row as a
 * `DecisionCard`. The dock shows it under its header; a run's page in its "Needs you".
 */
export function AnswerBody(props: AnswerBodyProps): JSX.Element {
  return (
    <>
      {props.error !== null
        ? <Notice tone="danger" data-e2e="now-answer-error">{props.error}</Notice>
        : null}
      {props.status !== undefined && (
        <AnswerStatusLine status={props.status} onUndo={props.onUndo} />
      )}
      <AnswerCard key={waitingKey(props.row)} {...props} />
    </>
  )
}

/**
 * The last answer's confirmation and its Undo, in a polite live region (`role="status"`) that
 * stays mounted so each new line is read. After Undo, focus goes to the line, which then says the
 * row needs the owner again, since the button it was on is gone.
 */
export function AnswerStatusLine(
  { status, onUndo }: { status: AnswerStatus | null; onUndo?: () => void },
): JSX.Element {
  const t = useAppText()
  const line = useRef<HTMLParagraphElement>(null)
  return (
    // Out of the layout while empty, yet still in the page, so the live region is never remounted.
    <div class={status === null ? `sr-only` : `flex items-center gap-2 ${TOUCH_HEIGHT}`}>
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
            class={TOUCH_HEIGHT}
            disabled={status.busy}
            onClick={() => {
              line.current?.focus()
              onUndo()
            }}
            data-e2e="now-answer-status-undo"
          >
            {t.t(`UndoToast.undo`)}
          </Button>
        )
        : null}
    </div>
  )
}

/**
 * The line that says, before the owner answers `row` with `note` (trimmed), what the answer does,
 * as the engine decides it (docs/queue-answers.md, "Answers posted on GitHub" and "Notes filed as
 * issues"). The engine neither posts nor files the answer to an outsider's item or an injection
 * report, whatever its issue or note.
 */
function effectLine(row: WaitingRow, note: string, t: Translator<string>): string {
  if (row.kind === `outside`) return t.t(`AnswerPanel.outsideNotice`)
  if (row.kind === `injection`) return t.t(`AnswerPanel.effectLocal`)
  if (row.issue) return t.t(`AnswerPanel.effectComment`, { issue: isolate(row.issue) })
  if (note === ``) return t.t(`AnswerPanel.effectLocal`)
  return t.t(`AnswerPanel.effectFile`, { project: isolate(row.project) })
}

/**
 * The row as a `DecisionCard`, its actions picked by its kind. The line under the actions says
 * that a typed note goes with the answer, since the card can fold the note away, or that it is too
 * long, which disables every action.
 */
function AnswerCard(
  { row, position, total, now, pending, singleKeys, runHref, navigate, onAnswer, ...rest }:
    AnswerBodyProps,
): JSX.Element {
  const t = useAppText()
  const format = useFormat()
  const send = (note: string) => onAnswer(note === `` ? {} : { note })
  const key = waitingKey(row)
  const [note, setNote] = useState(() => noteText(rest.notes?.get(key) ?? ``))
  const tooLong = note.length > MAX_NOTE_CHARS
  const max = format.number(MAX_NOTE_CHARS)
  // A GitHub question offers the options its issue body names, as a decision does.
  const decision = (row.kind === `decision` || row.kind === `question`) && row.options.length > 0
  const options: DecisionCardOption[] = decision
    ? row.options.map((option, index) => ({
      id: String(index),
      label: option.label,
      description: option.detail === `` ? undefined : option.detail,
      // The engine lists the recommended option first.
      recommended: index === 0,
    }))
    : []
  // Without options the text is the answer itself, in a field that is always open.
  const open = !decision && (row.kind === `question` || row.kind === `decision`)
  const answers = decision
    ? {
      options,
      onChoose: (option: DecisionCardOption, note: string) =>
        onAnswer({ option: Number(option.id), ...(note === `` ? {} : { note }) }),
      onSend: send,
    }
    : open
    ? { onSend: send }
    : { onDone: send }
  return (
    <DecisionCard
      defaultNote={rest.notes?.get(key)}
      onNote={(text) => {
        setNote(noteText(text))
        rest.notes?.set(key, text)
      }}
      labels={{
        note: t.t(`AnswerPanel.noteLabel`, { max }),
        noteOrAnswer: t.t(`AnswerPanel.noteOrAnswerLabel`, { max }),
        answer: t.t(`AnswerPanel.answerLabel`, { max }),
      }}
      title={row.title}
      kind={waitingBadge(row.kind, t).text}
      position={position !== undefined && total !== undefined
        ? t.t(`DecisionDock.position`, { index: position, total })
        : undefined}
      meta={
        <AnswerMeta
          row={row}
          now={now}
          runHref={runHref}
          navigate={navigate}
          brief={rest.briefMeta ?? false}
        />
      }
      context={row.kind === `decision` ? row.context : row.reason}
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
      headingLevel={rest.headingLevel ?? 2}
      autoFocus={rest.autoFocus ?? false}
      hotkeys={singleKeys}
      {...answers}
    />
  )
}

/**
 * "ringmaster · run on #191 · 2 h ago · Open on GitHub", with the run and GitHub as links; `brief`
 * keeps only "2 h ago · Open on GitHub".
 */
function AnswerMeta(
  { row, now, runHref, navigate, brief }: {
    row: WaitingRow
    now: number
    runHref?: (id: string) => string
    navigate?: Navigate
    brief: boolean
  },
): JSX.Element {
  const t = useAppText()
  const issue = row.issue ? issueNumber(row.issue) : null
  const github = githubHref(row.url) ?? (row.issue ? issueUrl(row.issue) : null)
  const parts: (string | JSX.Element)[] = brief ? [] : [row.project]
  if (!brief && row.runId !== null && runHref) {
    parts.push(
      <Link href={runHref(row.runId)} navigate={navigate} class="pc-link">
        {issue ? t.t(`AnswerPanel.runOn`, { issue }) : t.t(`AnswerPanel.itsRun`)}
      </Link>,
    )
  } else if (!brief && issue !== null) parts.push(issue)
  // The duration stays English until spy4x/ringmaster#539; only its "… ago" is translated.
  parts.push(t.t(`AnswerPanel.ago`, { time: age(now - Date.parse(row.since)) }))
  if (github !== null) {
    // `brief`, it is the line's only link, so a stretched `::after` makes it easier to hit. A full
    // line can wrap, and the taller area would cover the run link on the line above.
    const area = brief
      ? ` relative inline-block after:absolute after:inset-x-0 after:-inset-y-3 sm:after:-inset-y-2`
      : ``
    parts.push(
      <a href={github} target="_blank" rel="noopener noreferrer" class={`pc-link${area}`}>
        {t.t(`AnswerPanel.openOnGitHub`)}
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
