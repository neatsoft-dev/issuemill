/**
 * Issue references and the blockers an issue's text names: its "Needs first:" paragraph and its
 * "Blocked by" lines, ported from the old engine's queue (`src/agent-queue.ts`). Pure: no I/O.
 *
 * Every text is untrusted (an issue body or comment). Each one is cut to {@link TEXT_MAX}
 * characters and no pattern here tries more than one split of a run of characters, so the worst
 * issue known costs tens of milliseconds: a body and 100 owner comments, each 65 lines of `Needs `,
 * 989 `_` and `#`, took 9.5 s before that (18.4 s on the reviewer's machine) and takes 25 ms now.
 *
 * @module
 */
import { install } from "@server/engine-settings/install.ts"

/** An issue reference, `owner/repo#n`: group 1 the repository, group 2 the number. */
export const ISSUE_REF = /^([\w.-]+\/[\w.-]+)#(\d+)$/

/** The app's branch of the engine's bump pull request for its upgrade issue `issue`. */
export const bumpBranch = (issue: number | string) => `chore/library-bump-${issue}`

/** A version part or pipeline baseline: no leading zero, at most nine digits. */
const DECIMAL = String.raw`(?:0|[1-9]\d{0,8})`

/**
 * A JSR version a run may wait for, `jsr:@scope/name@1.2.3`: groups 1 to 3 are the scope, the
 * name and the exact semver version (a pre-release allowed, no range, no build metadata).
 */
export const JSR_REF = new RegExp(
  String.raw`^jsr:@([a-z0-9][a-z0-9-]{0,39})/([a-z0-9][a-z0-9-]{0,63})@` +
    String.raw`(${DECIMAL}\.${DECIMAL}\.${DECIMAL}` +
    String.raw`(?:-[0-9A-Za-z-]{1,32}(?:\.[0-9A-Za-z-]{1,32}){0,4})?)$`,
)

/** The longest reference read from a run's answer: two names of 100 characters and a number. */
const RUN_REF_MAX = 240

/**
 * The most references kept from one run's `waits_on`. Each one costs a `gh` call on every tick
 * while the item waits, and a model writes the list.
 */
export const RUN_WAITS_MAX = 20

/** `ref` as `owner/repo#n` (a bare `#n` in `own`'s repository), or `null` when it is none. */
function issueRef(ref: unknown, own: string): string | null {
  if (typeof ref !== `string` || ref.length > RUN_REF_MAX) return null
  const full = /^#\d+$/.test(ref) ? `${repoOf(own)}${ref}` : ref
  return ISSUE_REF.test(full) ? full : null
}

/** The first {@link RUN_WAITS_MAX} different entries of `refs`. */
const runWaits = (refs: string[]) => [...new Set(refs)].slice(0, RUN_WAITS_MAX)

/**
 * The issue references in a parked run's `waits_on`, for the item `own` (`owner/repo#n`): a bare
 * `#n` is an issue of `own`'s repository, and anything else that is no `owner/repo#n` is dropped.
 */
export function issueRefs(raw: unknown, own: string): string[] {
  if (!Array.isArray(raw)) return []
  return runWaits(raw.flatMap((ref) => issueRef(ref, own) ?? []))
}

/**
 * A sample must stand alone: the first met condition wakes the row, so accepting a sample
 * alongside other dependencies could bypass them. Otherwise keep only issues and JSR versions.
 */
export function waitRefs(raw: unknown, own: string): string[] {
  if (!Array.isArray(raw)) return []
  if (raw.length === 1 && typeof raw[0] === `string` && SAMPLE_REF.test(raw[0])) return [raw[0]]
  return runWaits(raw.flatMap((ref) =>
    issueRef(ref, own) ??
      (typeof ref === `string` && ref.length <= RUN_REF_MAX && JSR_REF.test(ref) ? [ref] : [])
  ))
}

/** A start date a waiting item is held until, `not before 2026-11-23`: group 1 is the date. */
export const NOT_BEFORE_REF = /^not before (\d{4}-\d{2}-\d{2})$/

/**
 * Whether `ref` is a {@link NOT_BEFORE_REF} entry whose date is today or earlier in UTC at `now`:
 * a start date arrives at 00:00 UTC.
 */
export function startDateArrived(ref: string, now: Date): boolean {
  const date = NOT_BEFORE_REF.exec(ref)?.[1]
  return date !== undefined && date <= now.toISOString().slice(0, 10)
}

/** Why an item wakes on the {@link NOT_BEFORE_REF} entry `ref`, in the old engine's words. */
export const startDateReason = (ref: string): string =>
  `its start date ${NOT_BEFORE_REF.exec(ref)?.[1]} arrived`

