/**
 * The standstill push (docs/queue-pushes.md, "Standstill pushes"): after each pass, a group that
 * has queued work, room under its daily limit and no lead or planning run running, and that has
 * started none since, stands still; a start that was decided and failed is none. Each such stretch
 * is a row of `engine_standstills` with its causes in order (`engine_standstill_causes`); once it
 * is {@link STANDSTILL_PUSH_MS} old, one ask push names its cause. A cause gets at most one push a stretch, recorded only once it was sent,
 * so a failed push is tried again next pass. Only live projects count. Fails open: an error is one
 * line and never stops the pass.
 *
 * @module
 */
import type postgres from "postgres"
import { isoDateInTz } from "@spy4x/time/tz"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { type Pusher, PushKind } from "@server/engine-pushes/+lib.ts"
import { RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { engineTimeZone } from "@server/engine-settings/install.ts"
import {
  type ProjectGroup,
  readGroupHolds,
  readProjectGroups,
} from "@server/engine-settings/groups.ts"
import type { RoomState } from "./merge-green.ts"
import { runProject, SLOT_MODES } from "./mirror.ts"
import { type Decision, DecisionKind, type QueueItem, QueueStatus } from "./queue.ts"
import { projectOf } from "./refs.ts"
import { liveProjects } from "./store.ts"
import { STARTS } from "./trouble-pushes.ts"

/** What starts every line this step logs. */
const LOG = `standstill:`
/** How old a stretch is before its push: three hours. */
export const STANDSTILL_PUSH_MS = 3 * 3600_000
/** The cause of a pass whose held items named no reason. */
export const NO_REASON = `the pass named no reason`
/** The longest cause text stored; a longer one is cut. */
const CAUSE_MAX = 500

/** A lead or planning run: running now, or started since the oldest open stretch. */
export interface SlotRun {
  project: string
  issue: string | null
  running: boolean
  startedAt: Date
}

/** One cause of a stretch; `key` compares causes ({@link causeKey}). */
export interface StretchCause {
  id: string
  key: string
  text: string
  beganAt: Date
  /** When its push went out, or `null`. */
  pushedAt: Date | null
}

/** An open stretch of a group, its causes oldest first. */
export interface Stretch {
  id: string
  groupId: string
  startedAt: Date
  causes: StretchCause[]
}

/** A red main of `tick_red_mains`: `owner/repo` and its fix issue, if any. */
export interface RedFix {
  repo: string
  issue: string | null
}

/** What the standstill step reads and writes. */
export interface StandstillStore {
  /** The projects off shadow mode. */
  live(): Promise<ReadonlySet<string>>
  /** Project to its account and group. */
  groups(): Promise<Map<string, ProjectGroup>>
  /** Project to why its group starts nothing today (`readGroupHolds`). */
  holds(): Promise<ReadonlyMap<string, string>>
  /** The open stretches. */
  open(): Promise<Stretch[]>
  /** The lead and planning runs of both run tables running now or started after `since`. */
  slotRuns(since: Date): Promise<SlotRun[]>
  redMains(): Promise<RedFix[]>
  /** Opens a stretch of `groupId` with its first cause; a second open one is not added. */
  start(groupId: string, at: Date, cause: Cause): Promise<void>
  /** Appends `cause` to stretch `stretchId` and answers the new cause's id. */
  addCause(stretchId: string, cause: Cause, at: Date): Promise<string>
  markPushed(causeId: string, at: Date): Promise<void>
  end(stretchId: string, at: Date): Promise<void>
}

/** What the standstill step needs. */
export interface StandstillDeps {
  store: StandstillStore
  push: Pusher
  now(): Date
  log(text: string): void
}

/** A cause's text and the key it compares by. */
export interface Cause {
  key: string
  text: string
}

/** The key a cause compares by: its digits normalised, so "2 of 3" and "3 of 3" are one cause. */
export const causeKey = (text: string) => text.replace(/\d+/g, `#`)

const HOLDS = new Set([DecisionKind.Skipped, DecisionKind.Waiting])

/** The one key of every cause made of failed starts, whose error texts hold run ids. */
const FAILED_STARTS_KEY = `starts-failed`

/**
 * The cause of a pass for a group's `queued` items: the pass-wide `stop` when set, else the most
 * frequent reason among the skipped or waiting decisions of those items, ties by text.
 */
export function causeOf(
  stop: string | null,
  decisions: readonly Decision[],
  queued: readonly QueueItem[],
): Cause {
  const issues = new Set(queued.map((item) => item.issue))
  const counts = new Map<string, number>()
  for (const { kind, issue, reason } of decisions) {
    if (issue !== null && issues.has(issue) && HOLDS.has(kind)) {
      counts.set(reason, (counts.get(reason) ?? 0) + 1)
    }
  }
  const top = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0]
  const text = (stop ?? top ?? NO_REASON).slice(0, CAUSE_MAX)
  return { key: causeKey(text), text }
}

