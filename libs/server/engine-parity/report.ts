/**
 * The report section of the parity report (docs/engine-parity.md, "Report"): each daily report the
 * old engine wrote in one UTC day against the text the new engine's `digestText` gives for the same
 * window, read from the mirror as it was at the old report's time. Pure: the texts come in, the
 * section goes out.
 *
 * @module
 */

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
const SPEND = /^Spend: (\S+) today of (\S+), (\S+) in the window, at API prices\.$/
const GOAL = /^Merged issues per \$100, /
const LESSON = /^- [\w.-]+ \(\d+ open/
const ACHIEVEMENT = /^- ([\w.-]+\/[\w.-]+#\d+) /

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
        name: line.replace(/ \(\w+\)/, ``).replace(/ \$(\d+\.\d\d|\?)$/, ``),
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
  if (!a || !b || a[2] !== b[2]) return unexplained(`the spend lines differ in more than amounts`)
  if (a[3] === b[3]) return explained(`today's spend is read as it is now`)
  return running
    ? explained(`today's spend is read now, and a run was running, so its cost grew`)
    : unexplained(`the window's spend differs and no run was running`)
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