/** Why an item wakes on the awaited JSR version `awaited`, met by the published `found`. */
export const jsrReason = (awaited: string, found: string): string =>
  found === awaited
    ? `${awaited} is published`
    : `${found} is published, newer than the awaited ${awaited}`

/** The {@link NOT_BEFORE_REF} entry that holds an item until `date` (`YYYY-MM-DD`). */
export const notBeforeEntry = (date: string): string => `not before ${date}`

/**
 * A line that sets a start date: `Not before: 2026-11-23`, in any case, after an optional quote,
 * list marker (an unchecked task box `- [ ]` too; a checked one is done and sets nothing) and bold
 * mark; any text may follow the date. Group 1 is the date. Every quantifier sits on its own
 * character class at a line's start, so a long body is read in linear time.
 */
const NOT_BEFORE_LINE = new RegExp(
  String.raw`^[ \t>]*(?:[-*+][ \t]+\[ \][ \t]+|(?:[-*+]|\d+[.)])[ \t]+)?` +
    String.raw`(?:\*\*|__)?not before(?:\*\*|__)?[ \t]*:` +
    String.raw`(?:\*\*|__)?[ \t]*(\d{4}-\d{2}-\d{2})(?!\d)`,
  `gim`,
)

/** Whether `date` (`YYYY-MM-DD`) is a day of the calendar: `2026-02-31` is not. */
function realDate(date: string): boolean {
  const at = new Date(`${date}T00:00:00Z`)
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === date
}

/**
 * The {@link NOT_BEFORE_REF} entry that holds an issue at `now`, or `null`: the latest real date
 * on a {@link NOT_BEFORE_LINE} of its body's first {@link TEXT_MAX} characters, while that date
 * has not arrived ({@link startDateArrived}). Only what GitHub shows counts ({@link visible}):
 * fenced code, HTML comments and indented code are skipped, and a sentence or inline code that
 * quotes the line sets nothing.
 */
export function startDateHold(body: string, now: Date): string | null {
  const date = [...visible(body.slice(0, TEXT_MAX)).matchAll(NOT_BEFORE_LINE)]
    .map(([, date]) => date).filter(realDate).sort().at(-1)
  const entry = date && notBeforeEntry(date)
  return entry && !startDateArrived(entry, now) ? entry : null
}

/** A repository in a pipelines hold; `.` and `..` are no names, so a path cannot climb out. */
const PIPELINES_REPO = String.raw`(?!\.\.?/)[\w.-]+/(?!\.\.?[ \t])[\w.-]+`
/** How many green pipelines a hold may ask for: 1 to 200. */
const PIPELINES_COUNT = String.raw`200|1\d\d|[1-9]\d?`

/**
 * New green pipelines a waiting item is held until,
 * `pipelines spy4x/seed pull_request_metadata 20 after 2231`: groups 1 to 4 are the repository, the
 * event, the count and the baseline number. Only the claim check writes this entry, from the
 * issue's body ({@link neededPipelines}); a run's answer cannot name one ({@link waitRefs}).
 */
export const PIPELINES_REF = new RegExp(
  String.raw`^pipelines (${PIPELINES_REPO}) ([a-z_]+) (${PIPELINES_COUNT}) after (\d{1,9})$`,
)

/** A run's sample of 1–600 pipelines, any event or status, above an exclusive baseline. */
export const SAMPLE_REF = new RegExp(
  String.raw`^(?=.{1,${RUN_REF_MAX}}$)sample (${PIPELINES_REPO}) ` +
    String.raw`(600|[1-5]\d\d|[1-9]\d?) after (${DECIMAL})$`,
)

/** Both forms wake through Woodpecker and never name an issue on GitHub. */
export const isPipelineHold = (ref: string) => PIPELINES_REF.test(ref) || SAMPLE_REF.test(ref)

/** The `waits_on` entry for {@link PIPELINES_REF}. */
export const pipelinesEntry = (repo: string, event: string, count: number, after: number): string =>
  `pipelines ${repo} ${event} ${count} after ${after}`

/** Why an item wakes on a pipeline hold. */
export const pipelinesReason = (ref: string): string => `its pipelines hold is met: ${ref}`

/**
 * A line that holds an issue until new green pipelines exist:
 * `Needs pipelines: 20 green pull_request_metadata in spy4x/seed after 2231`. It starts after an
 * optional quote, list marker and bold mark, and any text may follow the baseline except more of
 * the number or a word glued to it. Groups 1 to 4 are the count, the event, the repository and the
 * baseline. Every quantifier sits on its own character class, so a long body is read in linear
 * time.
 */