/**
 * How the fix of red main `red` stands: running (a lead run on it runs, or the starter claimed it),
 * queued, held with the queue's reason, or no fix issue yet.
 */
export function fixLine(
  red: RedFix,
  items: readonly QueueItem[],
  decisions: readonly Decision[],
  runs: readonly SlotRun[],
): string {
  const fix = red.issue
  if (fix === null) return `main of ${red.repo} is red and has no fix issue yet.`
  const same = (ref: string | null) => ref?.toLowerCase() === fix.toLowerCase()
  const item = items.find((row) => same(row.issue))
  const status = (text: string) => `main of ${red.repo} is red; its fix ${fix} is ${text}.`
  if (runs.some((run) => run.running && same(run.issue)) || item?.status === QueueStatus.Claimed) {
    return status(`running`)
  }
  if (!item) return status(`held: not in the queue`)
  if (item.status === QueueStatus.Queued) {
    const held = decisions.find((d) => same(d.issue) && HOLDS.has(d.kind))
    return status(held ? `held: ${held.reason}` : `queued`)
  }
  return status(`held: ${item.reason ?? QueueStatus[item.status].toLowerCase()}`)
}

/** `at` in the engine's zone: `HH:MM`, with its date when it is not `now`'s engine day. */
export function localTime(at: Date, now: Date): string {
  const zone = engineTimeZone()
  const time = new Intl.DateTimeFormat(`en-GB`, {
    timeZone: zone,
    hour: `2-digit`,
    minute: `2-digit`,
    hourCycle: `h23`,
  }).format(at)
  const day = isoDateInTz(at, zone)
  return day === isoDateInTz(now, zone) ? time : `${day} ${time}`
}

/** A group's live projects, by group id. */
interface LiveGroup {
  name: string
  projects: Set<string>
}

