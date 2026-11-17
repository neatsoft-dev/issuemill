/**
 * The pushes section of the parity report (docs/engine-parity.md, "Pushes"): the pushes the old
 * engine sent in one UTC day against those the new engine would have sent from the same facts,
 * built with the new engine's own push builders. Pure: what was read comes in, the section goes out.
 *
 * @module
 */
import { askPush } from "@server/engine-asks/ask.ts"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { GOOD_PER_DAY, HELD_BACK, PushKind } from "@server/engine-pushes/push.ts"
import { dayEnd, dayStart } from "@server/engine-queue/shadow-report.ts"
import { DIGEST_TITLE } from "@server/engine-report/cli.ts"
import { answerPushes, overTitle, type PushedRun } from "@server/engine-runs/pushes.ts"

/** How far past a window edge each side is read, so a push just across it can be its partner. */
export const EDGE_MS = 10 * 60_000

/** When the old engine's daily report goes out: its unit runs at 09:00 engine time, 02:00 UTC. */
export const DIGEST_UTC = `02:00`

/** The old engine's names of the push kinds, as `engine_pushes.kind` holds them. */
export const KIND_NAMES: Record<PushKind, string> = {
  [PushKind.Urgent]: `urgent`,
  [PushKind.Good]: `good`,
  [PushKind.Ask]: `ask`,
  [PushKind.Digest]: `digest`,
}

/** One push the old engine sent: an `engine_pushes` row, with its run's name when it names one. */
export interface OldPush {
  at: Date
  kind: string
  title: string
  runId: string | null
  runName: string | null
}

/** An `engine_runs` row that ended, as far as its pushes read it. */
export interface EndedRun extends PushedRun {
  endedAt: Date
}

/** An `over100` event of a run. */
export interface OverEvent {
  at: Date
  runId: string
  runName: string
}

/** A `decision` ask. */
export interface DecisionAsk {
  at: Date
  project: string
  runId: string | null
}

/**
 * What the section is built from. Each list runs from {@link EDGE_MS} before the day to
 * {@link EDGE_MS} after it; `old` and `runs` from the start of the engine day holding that first
 * instant, so the good-news caps count from the engine day's start.
 */
export interface PushInputs {
  day: string
  old: OldPush[]
  runs: EndedRun[]
  over: OverEvent[]
  asks: DecisionAsk[]
}

/** One push only one side has. */
export interface PushLine {
  at: string
  only: `old` | `new`
  kind: string
  title: string
  runId: string | null
  explained: boolean
  /** Why, in plain words. */
  cause: string
}

/** One kind's pushes in the day on each side. */
export interface PushCount {
  kind: string
  old: number
  new: number
}

/** The pushes of the day, both sides. */
export interface PushesSection {
  /** Clean when every difference is explained. */
  clean: boolean
  kinds: PushCount[]
  /** Pushes both sides have. */
  matched: number
  /** Of those, old pushes whose text the secret scan held back. */
  heldBack: number
  explained: number
  unexplained: number
  lines: PushLine[]
}

/** One push of either side, in or near the window. */
interface Item {
  at: Date
  kind: string
  title: string
  runId: string | null
  runName: string | null
  side: `old` | `new`
  inside: boolean
  used: boolean
}

/** Rules of the old engine the new one does not have yet, by the titles they send. */
const MISSING_RULES: [RegExp, string][] = [
  [/^Background lead paused$/, `pause after failed ticks`],
  [/: nothing the lead can start$/, `idle-project hold`],
  [/^Background lead: nothing to start$/, `empty-queue`],
  [/^Milestone done: /, `milestone-done`],
  [/: milestone ".*" stuck on /, `milestone-stuck`],
  [/^Background lead: gh failed in /, `gh-failure`],
]

const key = (item: Item) => `${item.kind}\n${item.title}`
const engineDay = (at: Date) => localDayBounds(at).start.getTime()

/**
 * The pushes the new engine would have sent: each ended run's answer pushes, good news capped at
 * {@link GOOD_PER_DAY} per engine day in `endedAt` order; each over-$100 event's warning; each
 * decision ask's push; and the day's digest.
 */
function wouldSend(inputs: PushInputs): Omit<Item, `inside` | `used`>[] {
  const good = new Map<number, number>()
  const runs = [...inputs.runs].sort((a, b) =>
    a.endedAt.getTime() - b.endedAt.getTime() || a.id.localeCompare(b.id)
  )
  const out: Omit<Item, `inside` | `used`>[] = []
  for (const run of runs) {
    for (const push of answerPushes(run)) {
      if (push.kind === PushKind.Good) {
        const sent = good.get(engineDay(run.endedAt)) ?? 0
        if (sent >= GOOD_PER_DAY) continue
        good.set(engineDay(run.endedAt), sent + 1)
      }
      const kind = KIND_NAMES[push.kind]
      out.push({
        at: run.endedAt,
        kind,
        title: push.title,
        runId: run.id,
        runName: run.name,
        side: `new`,
      })
    }
  }
  for (const event of inputs.over) {
    const kind = KIND_NAMES[PushKind.Urgent]
    const title = overTitle(event.runName)
    out.push({ at: event.at, kind, title, runId: event.runId, runName: event.runName, side: `new` })
  }
  for (const ask of inputs.asks) {
    const push = askPush(ask.project, ``, ``)
    out.push({
      at: ask.at,
      kind: KIND_NAMES[push.kind],
      title: push.title,
      runId: ask.runId,
      runName: null,
      side: `new`,
    })
  }
  out.push({
    at: new Date(`${inputs.day}T${DIGEST_UTC}:00.000Z`),
    kind: KIND_NAMES[PushKind.Digest],
    title: DIGEST_TITLE,
    runId: null,
    runName: null,
    side: `new`,
  })
  return out
}

