/**
 * What waits on the owner among a repository's open issues and pull requests, ported from the old
 * engine's `src/waiting.ts` (docs/engine-waiting.md): the same kinds, rules and reason lines. Pure:
 * GitHub's answers in, rows out. Every body and comment is untrusted, so each is cut to
 * {@link TEXT_MAX} and every pattern here runs in time linear in its length.
 *
 * @module
 */
import type { DecisionOption } from "@domain/engine"
import { checkState, type WaitingIssue, type WaitingPull } from "@server/engine-queue/github.ts"
import { GATE_PASSED, TEXT_MAX } from "@server/engine-queue/refs.ts"
import { gatePassedHead } from "@server/engine-queue/gate-sweep.ts"
import {
  awaitedApprovals,
  type CheckRule,
  isWip,
  NO_RULE,
  WIP,
} from "@server/engine-queue/merge-green.ts"
import { install } from "@server/engine-settings/install.ts"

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
  /** What a `manual` or `question` issue's body asks of the owner ({@link askText}); else empty. */
  text: string
  /**
   * When the owner was last asked, ISO: a `gate-failed`'s newest verdict, or the time a `question`'s
   * or `manual`'s issue got its label, which the tick reads only once that ask is answered.
   */
  asked?: string
}

/** The longest {@link askText}, in characters, before it is cut with an ellipsis. */
export const ASK_TEXT_MAX = 1000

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