/** What one pass decides for one group. */
async function groupPass(
  deps: StandstillDeps,
  group: LiveGroup,
  stretch: Stretch | undefined,
  pass: {
    decisions: readonly Decision[]
    failed: ReadonlyMap<Decision, string>
    room: Pick<RoomState, `stop` | `items`>
    holds: ReadonlyMap<string, string>
    runs: readonly SlotRun[]
    reds: readonly RedFix[]
    groupId: string
  },
): Promise<void> {
  const { store } = deps
  const now = deps.now()
  const ours = (project: string) => group.projects.has(project)
  const queued = pass.room.items.filter((item) =>
    item.status === QueueStatus.Queued && ours(item.project)
  )
  const runs = pass.runs.filter((run) => ours(run.project))
  // A run this pass decided to start is not in the run tables yet.
  const decided = pass.decisions.filter((d) => STARTS.has(d.kind) && d.project && ours(d.project))
  const failures = decided.flatMap((d) => pass.failed.get(d) ?? [])
  const starts = decided.length > failures.length
  const stands = queued.length > 0 && !starts &&
    ![...group.projects].some((project) => pass.holds.has(project)) &&
    !runs.some((run) => run.running || (stretch && run.startedAt > stretch.startedAt))
  if (!stands) {
    if (stretch) {
      await store.end(stretch.id, now)
      deps.log(`${LOG} ${group.name}: ended`)
    }
    return
  }
  const cause = failures.length
    ? { key: FAILED_STARTS_KEY, text: failures[0].slice(0, CAUSE_MAX) }
    : causeOf(pass.room.stop, pass.decisions, queued)
  if (!stretch) {
    await store.start(pass.groupId, now, cause)
    return deps.log(`${LOG} ${group.name}: opened: ${cause.text}`)
  }
  let current = stretch.causes.at(-1)
  if (current?.key !== cause.key) {
    const id = await store.addCause(stretch.id, cause, now)
    current = { id, ...cause, beganAt: now, pushedAt: null }
    deps.log(`${LOG} ${group.name}: cause: ${cause.text}`)
  }
  const age = now.getTime() - stretch.startedAt.getTime()
  if (age < STANDSTILL_PUSH_MS) return
  if (stretch.causes.some((c) => c.key === cause.key && c.pushedAt !== null)) return
  const fixes = pass.reds.filter((red) => ours(projectOf(`${red.repo}#0`)))
    .map((red) => fixLine(red, pass.room.items, pass.decisions, pass.runs))
  const outcome = await deps.push({
    kind: PushKind.Ask,
    title: `${group.name}: nothing started for ${Math.floor(age / 3600_000)} h`,
    body: [
      `${group.name} has work queued and room under its daily limit, but no lead run has ` +
      `started since ${localTime(stretch.startedAt, now)}.`,
      `Cause since ${localTime(current.beganAt, now)}: ${cause.text}`,
      ...fixes,
    ].join(`\n`),
  }, null)
  deps.log(`${LOG} ${group.name}: push: ${outcome.detail}`)
  if (outcome.sent) await store.markPushed(current.id, now)
}

/**
 * The standstill step for one pass's `decisions` and `room`; with no `room` (another tick held the
 * lock) nothing is read or written. Each group with a live project, or with an open stretch, is
 * looked at once. An error is one line, and the pass goes on. A start decided in `failed` (what
 * `startDecided` answered) counts as none.
 */
export async function standstill(
  decisions: readonly Decision[],
  room: Pick<RoomState, `stop` | `items`> | null,
  deps: StandstillDeps,
  failed: ReadonlyMap<Decision, string> = new Map(),
): Promise<void> {
  if (!room) return
  const report = (error: unknown) =>
    deps.log(`${LOG} failed: ${error instanceof Error ? error.message : error}`)
  try {
    const { store } = deps
    const live = await store.live()
    const groups = new Map<string, LiveGroup>()
    for (const [project, { group }] of await store.groups()) {
      if (!live.has(project)) continue
      const known = groups.get(group.id) ?? { name: group.name, projects: new Set() }
      known.projects.add(project)
      groups.set(group.id, known)
    }
    const open = await store.open()
    if (groups.size === 0 && open.length === 0) return
    const now = deps.now()
    const since = new Date(Math.min(now.getTime(), ...open.map((s) => s.startedAt.getTime())))
    const pass = {
      decisions,
      failed,
      room,
      holds: await store.holds(),
      runs: await store.slotRuns(since),
      reds: await store.redMains(),
    }
    const ids = new Set([...groups.keys(), ...open.map((s) => s.groupId)])
    for (const groupId of ids) {
      const group = groups.get(groupId) ?? { name: groupId, projects: new Set<string>() }
      const stretch = open.find((s) => s.groupId === groupId)
      await groupPass(deps, group, stretch, { ...pass, groupId }).catch(report)
    }
  } catch (error) {
    report(error)
  }
}

/**
 * {@link StandstillStore} on this host's Postgres. What changes a line on Now (a new cause, a push,
 * the end) tells the open pages in the write's transaction. `start` tells nobody: Now shows a
 * stretch once it is {@link STANDSTILL_PUSH_MS} old, when `markPushed` records its push.
 */
