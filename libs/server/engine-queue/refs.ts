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

/** One part of a version: no leading zero, at most nine digits. */
const VERSION_PART = String.raw`(?:0|[1-9]\d{0,8})`

/**
 * A JSR version a run may wait for, `jsr:@scope/name@1.2.3`: groups 1 to 3 are the scope, the
 * name and the exact semver version (a pre-release allowed, no range, no build metadata).
 */
export const JSR_REF = new RegExp(
  String.raw`^jsr:@([a-z0-9][a-z0-9-]{0,39})/([a-z0-9][a-z0-9-]{0,63})@` +
    String.raw`(${VERSION_PART}\.${VERSION_PART}\.${VERSION_PART}` +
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
 * What a waiting run's `waits_on` may name, in its order: the issues {@link issueRefs} keeps and
 * the JSR versions {@link JSR_REF} matches. Anything else is dropped, a start date too.
 */
export function waitRefs(raw: unknown, own: string): string[] {
  if (!Array.isArray(raw)) return []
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

/** The `waits_on` entry for {@link PIPELINES_REF}. */
export const pipelinesEntry = (repo: string, event: string, count: number, after: number): string =>
  `pipelines ${repo} ${event} ${count} after ${after}`

/** Why an item wakes on the {@link PIPELINES_REF} entry `ref`, in the old engine's words. */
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
 * paragraph is read from code, and a paragraph never runs across a fence. `blank` answers what a
 * line of code becomes.
 */
function unfenced(text: string, blank: (line: string) => string = () => ``): string {
  let fence = ``
  return text.split(`\n`).map((line) => {
    const mark = /^[ \t>]*(`{3,}|~{3,})/.exec(line)?.[1]
    if (mark && (!fence || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence ? `` : mark
      return blank(line)
    }
    return fence ? blank(line) : line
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
 * passed through `read`, by default blanking its fenced code: the texts an issue says what it waits
 * on in.
 */
function ownerTexts(body: string, comments: readonly Comment[], read = unfenced): string[] {
  const owner = install().owner
  const owners = comments.filter((c) => c.author?.login === owner).slice(-COMMENTS_MAX)
  return [body, ...owners.map((c) => c.body)].map((text) => read(text.slice(0, TEXT_MAX)))
}

/** The most refs an issue's text names that the start check reads; the rest are not read. */
export const NAMED_REFS_MAX = 20

/** A pull request URL: group 1 the repository, group 2 the number. */
const PULL_URL = /(?:https?:\/\/)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g

/**
 * Every issue or pull request an issue's text names anywhere, as `owner/repo#n` (see
 * {@link refsIn}; pull request URLs too), in text order, once each and at most
 * {@link NAMED_REFS_MAX}: read in the same texts as {@link textBlockers}. `own` is left out.
 */
export function namedRefs(body: string, comments: readonly Comment[], own: string): string[] {
  const refs = ownerTexts(body, comments).flatMap((text) =>
    refsIn(text.replace(PULL_URL, ` $1#$2`), own)
  )
  return [...new Set(refs)].filter((ref) => ref !== own).slice(0, NAMED_REFS_MAX)
}

/**
 * The words that declare a wait: a base ("based on", "stacked") or a blocker ("blocked by",
 * "needs", "merge after"). "needs to" and "blocked by it" or "by this" (no "PR" after it)
 * declare nothing.
 */
const WAIT_WORDS = String.raw`(?<![a-z])(?:base|based on|stacked|on top of|builds? on|built on|` +
  String.raw`depends on|branch(?:ed)? from|blocked (?:by|on)` +
  String.raw`(?![\s*_]+(?:this(?! (?:pr|pull request)\b)|it)(?![a-z]))|` +
  String.raw`wait(?:s|ing)? on|needs(?![ \t]+to(?![a-z]))|(?:start|land|merge)s? after)(?![a-z])`

/** The first {@link WAIT_WORDS} of a line. */
const WAIT_PHRASE = new RegExp(WAIT_WORDS, `i`)

/** A line that ends with {@link WAIT_WORDS}: only marks, or "PR" or "pull request", follow them. */
const WAIT_OPEN = new RegExp(
  String.raw`${WAIT_WORDS}[^a-z0-9#]*(?:(?:prs?|pull requests?)(?![a-z])[^a-z0-9#]*)?$`,
  `i`,
)

/** One ref of {@link AFTER_MERGED}'s list, after "PR(s)", "pull request(s)" or nothing. */
const LISTED_REF = String.raw`(?:(?:prs?|pull requests?)[ \t]+)?${REF}`

/**
 * "after #8 lands", "once #8 is merged", "until #7 and #8 merge": group 1 is the refs, joined by
 * commas or "and". The verb is in the present, so `Broke after #8 landed` is no wait. Each further
 * ref needs a comma or "and", so one list is split only one way: linear.
 */
const AFTER_MERGED = new RegExp(
  String.raw`(?<![a-z])(?:after|once|until)[ \t]+(${LISTED_REF}` +
    String.raw`(?:(?:[ \t]*,[ \t]*(?:and[ \t]+)?|[ \t]+and[ \t]+)${LISTED_REF})*)` +
    String.raw`[ \t]+(?:lands?|merges?|(?:is|are) merged|(?:has|have) (?:merged|landed))(?![a-z])`,
  `gi`,
)

/**
 * The issues and pull requests an issue's text says it waits on or builds on, such as `Base PR: #8`
 * or `Blocked by PR #8`, in the texts {@link namedRefs} reads: each ref after the first
 * {@link WAIT_PHRASE} of its line; each ref of the next block, up to its blank line, when the words
 * end their line ({@link WAIT_OPEN}) or a colon ends it; each ref of an {@link AFTER_MERGED} list;
 * and a "Needs first:" paragraph's pull request URLs too. One pass over the lines, so linear.
 */
export function declaredWaits(body: string, comments: readonly Comment[], own: string): string[] {
  return ownerTexts(body, comments).flatMap((raw) => {
    const text = raw.replace(PULL_URL, ` $1#$2`)
    // `open`: the block after a phrase has not started yet; `block`: inside it.
    let open = false
    let block = false
    const waits = text.split(`\n`).flatMap((line) => {
      // `trim`, not `BLANK`: a body's lines may end with `\r`.
      if (!line.trim()) {
        block = false
        return []
      }
      block ||= open
      const phrase = WAIT_PHRASE.exec(line)
      const rest = block ? line : phrase ? line.slice(phrase.index + phrase[0].length) : ``
      open = WAIT_OPEN.test(line) || (!!phrase && /:[\s*_]*$/.test(line))
      const after = [...line.matchAll(AFTER_MERGED)].flatMap(([, refs]) => refsIn(refs, own))
      return [...refsIn(rest, own), ...after]
    })
    return [...needsFirst(text, own), ...waits]
  })
}

/** A line that says which pull requests an item shares no work with; group 1 is the object. */
const INDEPENDENT_LINE = new RegExp(
  String.raw`^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:(?:\*\*|__)[ \t]*)?` +
    String.raw`independent of(?![a-z])(.*)$`,
  `gim`,
)

/**
 * The pull requests (or issues) the body or the owner's comments say the item is independent of, as
 * `owner/repo#n`, pull request URLs too: those an {@link INDEPENDENT_LINE} lists with only full
 * stops, `*`, `_` or spaces after them, so a question or a condition says nothing. Only what GitHub
 * shows counts ({@link visible}).
 */
export function independentOf(body: string, comments: readonly Comment[], own: string): string[] {
  return ownerTexts(body, comments, visible).flatMap((text) =>
    [...text.replace(PULL_URL, ` $1#$2`).matchAll(INDEPENDENT_LINE)].flatMap(([, rest]) => {
      const refs = OBJECT_REFS.exec(rest.slice(0, OBJECT_MAX))?.[0] ?? ``
      return /[^\s.*_]/.test(rest.slice(refs.length)) ? [] : refsIn(refs, own)
    })
  )
}

/** A test file's path: a `.test.` or `.spec.` part, or `_test`, before its extension. */
const TEST_FILE = /(?:\.(?:test|spec)|_test)\.[^./]+$/

/**
 * An Evidence block's start, `<details>` whose first content is `<summary>Evidence</summary>`, at a
 * line's start so that a sentence quoting it starts none; or any `</details>`. Every `\s*` is
 * followed by a mandatory token, so the search is linear.
 */
const EVIDENCE_TAG = new RegExp(
  String.raw`^ {0,3}(?:>[ \t]*)*(?:(?:[-*+]|\d+[.)])[ \t]+)?<details(?:\s[^<>]*)?>\s*<summary>\s*` +
    String.raw`(?:(?:\*\*|__|<b>)\s*)?evidence\s*(?:(?:\*\*|__|</b>)\s*)?</summary>|</details>`,
  `gim`,
)

/** A heading's line, trimmed at its end: 1 and 2 are a `#` heading's marks and text, 3 an underline. */
const HEADING = /^ {0,3}(?:(#{1,6})(?:[ \t](.*))?|(=+|-+))$/

/** The text of an Evidence section's heading. */
const EVIDENCE_HEADING = /^[ \t]*evidence[ \t]*(?::[ \t]*)?$/i

/**
 * `raw` without its Evidence sections: each closed {@link EVIDENCE_TAG} block, and each heading
 * `Evidence` up to the next heading of its level or higher, or the end. A tag or heading in fenced
 * code or an HTML comment counts as none.
 */
function outsideEvidence(raw: string): string {
  // A lone carriage return ends a line in Markdown too.
  const text = raw.replace(/\r(?!\n)/g, `\n`)
  const spaces = (hidden: string) => hidden.replace(/[^\n]/g, ` `)
  // As long as `text`, so a position in one is the same place in the other.
  const shown = unfenced(text, spaces).replace(HTML_COMMENT, spaces)
  const cuts: [number, number][] = []
  let block: number | null = null
  for (const match of shown.matchAll(EVIDENCE_TAG)) {
    if (match[0].toLowerCase() !== `</details>`) block ??= match.index
    else if (block !== null) {
      cuts.push([block, match.index])
      block = null
    }
  }
  let section: { from: number; level: number } | null = null
  // Where the paragraph above the line starts: an underline makes all of it a heading.
  let paragraph: number | null = null
  let next = 0
  for (const line of shown.split(`\n`)) {
    const start = next
    next += line.length + 1
    const [, marks, title = ``, underline] = HEADING.exec(line.trimEnd()) ?? []
    const from: number | null = marks ? start : underline ? paragraph : null
    if (from === null) {
      paragraph = line.trim() && !underline ? paragraph ?? start : null
      continue
    }
    paragraph = null
    const level: number = marks?.length ?? (underline[0] === `=` ? 1 : 2)
    if (section && level <= section.level) {
      cuts.push([section.from, from])
      section = null
    }
    if (marks && EVIDENCE_HEADING.test(title)) section ??= { from, level }
  }
  if (section) cuts.push([section.from, text.length])
  let out = ``
  let at = 0
  for (const [from, to] of cuts.sort((a, b) => a[0] - b[0])) {
    if (to <= at) continue
    out += `${text.slice(at, Math.max(at, from))}\n`
    at = to
  }
  return out + text.slice(at)
}

/**
 * Whether the body or the owner's comments, fenced code included (a pasted log names files), name
 * one of `paths`, by its full path or its file name as a whole token: `tick.ts:360` and
 * `a/tick.ts` name `libs/x/tick.ts`, `mytick.ts` and `tick.ts.snap` do not. A full path holds the
 * file name after a `/`, so the name is all it looks for. A test file ({@link TEST_FILE}) counts
 * only when named outside an Evidence section ({@link outsideEvidence}): a report cites the failing
 * test there, while a source file cited there is usually the one to change.
 */
export function namesFile(
  body: string,
  comments: readonly Comment[],
  paths: readonly string[],
): boolean {
  const named = (files: string[], read: (text: string) => string) => {
    if (files.length === 0) return false
    const names = files.map((path) => RegExp.escape(path.slice(path.lastIndexOf(`/`) + 1)))
    const pattern = new RegExp(String.raw`(?<![\w$+@~-]|\w\.)(?:${names.join(`|`)})(?!\.?[\w-])`)
    return ownerTexts(body, comments, read).some((text) => pattern.test(text))
  }
  return named(paths.filter((path) => !TEST_FILE.test(path)), (text) => text) ||
    named(paths.filter((path) => TEST_FILE.test(path)), outsideEvidence)
}

/** A pull request an issue names, as `GitHub.namedPulls` reads it. */
export interface NamedPull {
  /** `OPEN`, `MERGED` or `CLOSED`. */
  state: string
  /** Its author's login; `null` for a deleted account. */
  author: string | null
  updatedAt: string
  /** The issues it closes, as `owner/repo#n`. */
  closes: string[]
  /** The paths it changes; `null` when GitHub gave no list or there are more than 100. */
  files: string[] | null
}

/** How long after its last update the owner's open pull request still holds an issue naming it. */
export const PULL_HOLD_MS = 7 * 24 * 60 * 60 * 1000

/** Whether a pull request last updated at `updatedAt` still holds at `now` ({@link PULL_HOLD_MS}). */
export const pullFresh = (updatedAt: string, now: Date) =>
  now.getTime() - Date.parse(updatedAt) <= PULL_HOLD_MS

/**
 * The pull requests of `pulls` that `own` waits on, sorted: each one open, by the installation's
 * owner, updated within {@link PULL_HOLD_MS} before `now`, and closing no issue that `canon` maps
 * to `own` (that one is a claim on `own`, not a base). A merged, closed, outsider's or stale pull
 * request never holds it. `cyclicPulls` (`pull-cycles.ts`) then releases the ones whose closed
 * issue waits on `own`.
 */
export function pullHolds(
  pulls: ReadonlyMap<string, NamedPull>,
  own: string,
  now: Date,
  canon: (ref: string) => string,
): string[] {
  const owner = install().owner
  return [...pulls].filter(([, pull]) =>
    pull.state === `OPEN` && pull.author === owner &&
    pullFresh(pull.updatedAt, now) &&
    !pull.closes.some((ref) => canon(ref).toLowerCase() === own.toLowerCase())
  ).map(([ref]) => ref).sort()
}

/** The marker a passed reviewer gate leaves in the owner's `<!-- agent -->` PR comment. */
export const GATE_PASSED = /<!-- gate-passed ([0-9a-f]{40}) -->/

/** How every {@link GATE_PASSED} marker starts; no read run may post a text that holds it. */
export const GATE_MARKER = `<!-- gate-passed`