/** Only a verdict line counts. A mention of an earlier failure is not a new refusal. */
const FAILURE =
  /^(?:#{1,6} +)?(?:the )?(?:(?:reviewer gate|review|gate) failed|(?:(?:reviewer verdict|verdict|re-review|security review|design review): *)?needs-fix)\b/i
const PASS = /^(?:#{1,6} +)?(?:the )?(?:reviewer gate|review|gate) passed\b/i
const verdictText = (body: string) =>
  body.slice(0, TEXT_MAX).trimStart().replace(/^<!-- agent -->/, ``).trimStart().replaceAll(
    `**`,
    ``,
  )

export function saysGateFailed(body: string): boolean {
  return FAILURE.test(verdictText(body))
}

export const CI_APPROVAL = `Approve the CI run for `
/** How the request to get a head approved starts ({@link approvalOf}). */
export const HEAD_APPROVAL = `Get approval for `
export const REVIEW_QUESTION = `Which change should resolve the repeated review finding`

/** A PR comment, as much of it as a review verdict needs. */
interface ReviewComment {
  author: WaitingPull[`author`]
  body: string
  createdAt?: string
}

/**
 * The reviewer's verdicts among `comments`, oldest first: the owner's `<!-- agent -->` comments that
 * refuse ({@link saysGateFailed}) or pass (a gate marker or a passed verdict line). Every other
 * comment, a posted owner answer included, is left out.
 */
const verdicts = <T extends ReviewComment>(comments: readonly T[]) =>
  comments.filter(({ author, body }) =>
    author?.login === install().owner && body.trimStart().startsWith(`<!-- agent -->`) &&
    (saysGateFailed(body) || PASS.test(verdictText(body)) ||
      GATE_PASSED.test(body.slice(0, TEXT_MAX)))
  )

/** The newest verdict among `comments`, or `undefined` when none of them is one. */
export const newestVerdict = <T extends ReviewComment>(comments: readonly T[]) =>
  verdicts(comments).at(-1)

/**
 * The reason a PR waits for its failed review, or `null` when its newest verdict is a pass or it has
 * none. Only two distinct, successive refusals naming the same cause warrant an owner question.
 */
export function reviewFailure(comments: readonly ReviewComment[]): string | null {
  const [last, previous] = verdicts(comments).slice(-2).reverse()
  if (!last || !saysGateFailed(last.body)) return null
  const cause = (body: string) =>
    verdictText(body).replace(FAILURE, ``)
      .match(/^\s*[:—-]\s*([^\n]+)/)?.[1].trim()
  const finding = cause(last.body)
  if (
    finding && previous && saysGateFailed(previous.body) && previous.createdAt !== last.createdAt &&
    finding === cause(previous.body)
  ) {
    return `${REVIEW_QUESTION} “${finding}”?`
  }
  return REASONS[`gate-failed`]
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

/** The text under the `## <heading>` line of `body`, up to the next `## ` heading, or `null`. */
function sectionOf(body: string, heading: string): string | null {
  return new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, `im`)
    .exec(body)?.[1] ?? null
}

const isComment = (line: string) => line.startsWith(`<!--`) && line.endsWith(`-->`)

/**
 * The first run of lines that are neither blank nor an HTML comment, before the first heading: the
 * options list under "What I suggest" is shown as options, never as the question.
 */
function firstParagraph(body: string): string {
  const lines: string[] = []
  for (const line of body.split(`\n`)) {
    const trimmed = line.trim()
    if (trimmed.startsWith(`#`)) break
    if (trimmed !== `` && !isComment(trimmed)) lines.push(line)
    else if (lines.length > 0) break
  }
  return lines.join(`\n`)
}

/**
 * What an issue's body asks of the owner, for the ask's context: its "In short" section, which the
 * agents' issue shape puts first and where a `needs-decision` issue states its question and a
 * `manual` one the owner's step, else its first paragraph before any heading. Whole-line HTML comments (the
 * `<!-- agent -->` mark) and bold marks go, line breaks stay, and the text is cut to
 * {@link ASK_TEXT_MAX} with an ellipsis. It is still untrusted text: the screen renders it as
 * text, never as HTML or Markdown. An empty body gives an empty string.
 */
export function askText(text: string): string {
  const body = text.slice(0, TEXT_MAX).replaceAll(`\r\n`, `\n`)
  const source = sectionOf(body, `In short`) ?? firstParagraph(body)
  const plain = source.split(`\n`)
    .filter((line) => !isComment(line.trim()))
    .map((line) => line.trimEnd())
    .join(`\n`)
    .replaceAll(`**`, ``)
    .replace(/\n{3,}/g, `\n\n`)
    .trim()
  return plain.length <= ASK_TEXT_MAX ? plain : `${plain.slice(0, ASK_TEXT_MAX - 1).trimEnd()}…`
}

/**
 * The options of a `needs-decision` issue, written as the issues skill asks: list items `A`, `B`…
 * under "What I suggest" (else anywhere in the body), and a "My pick: X" line. The pick comes
 * first, as a run's decision puts its recommendation first. A bold lead (`**A. Label.**`) is the
 * label, cut at the last space within {@link MAX_LABEL} characters (or at {@link MAX_LABEL} when it
 * has none) with the rest moved to the front of the detail; else the option's first sentence is
 * the label when it is short; the rest is the detail. Fewer than two
 * options, a repeated letter or no pick among them gives none, and the card asks for text instead.
 * At most five options (`A` to `E`); the body is cut to {@link TEXT_MAX} first.
 */
export function parseOptions(text: string): DecisionOption[] {
  const body = text.slice(0, TEXT_MAX)
  const section = sectionOf(body, `What I suggest`) ?? body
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
      const space = label.lastIndexOf(` `, MAX_LABEL)
      const cut = label.length <= MAX_LABEL ? label.length : space > 0 ? space : MAX_LABEL
      const rest = `${label.slice(cut).trim()} ${bold[2].trim()}`.trim()
      return { letter, label: `${letter}. ${label.slice(0, cut).trim()}`, detail: rest }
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
 * The request to get the head of `pr` approved, or `null` unless the PR passed its gate, does not
 * conflict, is no draft or `[WIP]` and only its approval checks are red. It names the commit, so a
 * new head asks again, and every approval check the project lists, so one of them turning green does
 * not.
 */
function approvalOf(pr: WaitingPull, rule: CheckRule): string | null {
  const head = pr.headRefOid
  const ref = refOfUrl(pr.url)
  if (
    !head || !ref || gatePassedHead(pr.comments ?? []) !== head ||
    pr.mergeable === `CONFLICTING` || pr.isDraft || pr.title.startsWith(WIP)
  ) return null
  // Woodpecker reports a canceled wip run as an error, and only merge on green asks which it was.
  const checks = (pr.statusCheckRollup ?? []).filter((check) =>
    !(isWip(check) && checkState(check) === `ERROR`)
  )
  return awaitedApprovals({ pr: ref, checks: rule }, checks).length > 0
    ? `${HEAD_APPROVAL}${ref} at ${head.slice(0, 7)}. Every other check passed; approval needed ` +
      `for: ${rule.approvals?.join(`, `)}`
    : null
}

/**
 * The rows that wait on the owner among one repository's open issues and PRs, at most one per item.
 * An outsider's item is listed as `outside` whatever its labels. An owner's issue labelled `manual`
 * is `manual`, else one labelled `needs-decision` is `question`, with the options its body names
 * ({@link parseOptions}). An owner's PR whose newest verdict ({@link reviewFailure}) is a refusal is
 * `gate-failed`; else one with no successful
 * check that has not changed for {@link IDLE_PR_MS} is `no-green-check`. So is, at once, a PR merge
 * on green holds for an approval alone ({@link approvalOf}).
 */
export function classify(
  project: string,
  issues: readonly WaitingIssue[],
  prs: readonly WaitingPull[],
  now: number,
  rule: CheckRule = NO_RULE,
): WaitingItem[] {
  const rows: WaitingItem[] = []
  const row = (
    item: WaitingIssue | WaitingPull,
    kind: WaitingKind,
    reason: string,
    since: string,
    options: DecisionOption[] = [],
    text = ``,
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
      text,
    })
  // The owner's GitHub login: an issue, PR or comment by anyone else is an outsider's.
  const owner = install().owner
  for (const issue of issues) {
    if (login(issue) !== owner) row(issue, `outside`, outsideReason(login(issue)), issue.createdAt)
    else if (hasLabel(issue, `manual`)) {
      row(issue, `manual`, REASONS.manual, issue.updatedAt, [], askText(issue.body ?? ``))
    } else if (hasLabel(issue, `needs-decision`)) {
      const options = parseOptions(issue.body ?? ``)
      const reason = options.length ? REASONS.pick : REASONS.question
      row(issue, `question`, reason, issue.updatedAt, options, askText(issue.body ?? ``))
    }
  }
  for (const pr of prs) {
    if (login(pr) !== owner) {
      row(pr, `outside`, outsideReason(login(pr)), pr.createdAt)
      continue
    }
    if (pr.statusCheckRollup?.some((check) => checkState(check) === `ACTION_REQUIRED`)) {
      row(pr, `no-green-check`, `${CI_APPROVAL}${refOfUrl(pr.url)}`, pr.updatedAt)
      continue
    }
    const approval = approvalOf(pr, rule)
    if (approval) {
      row(pr, `no-green-check`, approval, pr.updatedAt)
      continue
    }
    const failure = reviewFailure(pr.comments ?? [])
    if (failure) {
      const { createdAt } = newestVerdict(pr.comments ?? [])!
      row(pr, `gate-failed`, failure, createdAt)
      rows.at(-1)!.asked = createdAt
      continue
    }
    const green = (pr.statusCheckRollup ?? []).some((check) => checkState(check) === `SUCCESS`)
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