export function sqlStandstillStore(sql: postgres.Sql, now: () => Date): StandstillStore {
  const announced = async (write: (tx: postgres.TransactionSql) => postgres.PendingQuery<[]>) => {
    await sql.begin(async (tx) => await announceEngineChange(tx, (await write(tx)).count))
  }
  return {
    live: () => liveProjects(sql),
    groups: () => readProjectGroups(sql),
    holds: () => readGroupHolds(sql, now()),
    open: async () => {
      const stretches = await sql<{ id: string; groupId: string; startedAt: Date }[]>`
        SELECT id, group_id AS "groupId", started_at AS "startedAt"
          FROM engine_standstills WHERE ended_at IS NULL`
      if (stretches.length === 0) return []
      const causes = await sql<(StretchCause & { standstillId: string })[]>`
        SELECT id, standstill_id AS "standstillId", key, text, began_at AS "beganAt",
               pushed_at AS "pushedAt"
          FROM engine_standstill_causes
         WHERE standstill_id IN ${sql(stretches.map((s) => s.id))}
         ORDER BY began_at, id`
      return stretches.map((s) => ({
        ...s,
        causes: causes.filter((c) => c.standstillId === s.id)
          .map(({ standstillId: _, ...cause }) => cause),
      }))
    },
    slotRuns: async (since) => {
      const rows = await sql<
        { project: string | null; issue: string | null; cwd: string; running: boolean; at: Date }[]
      >`
        SELECT project, issue, cwd, status = 'running' AS running, started_at AS at
          FROM engine_runs
         WHERE mode IN ${sql(SLOT_MODES)} AND (status = 'running' OR started_at > ${since})
        UNION ALL
        SELECT NULL, issue, cwd, status = ${RunStatus.Running}, started_at
          FROM runs
         WHERE mode IN ${sql(SLOT_MODES)}
           AND (status = ${RunStatus.Running} OR started_at > ${since})
           -- A failed start leaves a failed row with no End event: nothing ran.
           AND NOT (status = ${RunStatus.Failed} AND NOT EXISTS (
             SELECT 1 FROM run_events e WHERE e.run_id = runs.id AND e.kind = ${RunEventKind.End}))`
      return rows.map((row) => ({
        project: runProject(row.project, row.issue, row.cwd),
        issue: row.issue,
        running: row.running,
        startedAt: row.at,
      }))
    },
    redMains: () => sql<RedFix[]>`SELECT repo, issue FROM tick_red_mains ORDER BY repo`,
    start: async (groupId, at, cause) => {
      await sql`
        WITH opened AS (
          INSERT INTO engine_standstills (id, group_id, started_at)
          VALUES (${uuidV7()}, ${groupId}, ${at})
          ON CONFLICT (group_id) WHERE ended_at IS NULL DO NOTHING
          RETURNING id
        )
        INSERT INTO engine_standstill_causes (id, standstill_id, key, text, began_at)
        SELECT ${uuidV7()}, id, ${cause.key}, ${cause.text}, ${at} FROM opened`
    },
    addCause: async (stretchId, cause, at) => {
      const id = uuidV7()
      await announced((tx) =>
        tx`
        INSERT INTO engine_standstill_causes (id, standstill_id, key, text, began_at)
        VALUES (${id}, ${stretchId}, ${cause.key}, ${cause.text}, ${at})`
      )
      return id
    },
    markPushed: (causeId, at) =>
      announced((tx) =>
        tx`UPDATE engine_standstill_causes SET pushed_at = ${at} WHERE id = ${causeId}`
      ),
    end: (stretchId, at) =>
      announced((tx) =>
        tx`
        UPDATE engine_standstills SET ended_at = ${at} WHERE id = ${stretchId} AND ended_at IS NULL`
      ),
  }
}

/** {@link StandstillDeps} on this host's Postgres. */
export function hostStandstillDeps(
  sql: postgres.Sql,
  push: Pusher,
  now: () => Date,
  log: (text: string) => void,
): StandstillDeps {
  return { store: sqlStandstillStore(sql, now), push, now, log }
}