/** Whether `title` is one the new engine's rules send, for a run named `name`. */
function ruleTitle(title: string, name: string | null): boolean {
  if (title === DIGEST_TITLE || title.endsWith(askPush(``, ``, ``).title)) return true
  if (name === null) return false
  const all = { alert: `-`, injection: `-`, good_news: `-` }
  const run = { id: ``, name, costMicros: null, result: all }
  return [...answerPushes(run).map((push) => push.title), overTitle(name)].includes(title)
}

/**
 * Why `item` has no partner: explained when its partner lies just across the window's edge, when
 * it is a run's own push, or when it is good news the old engine's cap held back; unexplained
 * otherwise, naming the old rule the new engine lacks when there is one.
 */
function explain(item: Item, from: number, to: number, items: Item[], old: Item[]) {
  const at = item.at.getTime()
  const across = items.find((other) =>
    !other.used && !other.inside && other.side !== item.side && key(other) === key(item) &&
    (at < from + EDGE_MS && other.at.getTime() < from ||
      at >= to - EDGE_MS && other.at.getTime() >= to)
  )
  if (across) {
    across.used = true
    return { explained: true, cause: `its partner lies just across the window's edge` }
  }
  if (item.side === `old`) {
    const missing = MISSING_RULES.find(([pattern]) => pattern.test(item.title))
    if (missing) return { explained: false, cause: `the new engine has no ${missing[1]} push` }
    if (item.title === HELD_BACK.title) {
      return {
        explained: false,
        cause: `held back, and the new engine has no such push of its run`,
      }
    }
    if (item.runId !== null && !ruleTitle(item.title, item.runName)) {
      return {
        explained: true,
        cause: `a run's own push; engine:push sends it once runs move to the new engine`,
      }
    }
    return { explained: false, cause: `the new engine would not have sent it` }
  }
  if (item.kind === KIND_NAMES[PushKind.Good]) {
    const start = engineDay(item.at)
    const sent = old.filter((push) =>
      push.kind === item.kind && push.at.getTime() >= start && push.at.getTime() < at
    ).length
    if (sent >= GOOD_PER_DAY) {
      return {
        explained: true,
        cause: `the old engine had sent ${GOOD_PER_DAY} good-news pushes that engine day, ` +
          `counting manual ones`,
      }
    }
  }
  return { explained: false, cause: `the old engine did not send it` }
}

/** The pushes section for `inputs.day`. */
export function pushesSection(inputs: PushInputs): PushesSection {
  const from = dayStart(inputs.day).getTime()
  const to = dayEnd(inputs.day).getTime()
  const near = (at: Date) => at.getTime() >= from - EDGE_MS && at.getTime() < to + EDGE_MS
  const item = (push: Omit<Item, `inside` | `used`>): Item => ({
    ...push,
    inside: push.at.getTime() >= from && push.at.getTime() < to,
    used: false,
  })
  const old = inputs.old.map((push) => item({ ...push, side: `old` }))
  const items = [
    ...old.filter((push) => near(push.at)),
    ...wouldSend(inputs).filter((push) => near(push.at)).map(item),
  ]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  const inside = items.filter((push) => push.inside)

  let matched = 0
  let heldBack = 0
  const pair = (a: Item, b: Item) => {
    a.used = b.used = true
    matched++
  }
  for (const a of inside.filter((push) => push.side === `old`)) {
    const b = inside.find((push) => !push.used && push.side === `new` && key(push) === key(a))
    if (b) pair(a, b)
  }
  // The secret scan sends HELD_BACK's title instead of the push's: the same push, text withheld.
  const held = inside.filter((push) =>
    !push.used && push.side === `old` && push.title === HELD_BACK.title && push.runId !== null
  )
  for (const a of held) {
    const b = inside.find((push) =>
      !push.used && push.side === `new` && push.kind === a.kind && push.runId === a.runId
    )
    if (b) {
      pair(a, b)
      heldBack++
    }
  }

  const lines = inside.filter((push) => !push.used).map((push): PushLine => ({
    at: push.at.toISOString(),
    only: push.side,
    kind: push.kind,
    title: push.title,
    runId: push.runId,
    ...explain(push, from, to, items, old),
  }))
  const unexplained = lines.filter((line) => !line.explained).length
  const count = (kind: string, side: Item[`side`]) =>
    inside.filter((push) => push.kind === kind && push.side === side).length
  const kinds = [...new Set([...Object.values(KIND_NAMES), ...inside.map((push) => push.kind)])]
    .map((kind) => ({ kind, old: count(kind, `old`), new: count(kind, `new`) }))
  return {
    clean: unexplained === 0,
    kinds,
    matched,
    heldBack,
    explained: lines.length - unexplained,
    unexplained,
    lines,
  }
}
