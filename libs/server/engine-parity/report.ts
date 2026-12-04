/**
 * The report section of the parity report (docs/engine-parity.md, "Report"): each daily report the
 * old engine wrote in one UTC day against the text the new engine's `digestText` gives for the same
 * window, read from the mirror as it was at the old report's time. Pure: the texts come in, the
 * section goes out.
 *
 * @module
 */

import { OUTCOME_WORDS, OUTCOMES } from "@server/engine-report/outcomes.ts"

/** The parts a report's text is split into. */
export type DigestPart =
  | `since`
  | `achievements`
  | `spend`
  | `failures`
  | `waiting`
  | `obstacles`
  | `bottlenecks`
  | `loop`
  | `runs`

/** The header lines that start a part, each on its own line, as both engines write them. */
const HEADERS = new Map<string, DigestPart>([
  [`Achievements`, `achievements`],
  [`Failures`, `failures`],
  [`Waiting`, `waiting`],
  [`Obstacles`, `obstacles`],
  [`Bottlenecks`, `bottlenecks`],
  [`Runs`, `runs`],
])

/** One old report and what the new engine reads for its window. */
export interface DigestPair {
  /** When the old engine wrote it: the end of its window. */
  at: Date
  since: Date
  old: string
  /** `digestText` of the mirror's facts from `since` to `at`, without obstacles. */
  new: string
  /** Issues whose queue row was updated at or after `at`: read now, not as they were then. */
  changed: string[]
}

/** What the section is built from. */
export interface DigestInputs {
  day: string
  /** `false` when the old engine's file has no `digests` table. */
  table: boolean
  /** The old reports written in the day, in `at` order. */
  digests: DigestPair[]
}

/** One line only one side's text has. */
export interface DigestLine {
  section: DigestPart
  only: `old` | `new`
  text: string
  explained: boolean
  /** Why, in plain words. */
  cause: string
}

/** One old report, compared. */
export interface DigestCompare {
  at: string
  since: string
  /** Lines both texts have. */
  matched: number
  explained: number
  unexplained: number
  lines: DigestLine[]
}

/** The day's daily reports, both sides. */
export interface ReportSection {
  /** Clean when the old engine wrote a report that day and every difference is explained. */
  clean: boolean
  /** Why nothing was compared, else `null`. */
  note: string | null
  explained: number
  unexplained: number
  digests: DigestCompare[]
}

/** A run block's head, or an achievement's: a `- ` line with its indented followers. */
interface Block {
  head: string
  running: boolean
  /** The run's id, from the first `run <id> wrote` of the block; `null` when none. */
  runId: string | null
  /** The head without its `(status)` and `$cost`: the run's name and issue. */
  name: string
  side: `old` | `new`
}

/** One non-blank line of a text, with where it sits. */
interface Entry {
  section: DigestPart
  text: string
  block: Block | null
  side: `old` | `new`
}