const PIPELINES_LINE = new RegExp(
  String.raw`^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:\*\*|__)?needs pipelines(?:\*\*|__)?[ \t]*:` +
    String.raw`(?:\*\*|__)?[ \t]*(${PIPELINES_COUNT})[ \t]+green[ \t]+([a-z_]+)[ \t]+in[ \t]+` +
    String.raw`(${PIPELINES_REPO})[ \t]+after[ \t]+(\d{1,9})(?!\.?[\w-])`,
  `gim`,
)

/**
 * The {@link PIPELINES_REF} entries of an issue's body, each once, from its first
 * {@link TEXT_MAX} characters. Fenced code is skipped, and a sentence or inline code that quotes
 * the line sets nothing. The words count in any case, but an event is lowercase in Woodpecker, so
 * another case sets no hold.
 */
export function neededPipelines(body: string): string[] {
  const entries = [...unfenced(body.slice(0, TEXT_MAX)).matchAll(PIPELINES_LINE)]
    .filter(([, , event]) => event === event.toLowerCase())
    .map(([, count, event, repo, after]) =>
      pipelinesEntry(repo, event, Number(count), Number(after))
    )
  return [...new Set(entries)]
}

/** The longest text read, in characters: GitHub's own limit on a body or a comment. */
export const TEXT_MAX = 65_536

/** The most comments read per issue, the newest. */
export const COMMENTS_MAX = 100

/** The longest `owner/repo` looked at before a `#n`: two names of 100 characters and a slash. */
const PREFIX_MAX = 201

/** The project of `owner/repo#n`: the repository's name, `seed` for `spy4x/seed#3`. */
export function projectOf(ref: string): string {
  return ref.slice(ref.indexOf(`/`) + 1, ref.indexOf(`#`))
}

/** The repository of `owner/repo#n`. */
export const repoOf = (ref: string): string => ref.slice(0, ref.indexOf(`#`))

/**
 * `ref` under `repo` when it names `listedAs`, the name GitHub lists a renamed `repo` under now;
 * any other ref as it is. `acme/abacus#5` under `acme/tally` listed as `acme/abacus` is
 * `acme/tally#5`.
 */
export function underRepo(ref: string, repo: string, listedAs?: string): string {
  return listedAs && repoOf(ref) === listedAs ? `${repo}${ref.slice(ref.indexOf(`#`))}` : ref
}

/** The GitHub address of the pull request `owner/repo#n`; any other text is answered as it is. */
export function pullUrl(ref: string): string {
  const [, repo, n] = ISSUE_REF.exec(ref) ?? []
  return repo ? `https://github.com/${repo}/pull/${n}` : ref
}

/** An issue URL, or a `#n` whose `owner/repo` or `repo` prefix is read backwards from the `#`. */
const SCAN = /github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)|#(\d+)/g

/**
 * The issue references in `text`, as `owner/repo#n`: issue URLs, `owner/repo#n`, `repo#n` (a
 * repository of `own`'s owner) and bare `#n` (an issue of `own`'s repository). Of a longer path
 * before the `#`, such as `a/b/c#1`, the last two names count, as the old engine's pattern read it.
 */
export function refsIn(text: string, own: string): string[] {
  const [owner, name] = repoOf(own).split(`/`)
  const refs: string[] = []
  let end = 0
  for (const match of text.matchAll(SCAN)) {
    if (match[1]) refs.push(`${match[1]}#${match[2]}`)
    else {
      let start = match.index
      const floor = Math.max(end, match.index - PREFIX_MAX)
      while (start > floor && /[\w./-]/.test(text[start - 1])) start--
      const parts = text.slice(start, match.index).split(`/`)
      const repo = parts.at(-1) || ``
      const by = parts.length > 1 ? parts.at(-2) || `` : ``
      refs.push(`${repo && by ? by : owner}/${repo || name}#${match[3]}`)
    }
    end = match.index + match[0].length
  }
  return refs
}

/**
 * The issues a body names in its "Needs first:" paragraph (from those words to the next blank
 * line; the colon keeps prose such as "needs first a design" out), as `owner/repo#n` (see
 * {@link refsIn}). The words count only where a sentence starts: at a line's start (after an
 * optional quote, list marker or bold mark) or after a full stop, `!` or `?`, so a sentence that
 * quotes "needs first:" names no blocker. `own` itself is left out. Each quantifier sits on its
 * own character class and none of them follows another of the same class, so the search is linear.
 */
