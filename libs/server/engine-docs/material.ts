/**
 * What a check run reads first (docs/engine-docs.md): the documentation and comment lines that the
 * merged pull requests added, and the wording their reviewers listed. Pure.
 *
 * @module
 */
import { pathFault } from "./docs-only.ts"
import type { MergedPull, PullFile } from "./pulls.ts"

/** The most changed lines one run is given: about what its turns can check. */
export const MAX_LINES = 1_800

/** One pull request's part of the material. */
export interface PullMaterial extends MergedPull {
  /** `path:line: text` of each documentation or comment line it added. */
  lines: string[]
  findings: string[]
}

/** A line of code that is, or ends in, a comment. */
const COMMENT = /^\s*(?:\/\/|\/\*|\*|\{\/\*)|\s\/\/\s|\/\*/

/** The documentation and comment lines `file` gained, as `path:line: text`. */
export function addedDocLines({ path, patch }: PullFile): string[] {
  if (patch === null || pathFault(path) !== null) return []
  const markdown = path.endsWith(`.md`)
  const added: string[] = []
  let at = 0
  for (const line of patch.split(`\n`)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(line)
    if (hunk) at = Number(hunk[1])
    else if (line.startsWith(`+`)) {
      const text = line.slice(1)
      if (text.trim() && (markdown || COMMENT.test(text))) added.push(`${path}:${at}: ${text}`)
      at++
    } else if (line.startsWith(` `)) at++
  }
  return added
}

/** The last completely covered moment and progress into the following millisecond. */
export interface Coverage {
  mergedUntil: Date
  /** Lines already checked at that instant, in pull request number order. */
  lineOffset: number
}

/** What one run covers and how many pull requests still need work. */
export interface Batch extends Coverage {
  pulls: PullMaterial[]
  rest: number
}

/**
 * Take whole pulls in merge order until one would overflow the batch. Split an oversized first
 * pull or a tied merge, keeping the partial timestamp in the next strict "merged since" query.
 */
export function batchOf(pulls: readonly PullMaterial[], max = MAX_LINES, skip = 0): Batch {
  const taken: PullMaterial[] = []
  let room = max
  let offset = 0
  let mergedUntil = pulls[0].mergedAt
  for (const [index, pull] of pulls.entries()) {
    const same = pull.mergedAt.getTime() === mergedUntil.getTime()
    if (!same) {
      if (room < max && pull.lines.length > room) {
        return { pulls: taken, mergedUntil, lineOffset: 0, rest: pulls.length - index }
      }
      offset = 0
      skip = 0
    }
    mergedUntil = pull.mergedAt
    const start = Math.min(Math.max(skip - offset, 0), pull.lines.length)
    const lines = pull.lines.slice(start, start + room)
    // A full batch still takes findings without lines, including those exactly at its end.
    if (lines.length || (!pull.lines.length && (skip === 0 || offset > skip))) {
      taken.push({ ...pull, lines, findings: start ? [] : pull.findings })
    }
    room -= lines.length
    offset += start + lines.length
    if (start + lines.length < pull.lines.length) {
      return {
        pulls: taken,
        mergedUntil: new Date(mergedUntil.getTime() - 1),
        lineOffset: offset,
        rest: pulls.length - index,
      }
    }
  }
  return { pulls: taken, mergedUntil, lineOffset: 0, rest: 0 }
}

/** Whether the batch gives a run anything to check. */
export const hasWork = ({ pulls }: Batch): boolean =>
  pulls.some(({ lines, findings }) => lines.length > 0 || findings.length > 0)

/** The batch as the text file the run reads. */
export function materialText(repo: string, { pulls }: Batch): string {
  const part = ({ number, title, lines, findings }: PullMaterial) => [
    `## ${repo}#${number}: ${title}`,
    ``,
    ...(findings.length > 0 ? [`Wording its reviewers listed:`, ``, ...findings, ``] : []),
    ...(lines.length > 0 ? [`Lines it added (path:line: text):`, ``, ...lines, ``] : []),
  ]
  return pulls.filter(({ lines, findings }) => lines.length + findings.length > 0)
    .flatMap(part).join(`\n`)
}
