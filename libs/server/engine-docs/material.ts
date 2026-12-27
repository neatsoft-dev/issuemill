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

/** What one run covers, oldest pull request first, and how many are left for the next. */
export interface Batch {
  pulls: PullMaterial[]
  /** Everything merged up to this moment is in the batch. */
  mergedUntil: Date
  rest: number
  /** Lines of a pull request too large for one run, which no run reads. */
  cut: number
}

/**
 * The oldest of `pulls` (sorted by merge time, at least one) that fit in {@link MAX_LINES}, always
 * at least one, cut to the limit when it alone is over. Pull requests merged at one moment stay
 * together, because the next run starts after that moment. Ones with nothing to check never end a
 * batch, so a batch without work leaves nothing for the next.
 */
export function batchOf(pulls: readonly PullMaterial[], max = MAX_LINES): Batch {
  let size = 0
  let count = 0
  for (const pull of pulls) {
    const same = count > 0 && pull.mergedAt.getTime() === pulls[count - 1].mergedAt.getTime()
    if (size > 0 && !same && size + pull.lines.length > max) break
    size += pull.lines.length
    count++
  }
  let room = max
  const taken = pulls.slice(0, count).map((pull) => {
    const lines = pull.lines.slice(0, room)
    room -= lines.length
    return { ...pull, lines }
  })
  return {
    pulls: taken,
    mergedUntil: pulls[count - 1].mergedAt,
    rest: pulls.length - count,
    cut: Math.max(0, size - max),
  }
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