export function needsFirst(body: string, own: string): string[] {
  const at = body.search(
    /(?:^[ \t>]*(?:[-*+][ \t]+)?|[.!?][ \t]+)(?:\*\*|__)?needs first\W{0,2}:/im,
  )
  if (at < 0) return []
  const text = body.slice(at).split(/\n\s*\n/)[0]
  return [...new Set(refsIn(text, own))].filter((ref) => ref !== own)
}

/** One issue reference: an issue URL, `owner/repo#n`, `repo#n` or bare `#n`. */
const REF = String.raw`(?:(?:https?:\/\/)?github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+` +
  String.raw`|(?:(?:[\w.-]+\/)?[\w.-]+)?#\d+)`

/**
 * A line that names blockers: it starts, after an optional quote, list marker (an unchecked task
 * box `- [ ]` too; a checked one is done and never blocks), heading mark and optional bold, with
 * "Blocked by", "Blocked on", "Depends on", "Waits on", "Waiting on", "Builds on" or "Needs", in
 * any case. Group 1 is the rest of the line, the object. Spaces after the bold mark are matched
 * only after one, so two runs of spaces never overlap: a line of spaces costs linear time.
 */
const BLOCKER_LINE = new RegExp(
  String.raw`^[ \t>]*(?:(?:[-*+][ \t]+\[ \][ \t]+|(?:[-*+]|\d+[.)]|#{1,6})[ \t]+))?` +
    String.raw`(?:(?:\*\*|__)[ \t]*)?(?:blocked (?:by|on)|depends on|wait(?:s|ing) on|builds on|` +
    String.raw`needs)(?![a-z])(.*)$`,
  `gim`,
)

/**
 * The references a blocker line's object starts with: a list of them joined by spaces, commas,
 * colons, bold marks, "and" or "or". The first other word, a sentence end or a parenthesis ends
 * it, so `Depends on #12. Also see #13` names only #12 and `Blocked by: nothing (was #12)` none.
 * The separators are taken whole and never given back (a lookahead and its backreference), since
 * `_`, "and" and "or" also fit a name: the old pattern tried every split of a run of `_`, and a
 * body of such runs took seconds.
 */
const OBJECT_REFS = new RegExp(
  String.raw`^(?:(?=((?:[\s,:*_&]|\b(?:and|or)\b)*))\1${REF})+`,
  `i`,
)

/** The longest object read from one blocker line; a list of references is never longer. */
const OBJECT_MAX = 1000

/**
 * `text` with each fenced code block (``` or ~~~, closed by a fence of the same mark at least as
 * long, or by the end) blanked to empty lines, so neither a blocker line nor a "Needs first:"
 * paragraph is read from code, and a paragraph never runs across a fence.
 */
function unfenced(text: string): string {
  let fence = ``
  return text.split(`\n`).map((line) => {
    const mark = /^[ \t>]*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? `` : mark
      return ``
    }
    return fence ? `` : line
  }).join(`\n`)
}

/**
 * An HTML comment, closed by the first `-->` or, unclosed, by the end of the text, as GitHub hides
 * the rest of a body after an unclosed `<!--`. Every match succeeds once it starts and the next
 * search resumes after it, so a text full of `<!--` is read in linear time.
 */
const HTML_COMMENT = /<!--[\s\S]*?(?:-->|$)/g

/** A line of indented code: four spaces or a tab, after up to three spaces. */
const INDENTED = /^(?: {4}| {0,3}\t)/

/** A line with nothing but spaces and tabs. */
const BLANK = /^[ \t]*$/

/**
 * `text` with what GitHub does not show blanked, its lines kept: fenced code ({@link unfenced}),
 * then HTML comments ({@link HTML_COMMENT}), then indented code. Indented code is a run of
 * {@link INDENTED} lines that starts after a blank line or at the text's start, as CommonMark reads
 * it outside a list; blank lines inside the run do not end it. Inside a list the same indent
 * continues an item and shows, but is skipped here all the same.
 */
export function visible(text: string): string {
  let code = false
  let blank = true
  return unfenced(text)
    .replace(HTML_COMMENT, (comment) => comment.replace(/[^\n]+/g, ``))
    .split(`\n`).map((line) => {
      if (BLANK.test(line)) {
        blank = true
        return line
      }
      code = INDENTED.test(line) && (code || blank)
      blank = false
      return code ? `` : line
    }).join(`\n`)
}

/** A split step's `Step of <ref>` or `Step 2 of <ref>` line; group 1 is the reference. */
const STEP_LINE = new RegExp(String.raw`^Step(?:[ \t]+\d+)? of[ \t]+(${REF})`, `gm`)

