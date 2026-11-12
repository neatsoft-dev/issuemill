/**
 * What waits on the owner among a repository's open issues and pull requests, ported from the old
 * engine's `src/waiting.ts` (docs/engine-waiting.md): the same kinds, rules and reason lines. Pure:
 * GitHub's answers in, rows out. Every body and comment is untrusted, so each is cut to
 * {@link TEXT_MAX} and every pattern here runs in time linear in its length.
 *
 * @module
 */
import type { DecisionOption } from "@server/engine-asks/ask.ts"
import type { WaitingIssue, WaitingPull } from "@server/engine-queue/github.ts"
import { TEXT_MAX } from "@server/engine-queue/refs.ts"

/** The owner's GitHub login: an issue, PR or comment by anyone else is an outsider's. */
export const OWNER = `spy4x`

/** An owner PR with no passing check is listed once it has not changed for this long. */
export const IDLE_PR_MS = 60 * 60_000

/** The kinds of GitHub item the card lists. */
export const WAITING_KINDS = [
  `manual`,
  `question`,
  `gate-failed`,
  `no-green-check`,
  `outside`,
] as const

/** One of {@link WAITING_KINDS}. */
export type WaitingKind = typeof WAITING_KINDS[number]

/** One row of the `waiting` table, with a question's options for its ask. */
export interface WaitingItem {
  project: string
  kind: WaitingKind
  title: string
  url: string
  reason: string
  author: string
  since: string
  /** A `question`'s options parsed from its issue body, the pick first; empty for the rest. */
  options: DecisionOption[]
}

/** The reason line of each kind; an outsider's names its login. */
export const REASONS: Record<Exclude<WaitingKind, `outside`> | `pick`, string> = {
  manual: `Only you can do this step.`,
  question: `An agent asked you a question. Answer on the issue.`,
  pick: `An agent asked you to choose. Pick an option, or write your own answer.`,
  "gate-failed": `The review failed. See the last comment on the PR.`,
  "no-green-check":
    `No passing check and no update for an hour. The review may have failed, or the pipeline may need your approval.`,
}

/** The reason line of an outsider's item. */
export const outsideReason = (login: string): string =>
  `Opened by ${login}. Agents leave it alone until you ask.`

/**
 * Whether an agent's comment says the reviewer gate failed: one sentence (up to a `.` or a line
 * break) that names the gate or the review and a failure, or `needs-fix` anywhere. The old engine's
 * single pattern matched the same sentences but backtracked in time quadratic in a sentence's
 * length; two searches per sentence stay linear.
 */
export function saysGateFailed(body: string): boolean {
  if (/needs-fix/i.test(body)) return true
  return body.split(/[.\n]/).some((sentence) =>
    /\b(gate|review)\b/i.test(sentence) && /\bfail/i.test(sentence)
  )
}

/** An option line: `- **A. Label.** detail`, `- **A**: detail` or `- A. detail`. */
const OPTION_LINE = /^[-*]\s+(\*\*)?(?:Option\s+)?([A-E])(?:(\*\*)\s*[.):]?|[.):])\s*(.*)$/
/**
 * "My pick: B", "My pick is **A**", "My pick: option C". The old pattern's three adjacent `\s*`
 * matched the same text but backtracked in cubic time over a long run of spaces.
 */
const PICK = /\bmy pick(?:\s+is)?\s*(?::\s*)?(?:\*+\s*)?(?:option\s+)?([A-E])\b/i
/** The longest label taken from an option's first sentence, in characters. */
const MAX_LABEL = 80

/**
 * The options of a `needs-decision` issue, written as the issues skill asks: list items `A`, `B`…
 * under "What I suggest" (else anywhere in the body), and a "My pick: X" line. The pick comes
 * first, as a run's decision puts its recommendation first. A bold lead (`**A. Label.**`) is the
 * label, else the option's first sentence when it is short; the rest is the detail. Fewer than two
 * options, a repeated letter or no pick among them gives none, and the card asks for text instead.
 * At most five options (`A` to `E`); the body is cut to {@link TEXT_MAX} first.
 */
