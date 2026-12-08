/**
 * The answer panel of Now (spy4x/ringmaster-prototype#250): one "Needs you" row at a time in a `Modal`, which
 * fills the screen on a phone. A decision is answered with one of its options or the owner's own
 * words, a question with an answer, and every other row with Mark done. A run's page answers its
 * own rows in place with the panel's body ({@link AnswerBody}).
 *
 * @module
 */
import { type ComponentChildren, Fragment, type JSX, type RefObject } from "preact"
import { useRef } from "preact/hooks"
import { Button } from "@spy4x/preact-ui/button"
import { DecisionCard, type DecisionCardOption } from "@spy4x/preact-ui/decision-card"
import {
  ariaKeyShortcutList,
  type HotkeyBinding,
  hotkeyClickBinding,
  useApplePlatform,
  useHotkeys,
} from "@spy4x/preact-ui/hotkeys"
import { Kbd, keyFaces } from "@spy4x/preact-ui/kbd"
import { Link } from "@spy4x/preact-ui/link"
import { Modal } from "@spy4x/preact-ui/modal"
import { Notice } from "@spy4x/preact-ui/notice"
import { IconArrowDown, IconArrowLeft, IconArrowUp } from "@spy4x/preact-icons"
import { githubHref, issueUrl, waitingKey, type WaitingRow } from "@domain/engine"
import { issueNumber, waitingBadge } from "./engine-overview-text.ts"
import { useAppText } from "./i18n.ts"
import { age } from "./now-text.ts"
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

/** One row's answer form ({@link AnswerBody}): the panel's body, and a run page's "Needs you". */
export interface AnswerBodyProps {
  row: WaitingRow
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
   * What the panel says about the last answer, or `null`. Left out, the body draws no line: a run's
   * page offers Undo in the toast, and the dock draws its own line, which outlives its last row.
   */
  status?: AnswerStatus | null
  /** Takes the last answer back. */
  onUndo?: () => void
  /** Whether single-key shortcuts (`1`–`9`, `e`, `n`, and the panel's `j`, `k`) are on. */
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

export interface AnswerPanelProps extends AnswerBodyProps {
  position: number
  total: number
  runHref: (id: string) => string
  /** Moves to the next (`1`) or previous (`-1`) unanswered row. */
  onMove: (step: 1 | -1) => void
  onClose: () => void
}

/** A `Modal` that is the whole page below `sm`, and a wider panel from `sm` up. */
const PANEL =
  `max-sm:m-0 max-sm:w-full max-sm:min-h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none max-sm:border-0 sm:max-w-xl`

/**
 * The keys of Previous and Next: `k` and `j` while single keys are on, and Alt with an arrow
 * always, which also works while the note field has focus, since it types no character.
 */
export const MOVE_KEYS = {
  previous: { single: `k`, chord: `alt+arrowup` },
  next: { single: `j`, chord: `alt+arrowdown` },
} as const

/** The answer panel: Back, previous and next, then the row's `DecisionCard`. */
export function AnswerPanel(props: AnswerPanelProps): JSX.Element {
  const { row, position, total, singleKeys, onMove, onClose } = props
  const t = useAppText()
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const inFields = (binding: HotkeyBinding) => ({ ...binding, inFields: true })
  useHotkeys([
    ...(singleKeys
      ? [
        hotkeyClickBinding(MOVE_KEYS.previous.single, () => previous.current),
        hotkeyClickBinding(MOVE_KEYS.next.single, () => next.current),
      ]
      : []),
    inFields(hotkeyClickBinding(MOVE_KEYS.previous.chord, () => previous.current)),
    inFields(hotkeyClickBinding(MOVE_KEYS.next.chord, () => next.current)),
  ])
  return (
    <Modal open onClose={onClose} ariaLabel={row.title} dataE2E="now-answer-panel" class={PANEL}>
      <div class="flex flex-col gap-4">
        <div class="-mx-3 -mt-2 flex items-center gap-1">
          <Button variant="ghost" class="min-h-11 sm:min-h-9" onClick={onClose}>
            <IconArrowLeft class="size-4" aria-hidden="true" />
            {t.t(`Search.back`)}
          </Button>
          <span class="ms-auto" />
          <MoveButton
            buttonRef={previous}
            label={t.t(`AnswerPanel.previous`)}
            keys={MOVE_KEYS.previous}
            singleKeys={singleKeys}
            disabled={position <= 1}
            onClick={() =>
              onMove(-1)}
            e2e="now-panel-previous"
          >
            <IconArrowUp class="size-4" aria-hidden="true" />
          </MoveButton>
          <MoveButton
            buttonRef={next}
            label={t.t(`AnswerPanel.next`)}
            keys={MOVE_KEYS.next}
            singleKeys={singleKeys}
            disabled={position >= total}
            onClick={() =>
              onMove(1)}
            e2e="now-panel-next"
          >
            <IconArrowDown class="size-4" aria-hidden="true" />
          </MoveButton>
        </div>
        <AnswerBody {...props} autoFocus />
      </div>
    </Modal>
  )
}

/**
 * Previous or Next: its arrow, then its first key as a `Kbd` hint where the pointer is fine (a
 * phone has no keyboard), every key in its tooltip and in `aria-keyshortcuts`.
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
    <Button
      ref={buttonRef}
      variant="ghost"
      aria-label={label}
      title={title}
      aria-keyshortcuts={ariaKeyShortcutList(shown, apple)}
      class="min-h-11 min-w-11 gap-2 px-2 sm:min-h-9 sm:min-w-9"
      disabled={disabled}
      onClick={onClick}
      data-e2e={e2e}
    >
      {children}
      <span aria-hidden="true" class="hidden pointer-fine:inline-flex" data-e2e={`${e2e}-key`}>
        <Kbd keys={shown[0]} apple={apple} />
      </span>
    </Button>
  )
}

/**
 * One row's answer form: why the last answer failed, the last answer's line, and the row as a
 * `DecisionCard`. The panel shows it under its Back and arrows; a run's page in its "Needs you".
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
            {t.t(`UndoToast.undo`)}
          </Button>
        )
        : null}
    </div>
  )
}

/** The row as a `DecisionCard`, its actions picked by its kind. */
function AnswerCard(
  { row, position, total, now, pending, singleKeys, runHref, navigate, onAnswer, ...rest }:
    AnswerBodyProps,
): JSX.Element {
  const t = useAppText()
  const send = (note: string) => onAnswer(note === `` ? {} : { note })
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
      notice={row.kind === `outside` ? t.t(`AnswerPanel.outsideNotice`) : undefined}
      pending={pending}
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
    parts.push(
      <a href={github} target="_blank" rel="noopener noreferrer" class="pc-link">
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
