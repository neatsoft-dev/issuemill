import { type } from "arktype"
import { LABEL_MAX } from "./result.ts"

/** The longest note an answer keeps, the old engine's `MAX_ANSWER_CHARS`. */
export const MAX_NOTE_CHARS = 2000

/** The highest option index an answer may name, as the old engine's form read it (0 to 99). */
export const MAX_OPTION_INDEX = 99

/** What an answer did: `answer` for a decision's answer, `done` for Mark done. */
export type AnswerKind = `answer` | `done`

/** The live answer of a "Needs you" row, as Now's data carries it. */
export interface WaitingAnswer {
  id: string
  kind: AnswerKind
  /** The chosen option's label; `null` for Mark done or a decision answered by a note alone. */
  option: string | null
  /** The owner's note; `null` when none. */
  note: string | null
  /** When it was answered. */
  at: string
}

/**
 * The address of a "Needs you" row, as one string: its ask's id, or a blocked item's issue and the
 * moment it was blocked. It names the same row across reads, so a screen can follow it.
 */
export function waitingKey(
  row: { askId: string | null; issue: string | null; since: string },
): string {
  return row.askId ?? `blocked:${row.issue ?? ``}:${row.since}`
}

/**
 * A note as typed: line breaks as `\n` (a browser sends a textarea's as CRLF), trimmed, at most
 * {@link MAX_NOTE_CHARS} after that; a blank note reads as `null`.
 */
const Note = type(`string`)
  .pipe((text) => text.replaceAll(`\r\n`, `\n`).trim())
  .to(`string <= ${MAX_NOTE_CHARS}`)
  .pipe((text) => text === `` ? null : text)

/** An issue as the queue keys it: `owner/repo#n`. */
const QueueIssue = type(/^[\w.-]{1,100}\/[\w.-]{1,100}#\d{1,10}$/)

/**
 * The body that answers an open ask: its `engine_asks` id, an option index and/or a note. With an
 * option, the page sends that option's label too, so a click on an option that moved is refused.
 */
const AskAnswerBody = type({
  "+": `reject`,
  askId: `string.uuid`,
  "option?": `0 <= number.integer <= ${MAX_OPTION_INDEX}`,
  "optionLabel?": type(`string`).atMostLength(LABEL_MAX),
  "note?": Note,
})

/**
 * The body that marks a blocked queue item done: its issue and the `since` it was blocked at, as
 * Now's row carries them, and an optional note. An option is refused.
 */
const BlockedAnswerBody = type({
  "+": `reject`,
  issue: QueueIssue,
  since: type(`string.date.iso.parse`).pipe((date) => date.toISOString()),
  "note?": Note,
})

/** The payload of `engine.answer`; any other key is refused. */
export const AnswerBody = AskAnswerBody.or(BlockedAnswerBody)

/** A valid answer body, its note trimmed and `since` as `toISOString` writes it. */
export type AnswerInput = typeof AnswerBody.infer

/** The audit kinds of an answer, a Mark done and an Undo. */
export const ASK_ANSWERED_EVENT = `ask.answered`
export const ASK_DONE_EVENT = `ask.done`
export const ASK_UNDONE_EVENT = `ask.undone`

/**
 * Why an answer or an Undo was refused, each with its own words on screen: a body that is no
 * answer, a decision with neither an option nor a note, an option the row does not have, a row
 * that does not wait on the owner now, a row answered already, an unknown answer, an answer
 * undone already.
 */
export type AskAnswerErrorCode =
  | `ANSWER_INVALID`
  | `ANSWER_EMPTY`
  | `ANSWER_OPTION_INVALID`
  | `ASK_NOT_WAITING`
  | `ASK_ANSWERED`
  | `ANSWER_NOT_FOUND`
  | `ANSWER_UNDONE`

/** What an answer to one row stores. */
export interface AnswerChoice {
  kind: AnswerKind
  optionIndex: number | null
  optionLabel: string | null
  note: string | null
}

/**
 * What answering a row of `kind` (an ask's kind, or `blocked`) with `option` and `note` stores,
 * the old engine's rules: a `decision` takes an option among `options` (the labels), a note, or
 * both, and is `empty` with neither; a GitHub `question` takes one of its parsed options the same
 * way, else it is Mark done like every other row, its note optional. Any other option is
 * `option_invalid`, as is an index past the row's options. `optionLabel`, the label the page
 * showed for `option`, must still be that option's label: a re-read may reorder an ask's options
 * under the same id. A label without an option is `option_invalid`; no label checks nothing, as
 * a page opened before the label was sent asks.
 */
export function answerChoice(
  kind: string,
  options: readonly string[],
  option: number | undefined,
  note: string | null,
  optionLabel?: string,
): AnswerChoice | `empty` | `option_invalid` {
  if (optionLabel !== undefined && option === undefined) return `option_invalid`
  if (kind !== `decision` && !(kind === `question` && option !== undefined)) {
    return option === undefined
      ? { kind: `done`, optionIndex: null, optionLabel: null, note }
      : `option_invalid`
  }
  if (option === undefined) {
    return note === null ? `empty` : { kind: `answer`, optionIndex: null, optionLabel: null, note }
  }
  const label = options[option]
  if (label === undefined || (optionLabel !== undefined && optionLabel !== label)) {
    return `option_invalid`
  }
  return { kind: `answer`, optionIndex: option, optionLabel: label, note }
}