/**
 * The issues a later step's body names in `Step of <ref>` or `Step 2 of <ref>` lines, as
 * `owner/repo#n` (see {@link refsIn}; trailing text such as `(step 2 of 2).` is fine), outside
 * fenced code. `own` itself is left out.
 */
export function stepOf(body: string, own: string): string[] {
  const text = unfenced(body.slice(0, TEXT_MAX))
  const refs = [...text.matchAll(STEP_LINE)].flatMap(([, ref]) => refsIn(ref, own))
  return [...new Set(refs)].filter((ref) => ref !== own)
}

/** A comment as `gh issue view --json comments` gives it. */
export interface Comment {
  author: { login: string } | null
  body: string
}

/**
 * The issues an issue's text says it waits on, as `owner/repo#n`: its "Needs first:" paragraph
 * and the references its blocker lines' objects start with, in the body and in the comments by
 * the owner (only the newest {@link COMMENTS_MAX}). Anyone else's comment is ignored, so an outsider
 * can never block or unblock work. Fenced code is skipped. `own` itself is left out.
 */
export function textBlockers(body: string, comments: readonly Comment[], own: string): string[] {
  const refs = ownerTexts(body, comments).flatMap((text) => [
    ...needsFirst(text, own),
    ...[...text.matchAll(BLOCKER_LINE)].flatMap(([, rest]) =>
      refsIn(OBJECT_REFS.exec(rest.slice(0, OBJECT_MAX))?.[0] ?? ``, own)
    ),
  ])
  return [...new Set(refs)].filter((ref) => ref !== own)
}

/**
 * The body and the owner's newest {@link COMMENTS_MAX} comments, each cut to {@link TEXT_MAX} and
 * without its fenced code: the texts an issue says what it waits on in.
 */
function ownerTexts(body: string, comments: readonly Comment[]): string[] {
  const owner = install().owner
  const owners = comments.filter((c) => c.author?.login === owner).slice(-COMMENTS_MAX)
  return [body, ...owners.map((c) => c.body)].map((text) => unfenced(text.slice(0, TEXT_MAX)))
}

/** How long after its last update the owner's open pull request still covers the issue it closes. */
export const PULL_HOLD_MS = 7 * 24 * 60 * 60 * 1000

/** Whether a pull request last updated at `updatedAt` still counts at `now` ({@link PULL_HOLD_MS}). */
export const pullFresh = (updatedAt: string, now: Date) =>
  now.getTime() - Date.parse(updatedAt) <= PULL_HOLD_MS

/** The marker a passed reviewer gate leaves in the owner's `<!-- agent -->` PR comment. */
export const GATE_PASSED = /<!-- gate-passed ([0-9a-f]{40}) -->/

/** How every {@link GATE_PASSED} marker starts; no read run may post a text that holds it. */
export const GATE_MARKER = `<!-- gate-passed`

/**
 * A line or sentence start that says an issue was replaced by another issue (`Superseded by`,
 * `Replaced by`, `Duplicate of`, `Moved to`), after an optional quote, list marker and bold mark.
 * Group 1 is the replacement issue reference ({@link REF}). Every quantifier sits on its own
 * character class, so untrusted text is scanned in linear time.
 */
const REPLACED_BY = new RegExp(
  String.raw`(?:^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?|[.!?][ \t]+)(?:\*\*|__)?` +
    String.raw`(?:superseded by|replaced by|duplicate of|moved to)` +
    String.raw`(?:(?:\*\*|__)?[ \t]*:(?:\*\*|__)?[ \t]*|(?:\*\*|__)?[ \t]+)(?:\*\*|__)?(${REF})`,
  `gim`,
)

/**
 * The issue that replaces `own` (`owner/repo#n`), as the owner's newest {@link COMMENTS_MAX}
 * comments say (newest first, each cut to {@link TEXT_MAX} and stripped by {@link visible}), or
 * `null`. Anyone else's comment, self-references, pull request URLs and mid-sentence mentions are
 * ignored.
 */
export function replacedBy(comments: readonly Comment[], own: string): string | null {
  const owner = install().owner
  const owners = comments.filter((c) => c.author?.login === owner).slice(-COMMENTS_MAX)
  for (let i = owners.length - 1; i >= 0; i--) {
    const matches = [...visible(owners[i].body.slice(0, TEXT_MAX)).matchAll(REPLACED_BY)]
    for (let j = matches.length - 1; j >= 0; j--) {
      const ref = refsIn(matches[j][1], own)[0]
      if (ref && ref !== own) return ref
    }
  }
  return null
}