export function parseOptions(text: string): DecisionOption[] {
  const body = text.slice(0, TEXT_MAX)
  const section = /^##\s+What I suggest\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im.exec(body)?.[1] ??
    body
  const found: { letter: string; text: string }[] = []
  let open: { letter: string; text: string } | null = null
  for (const line of section.split(`\n`)) {
    const match = OPTION_LINE.exec(line.trim())
    if (match && !/^\s/.test(line)) {
      const [, bold, letter, closed, rest] = match
      // `**A. Label.** detail` keeps its bold label; `**Option A:** detail` closes at once.
      const text = !bold || closed
        ? rest
        : rest.startsWith(`**`)
        ? rest.slice(2).trim()
        : `**${rest}`
      open = { letter, text }
      found.push(open)
    } else if (open && /^\s+\S/.test(line) && !/^\s*[-*]\s/.test(line)) {
      open.text += ` ${line.trim()}`
    } else open = null
  }
  const pick = (PICK.exec(section)?.[1] ?? PICK.exec(body)?.[1])?.toUpperCase()
  const letters = new Set(found.map((option) => option.letter))
  if (found.length < 2 || letters.size !== found.length || !pick || !letters.has(pick)) return []
  const options = found.map(({ letter, text }) => {
    const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text)
    if (bold) {
      const label = bold[1].replace(/^[.):]\s*/, ``).replace(/[.:]$/, ``).trim()
      return { letter, label: `${letter}. ${label}`, detail: bold[2].trim() }
    }
    const plain = text.replaceAll(`**`, ``).trim().replace(/^\p{Ll}/u, (c) => c.toUpperCase())
    const end = /[.:](?:\s|$)/.exec(plain)
    const first = end ? plain.slice(0, end.index) : plain
    return first.length <= MAX_LABEL
      ? { letter, label: `${letter}. ${first}`, detail: plain.slice(first.length + 1).trim() }
      : { letter, label: letter, detail: plain }
  })
  const ordered = [
    ...options.filter((option) => option.letter === pick),
    ...options.filter((option) => option.letter !== pick),
  ]
  return ordered.map(({ label, detail }) => ({ label, detail }))
}

const login = (item: { author: { login: string } | null }) => item.author?.login ?? `ghost`
const hasLabel = (issue: WaitingIssue, name: string) => issue.labels.some((l) => l.name === name)

/**
 * The rows that wait on the owner among one repository's open issues and PRs, at most one per item.
 * An outsider's item is listed as `outside` whatever its labels. An owner's issue labelled `manual`
 * is `manual`, else one labelled `needs-decision` is `question`, with the options its body names
 * ({@link parseOptions}). An owner's PR whose newest comment is the owner account's
 * `<!-- agent -->` comment saying the gate failed is `gate-failed`; else one with no successful
 * check that has not changed for {@link IDLE_PR_MS} is `no-green-check`.
 */
export function classify(
  project: string,
  issues: readonly WaitingIssue[],
  prs: readonly WaitingPull[],
  now: number,
): WaitingItem[] {
  const rows: WaitingItem[] = []
  const row = (
    item: WaitingIssue | WaitingPull,
    kind: WaitingKind,
    reason: string,
    since: string,
    options: DecisionOption[] = [],
  ) =>
    rows.push({
      project,
      kind,
      title: item.title,
      url: item.url,
      reason,
      author: login(item),
      since,
      options,
    })
  for (const issue of issues) {
    if (login(issue) !== OWNER) row(issue, `outside`, outsideReason(login(issue)), issue.createdAt)
    else if (hasLabel(issue, `manual`)) row(issue, `manual`, REASONS.manual, issue.updatedAt)
    else if (hasLabel(issue, `needs-decision`)) {
      const options = parseOptions(issue.body ?? ``)
      const reason = options.length ? REASONS.pick : REASONS.question
      row(issue, `question`, reason, issue.updatedAt, options)
    }
  }
  for (const pr of prs) {
    if (login(pr) !== OWNER) {
      row(pr, `outside`, outsideReason(login(pr)), pr.createdAt)
      continue
    }
    const last = (pr.comments ?? []).at(-1)
    if (
      last && login(last) === OWNER && last.body.trimStart().startsWith(`<!-- agent -->`) &&
      saysGateFailed(last.body.slice(0, TEXT_MAX))
    ) {
      row(pr, `gate-failed`, REASONS[`gate-failed`], last.createdAt)
      continue
    }
    const green = (pr.statusCheckRollup ?? []).some((check) =>
      check.conclusion === `SUCCESS` || check.state === `SUCCESS`
    )
    if (!green && now - Date.parse(pr.updatedAt) >= IDLE_PR_MS) {
      row(pr, `no-green-check`, REASONS[`no-green-check`], pr.updatedAt)
    }
  }
  return rows
}

/** `owner/repo#n` of a `https://github.com/<owner>/<repo>/(issues|pull)/<n>` address, or `null`. */
export function refOfUrl(url: string): string | null {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)$/.exec(url)
  return match ? `${match[1]}#${match[2]}` : null
}