const ISSUE = /[\w.-]+\/[\w.-]+#\d+/
const RUN_ID = /\brun ([0-9a-f-]{36}) wrote /
/** A `Spend:` line; with no group limit the new engine writes no " of $0" budget. */
const SPEND = /^Spend: (\S+) today(?: of (\S+))?, (\S+) in the window, at API prices\.$/
/** The budget of a {@link SPEND} match: no budget is the old engine's `$0`. */
const budget = (match: RegExpExecArray) => match[2] ?? `$0`
const GOAL = /^Merged issues per \$100, /
const LESSON = /^- [\w.-]+ \(\d+ open/
const ACHIEVEMENT = /^- ([\w.-]+\/[\w.-]+#\d+) /
/** The lines under the first one that count how the window's runs had ended when read. */
const COUNT_LINES = [`Outcomes: `, `Follow-up runs: `, `Deadline: `] as const
/** A count as both engines print it: anything longer is no count, so its line cannot be read. */
const COUNT = String.raw`(0|[1-9]\d{0,8})`
const OUTCOME_COUNTS = new RegExp(
  `^Outcomes: ${OUTCOMES.map((key) => `${COUNT} ${OUTCOME_WORDS[key]}`).join(`, `)}$`,
)
const DEADLINE_RUNS = new RegExp(
  String.raw`^Deadline: ${COUNT} lead (runs?) ended at their deadline, (\$(?:\d+\.\d\d|\?))$`,
)
const FOLLOW_UP_GROUP = new RegExp(
  String.raw`^(.+) ${COUNT} \((\$\d+\.\d\d)(?:, median wait ${COUNT} min)?\)$`,
)

/**
 * `text` as entries, header lines dropped: the first line is `since`, a header starts its part, the
 * `Spend:`, goal and `Done:` lines are `spend` and the loop line is `loop` wherever they stand.
 * Indented lines belong to the `- ` line above them.
 */
function entries(text: string, side: Entry[`side`]): Entry[] {
  const out: Entry[] = []
  let section: DigestPart = `since`
  let block: Block | null = null
  for (const line of text.split(`\n`)) {
    if (line.trim() === ``) continue
    const header = HEADERS.get(line)
    if (header) {
      section = header
      block = null
      continue
    }
    if (line.startsWith(`  `)) {
      if (block && !block.runId) block.runId = RUN_ID.exec(line)?.[1] ?? null
      out.push({ section, text: line, block, side })
      continue
    }
    const part: DigestPart = line.startsWith(`Spend: `) || GOAL.test(line) ||
        line.startsWith(`Done: `)
      ? `spend`
      : line.startsWith(`The loop is `)
      ? `loop`
      : section
    block = line.startsWith(`- `)
      ? {
        head: line,
        running: part === `runs` && line.includes(` (running)`),
        runId: null,
        name: line.replace(/ \((\w+|handed to merge)\)/, ``).replace(/ \$(\d+\.\d\d|\?)$/, ``),
        side,
      }
      : null
    out.push({ section: part, text: line, block, side })
  }
  return out
}

/**
 * The entries of each side no entry of the other side matches: a multiset of exact lines per
 * part, order ignored, so a line one side has twice and the other once is one unmatched line.
 */
function unmatched(old: Entry[], now: Entry[]): { left: Entry[]; matched: number } {
  const key = (entry: Entry) => `${entry.section}\n${entry.text}`
  const waiting = new Map<string, Entry[]>()
  for (const entry of old) {
    const list = waiting.get(key(entry))
    if (list) list.push(entry)
    else waiting.set(key(entry), [entry])
  }
  const left: Entry[] = []
  let matched = 0
  // A cursor per key, so each match is O(1) whatever the duplicates.
  const used = new Map<string, number>()
  for (const entry of now) {
    const list = waiting.get(key(entry))
    const taken = used.get(key(entry)) ?? 0
    if (list && taken < list.length) {
      used.set(key(entry), taken + 1)
      matched++
    } else left.push(entry)
  }
  for (const [k, list] of waiting) left.push(...list.slice(used.get(k) ?? 0))
  return { left, matched }
}

const explained = (cause: string) => ({ explained: true, cause })
const unexplained = (cause: string) => ({ explained: false, cause })

/** Why the two sides' `Spend:` lines differ, when both have one and neither matched. */
function spendCause(old: string, now: string, running: boolean) {
  const [a, b] = [SPEND.exec(old), SPEND.exec(now)]
  if (!a || !b || budget(a) !== budget(b)) {
    return unexplained(`the spend lines differ in more than amounts`)
  }
  if (a[3] === b[3]) return explained(`today's spend is read as it is now`)
  return running
    ? explained(`today's spend is read now, and a run was running, so its cost grew`)
    : unexplained(`the window's spend differs and no run was running`)
}

/** One count that differs or not between the two sides. */
interface CountMove {
  what: string
  old: number
  now: number
}

/**
 * Explained when `runs` running runs can account for every move. With no count moved, only a cost
 * that really differs (`costMoved`) is theirs: any other difference is the line's own.
 */
function movesCause(moves: CountMove[], runs: number, costMoved: boolean) {
  const running = `${runs} running run${runs === 1 ? `` : `s`}`
  const far = moves.find((move) => Math.abs(move.old - move.now) > runs)
  if (far) {
    return unexplained(
      `${far.what} went from ${far.old} to ${far.now}, more than ${running} can account for`,
    )
  }
  const moved = moves.filter((move) => move.old !== move.now)
  if (moved.length === 0) {
    return costMoved
      ? explained(`only the cost differs, and ${running} kept adding to it`)
      : unexplained(`the lines differ in neither a count nor a cost`)
  }
  const list = moved.map((move) => `${move.what} went from ${move.old} to ${move.now}`).join(`, `)
  return explained(`${list}, which ${running} can account for`)
}

function outcomesCause(old: string | undefined, now: string | undefined, runs: number) {
  const [a, b] = [OUTCOME_COUNTS.exec(old ?? ``), OUTCOME_COUNTS.exec(now ?? ``)]
  if (!a || !b) return unexplained(`the Outcomes lines cannot be compared`)
  const moves = OUTCOMES.map((key, i) => ({
    what: OUTCOME_WORDS[key],
    old: Number(a[i + 1]),
    now: Number(b[i + 1]),
  }))
  return movesCause(moves, runs, false)
}

/**
 * The runs and dollars of a `Deadline:` line, 0 runs for no line; `null` when it cannot be read,
 * as when its plural does not fit its count.
 */
function deadlineRuns(line: string | undefined) {
  if (line === undefined) return { count: 0, cost: null }
  const match = DEADLINE_RUNS.exec(line)
  if (!match || (match[1] === `1`) !== (match[2] === `run`)) return null
  return { count: Number(match[1]), cost: match[3] }
}

function deadlineCause(old: string | undefined, now: string | undefined, runs: number) {
  const [a, b] = [deadlineRuns(old), deadlineRuns(now)]
  if (a === null || b === null) return unexplained(`a Deadline line cannot be read`)
  const moves = [{ what: `the runs at their deadline`, old: a.count, now: b.count }]
  return movesCause(moves, runs, a.cost !== null && b.cost !== null && a.cost !== b.cost)
}

/** The groups of a `Follow-up runs:` line by cause, none for no line; `null` when unreadable. */
function followUpCounts(line: string | undefined) {
  const groups = new Map<string, { count: number; cost: string; wait: string | null }>()
  if (line === undefined) return groups
  for (const part of line.slice(`Follow-up runs: `.length).split(/(?<=\)), /)) {
    const match = FOLLOW_UP_GROUP.exec(part)
    if (!match || groups.has(match[1])) return null
    groups.set(match[1], { count: Number(match[2]), cost: match[3], wait: match[4] ?? null })
  }
  return groups
}

function followUpsCause(old: string | undefined, now: string | undefined, runs: number) {
  const [a, b] = [followUpCounts(old), followUpCounts(now)]
  if (!a || !b) return unexplained(`a Follow-up runs line cannot be read`)
  const causes = [...new Set([...a.keys(), ...b.keys()])]
  // A run's status changes neither a follow-up's cause nor its wait: only another run can move it.
  const waited = causes.find((cause) =>
    a.get(cause)?.count === b.get(cause)?.count && a.get(cause)?.wait !== b.get(cause)?.wait
  )
  if (waited !== undefined) {
    return unexplained(`the median wait of ${waited} differs at the same count of runs`)
  }
  const moves = causes.map((cause) => ({
    what: `${cause} follow-ups`,
    old: a.get(cause)?.count ?? 0,
    now: b.get(cause)?.count ?? 0,
  }))
  const costMoved = causes.some((c) => a.has(c) && b.has(c) && a.get(c)?.cost !== b.get(c)?.cost)
  return movesCause(moves, runs, costMoved)
}

/** Why one of {@link COUNT_LINES} differs, given each side's lines with that prefix. */
function countLineCause(
  prefix: typeof COUNT_LINES[number],
  old: string[],
  now: string[],
  runs: number,
) {
  if (runs === 0) return unexplained(`no run was running, so nothing can move this count`)
  if (old.length > 1 || now.length > 1) return unexplained(`one side has this line twice`)
  const cause = prefix === `Outcomes: `
    ? outcomesCause
    : prefix === `Deadline: `
    ? deadlineCause
    : followUpsCause
  return cause(old[0], now[0], runs)
}

/** One old report against the new text of its window. */
export function compareDigest(pair: DigestPair): DigestCompare {
  const old = entries(pair.old, `old`)
  const now = entries(pair.new, `new`)
  const { left, matched } = unmatched(old, now)
  const heads = (list: Entry[]) =>
    list.flatMap((e) => e.section === `runs` && e.block?.head === e.text ? [e.block] : [])
  const blocks = heads([...old, ...now]).filter((block) => block.running)
  // A running block is known by its run id.
  const runningIds = new Set(blocks.flatMap((block) => block.runId ? [block.runId] : []))
  // One without an id yet is known by its name and issue, and only when its head is unpaired: the
  // other side has no unmatched identical head. Its candidates are the other side's unpaired
  // blocks with that name and issue whose run id, if any, its own side does not show. They are
  // explained only when there are no more of them than such running blocks: past that, which one
  // is the running run cannot be told.
  const ids = (side: Entry[`side`]) =>
    new Set(heads(side === `old` ? old : now).flatMap((b) => b.runId ? [b.runId] : []))
  const shownIds = { old: ids(`old`), new: ids(`new`) }
  const otherSide = (side: Entry[`side`]) => side === `old` ? `new` : `old`
  const unpaired = heads(left)
  const group = (side: Entry[`side`], name: string) => `${side}\n${name}`
  const idless = new Map<string, number>()
  for (const r of unpaired.filter((b) => b.running && !b.runId)) {
    idless.set(group(r.side, r.name), (idless.get(group(r.side, r.name)) ?? 0) + 1)
  }
  const candidates = new Map<string, Block[]>()
  for (const b of unpaired) {
    const side = otherSide(b.side)
    const key = group(side, b.name)
    if (!idless.has(key) || (b.runId && shownIds[side].has(b.runId))) continue
    const list = candidates.get(key)
    if (list) list.push(b)
    else candidates.set(key, [b])
  }
  const sameRun = new Set(
    [...candidates].flatMap(([key, list]) => list.length <= (idless.get(key) ?? 0) ? list : []),
  )
  const running = blocks.length > 0
  // The distinct running runs. One shown with its id on one side and without it on the other is
  // one run, so a name that has an id adds none.
  const namesWithId = new Set(blocks.flatMap((block) => block.runId ? [block.name] : []))
  const idlessNames = blocks.filter((block) => !block.runId && !namesWithId.has(block.name))
  const runningRuns = runningIds.size + new Set(idlessNames.map((block) => block.name)).size
  const sideLines = (list: Entry[], prefix: string) =>
    list.flatMap((e) => e.section === `since` && e.text.startsWith(prefix) ? [e.text] : [])
  const countCauses = new Map(COUNT_LINES.map((prefix) => [
    prefix,
    countLineCause(prefix, sideLines(old, prefix), sideLines(now, prefix), runningRuns),
  ]))
  const changed = new Set(pair.changed)
  // The first unmatched line of each side that passes `test`, read once rather than per line.
  const firstOf = (test: (text: string) => boolean) => {
    const find = (side: Entry[`side`]) =>
      left.find((e) => e.side === side && e.section === `spend` && test(e.text))
    return { old: find(`old`), new: find(`new`) }
  }
  const spends = firstOf((t) => t.startsWith(`Spend: `))
  const goals = firstOf((t) => GOAL.test(t))

  const why = (entry: Entry) => {
    const { section, text, block, side } = entry
    if (section === `obstacles` && side === `old`) {
      return explained(`the new side reads no open p1-tooling issues from gh`)
    }
    const countLine = COUNT_LINES.find((prefix) => text.startsWith(prefix))
    if (section === `since` && countLine) return countCauses.get(countLine)!
    if (section === `runs` && block) {
      const wasRunning = block.running || runningIds.has(block.runId ?? ``) || sameRun.has(block)
      if (wasRunning) return explained(`its run was running at one of the reads`)
    }
    if (section === `spend` && text.startsWith(`Spend: `)) {
      const partner = spends[otherSide(side)]
      if (partner) {
        return side === `old`
          ? spendCause(text, partner.text, running)
          : spendCause(partner.text, text, running)
      }
    }
    if (section === `spend` && GOAL.test(text)) {
      const partner = goals[otherSide(side)]
      const shape = (t: string) => t.replace(/\d+(\.\d+)?|–/g, `#`)
      if (partner && running && shape(partner.text) === shape(text)) {
        return explained(`a run was running, so the window's spend grew`)
      }
    }
    const issue = section === `waiting` || section === `failures`
      ? ISSUE.exec(text.split(`: `)[0])?.[0]
      : section === `achievements`
      ? ACHIEVEMENT.exec(block?.head ?? ``)?.[1]
      : undefined
    if (issue && changed.has(issue)) {
      return explained(`its queue row changed after the old report was written`)
    }
    if (section === `bottlenecks` && LESSON.test(text)) {
      return explained(`open lessons are read as they are now`)
    }
    if (section === `loop`) return explained(`the paused flag is read as it is now`)
    return unexplained(`the ${side === `old` ? `new` : `old`} report has no such line`)
  }

  const lines = left.map((entry): DigestLine => ({
    section: entry.section,
    only: entry.side,
    text: entry.text,
    ...why(entry),
  }))
  const bad = lines.filter((line) => !line.explained).length
  return {
    at: pair.at.toISOString(),
    since: pair.since.toISOString(),
    matched,
    explained: lines.length - bad,
    unexplained: bad,
    lines,
  }
}

/** The report section for `inputs.day`. */
export function reportSection(inputs: DigestInputs): ReportSection {
  const digests = inputs.digests.map(compareDigest)
  const unexplainedCount = digests.reduce((sum, d) => sum + d.unexplained, 0)
  const note = !inputs.table
    ? `the old engine's file has no digests table`
    : digests.length === 0
    ? `the old engine wrote no daily report on ${inputs.day} (UTC)`
    : null
  return {
    // A day without an old report proves nothing.
    clean: digests.length > 0 && unexplainedCount === 0,
    note,
    explained: digests.reduce((sum, d) => sum + d.explained, 0),
    unexplained: unexplainedCount,
    digests,
  }
}
