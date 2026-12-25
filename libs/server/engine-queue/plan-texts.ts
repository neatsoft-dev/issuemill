/**
 * The issue texts of a planning run's brief (docs/engine-queue.md, "Planning runs on a live
 * project"), cut so the brief stays under the supervisor's limit. The run has no tools, so what is
 * not here it never reads.
 *
 * @module
 */
import type { IssueThread } from "./github.ts"

/** The most bytes all the candidates' texts take together, and one candidate's. */
export const TEXTS_MAX_BYTES = 500_000
export const CANDIDATE_MAX_BYTES = 8_000

/** What a cut text ends with. */
const CUT = ` [cut]`

const encoder = new TextEncoder()
export const byteLength = (text: string) => encoder.encode(text).length

/**
 * `value` as JSON on one line. `JSON.stringify` keeps DEL, the C1 controls and U+2028 and U+2029
 * raw, and some readers take those as line breaks, so they are escaped too.
 */
const json = (value: unknown) =>
  JSON.stringify(value).replace(
    /[\p{Cc}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, `0`)}`,
  )

/** The bytes `text` takes inside a JSON string, without its quotes. */
const jsonBytes = (text: string) => byteLength(json(text)) - 2

/** `text`, or its start and {@link CUT} when it takes over `room` bytes; `` when not even that fits. */
function cut(text: string, room: number): string {
  if (jsonBytes(text) <= room) return text
  let left = room - CUT.length
  if (left < 0) return ``
  let kept = ``
  for (const char of text) {
    left -= jsonBytes(char)
    if (left < 0) break
    kept += char
  }
  return kept + CUT
}

/**
 * `thread` as one JSON line of at most `max` bytes: its labels, milestone and body, then its
 * comments newest first while they fit. `commentsLeftOut` counts those that did not.
 */
function threadLine(thread: IssueThread, max: number): string {
  const line = {
    issue: thread.issue,
    labels: ``,
    milestone: ``,
    body: ``,
    comments: [] as string[],
    commentsLeftOut: thread.comments.length || undefined,
  }
  let left = max - byteLength(json(line))
  const take = (text: string) => {
    const kept = cut(text, left)
    left -= jsonBytes(kept)
    return kept
  }
  line.labels = take(thread.labels.join(`, `))
  line.milestone = take(thread.milestone ?? ``)
  line.body = take(thread.body)
  for (const [i, comment] of thread.comments.toReversed().entries()) {
    left -= 3 // Its quotes and the comma after it.
    if (left < CUT.length) break
    const kept = take(comment)
    line.comments.push(kept)
    line.commentsLeftOut = thread.comments.length - i - 1 || undefined
    if (kept !== comment) break
  }
  return json(line)
}

/**
 * One {@link threadLine} per candidate of `issues` that `threads` holds, in the candidates' order.
 * Each gets an equal share of `room` bytes, itself at most {@link TEXTS_MAX_BYTES}, and no more
 * than {@link CANDIDATE_MAX_BYTES}. A share too small for a line's own fields leaves the line out.
 */
export function candidateTexts(
  issues: readonly string[],
  threads: readonly IssueThread[],
  room: number,
): string {
  const byIssue = new Map(threads.map((thread) => [thread.issue, thread]))
  const share = Math.min(room, TEXTS_MAX_BYTES) / issues.length
  // One byte of each share is the line break.
  const max = Math.min(CANDIDATE_MAX_BYTES, Math.floor(share)) - 1
  return issues.flatMap((issue) => {
    const thread = byIssue.get(issue)
    const line = thread && threadLine(thread, max)
    return line && byteLength(line) <= max ? [line] : []
  }).join(`\n`)
}

/** The first of `lines` that fit in `max` bytes, then a line that counts the others, if any. */
export function firstLines(lines: readonly string[], max: number): string {
  let left = max
  const over = lines.findIndex((line) => (left -= byteLength(line) + 1) < 0)
  if (over < 0) return lines.join(`\n`)
  return [...lines.slice(0, over), `- ${lines.length - over} more, left out here`].join(`\n`)
}
