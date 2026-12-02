/**
 * The new engine's own project priorities set from the API (docs/engine-queue.md, "Set the
 * priorities"): the order of projects, each one's weight and "Focus today", and the share mode and
 * longest wait, stored in this instance's `project_priorities` and one-row
 * `engine_priority_policy`, never in the mirrored `engine_project_priorities`, which the mirror
 * overwrites. A pass with a live project takes its focus order and "Focus today" from
 * {@link readPriorities} through `ownInputs` (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import {
  DEFAULT_SHARE_MODE,
  DEFAULT_WAIT_HOURS,
  DEFAULT_WEIGHT,
  type Priorities,
  PRIORITIES_SET_EVENT,
  type PrioritiesChange,
  type ShareMode,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-mirror/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readOwnProjects } from "@server/engine-queue/own-settings.ts"
import type { ProjectActor } from "./add-project.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetPrioritiesOutcome =
  | { outcome: `set` | `unchanged`; change: PrioritiesChange }
  | { outcome: `changed`; current: Priorities }
  | { outcome: `invalid` }

/** The audit row's `entity_type`. */
export const PRIORITIES_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const PRIORITIES_LOCK = 4_900_326

/** The engine's day is the homelab's, UTC+7 with no daylight saving (`engine_local_day`). */
const ENGINE_OFFSET_MS = 7 * 3_600_000
const DAY_MS = 86_400_000

/** The first engine-local midnight after `now`: when a "Focus today" turned on at `now` ends. */
export function nextEngineMidnight(now: Date): Date {
  const day = Math.floor((now.getTime() + ENGINE_OFFSET_MS) / DAY_MS)
  return new Date((day + 1) * DAY_MS - ENGINE_OFFSET_MS)
}

/** The priorities in force with each focused project's end, which a set keeps. */
interface Standing {
  priorities: Priorities
  /** When each project in `priorities.focus` stops being focused. */
  until: Map<string, Date>
}

/**
 * The priorities in force at `now` and when each focus ends. The projects are the ones Projects
 * lists ({@link readProjectNames}): the registered ones in registration order, then every other
 * one (known only from runs, the queue or a lead limit) in that list's order; call this the known
 * order. Set here (the policy row exists): the own order, projects without an own row after it in
 * the known order, own weights (else {@link DEFAULT_WEIGHT}), own focus ends after `now`, and the
 * policy. Not set here: the known order, the mirrored weights (else the default), the mirrored
 * `focus_until` later than `now`
 * compared as text, as the mirror and the old engine compare it, and the default mode and wait,
 * which the mirror does not hold.
 */
async function readStanding(sql: postgres.Sql, now: Date): Promise<Standing> {
  const registered = (await readOwnProjects(sql)).map((p) => p.name)
  const known = new Set(registered)
  const projects = [
    ...registered,
    ...(await readProjectNames(sql)).filter((name) => !known.has(name)),
  ]
  const [policy] = await sql<{ mode: ShareMode; waitHours: number }[]>`
    SELECT mode, wait_hours AS "waitHours" FROM engine_priority_policy`
  const weights: Record<string, number> = {}
  const until = new Map<string, Date>()
  if (policy) {
    const own = new Map(
      (await sql<{ project: string; position: number; weight: number; until: Date | null }[]>`
        SELECT project, position, weight, focus_until AS until FROM project_priorities`)
        .map((row) => [row.project, row]),
    )
    const place = (name: string) => own.get(name)?.position ?? Number.MAX_SAFE_INTEGER
    // A stable sort: ties and projects without a row keep the known order.
    const order = [...projects].sort((a, b) => place(a) - place(b))
    for (const name of order) {
      const row = own.get(name)
      weights[name] = row?.weight ?? DEFAULT_WEIGHT
      if (row?.until && row.until > now) until.set(name, row.until)
    }
    return {
      priorities: {
        order,
        weights,
        focus: order.filter((name) => until.has(name)),
        mode: policy.mode,
        waitHours: policy.waitHours,
      },
      until,
    }
  }
  const mirrored = new Map(
    (await sql<{ project: string; weight: number; until: string | null }[]>`
      SELECT project, weight, focus_until AS until FROM engine_project_priorities`)
      .map((row) => [row.project, row]),
  )
  const at = now.toISOString()
  for (const name of projects) {
    const row = mirrored.get(name)
    weights[name] = row?.weight ?? DEFAULT_WEIGHT
    if (row?.until && row.until > at) {
      const end = new Date(row.until)
      until.set(name, Number.isNaN(end.getTime()) ? nextEngineMidnight(now) : end)
    }
  }
  return {
    priorities: {
      order: projects,
      weights,
      focus: projects.filter((name) => until.has(name)),
      mode: DEFAULT_SHARE_MODE,
      waitHours: DEFAULT_WAIT_HOURS,
    },
    until,
  }
}

/** The priorities in force at `now`: the ones set here, else the mirrored ones ({@link readStanding}). */
export async function readPriorities(sql: postgres.Sql, now: Date): Promise<Priorities> {
  return (await readStanding(sql, now)).priorities
}

/** Whether `a` and `b` hold the same order, weights, focus (in any order), mode and wait. */
function same(a: Priorities, b: Priorities): boolean {
  const list = (names: readonly string[]) => JSON.stringify(names)
  const keys = (weights: Record<string, number>) => Object.keys(weights).sort()
  return list(a.order) === list(b.order) &&
    list(keys(a.weights)) === list(keys(b.weights)) &&
    keys(a.weights).every((name) => a.weights[name] === b.weights[name]) &&
    list([...a.focus].sort()) === list([...b.focus].sort()) &&
    a.mode === b.mode && a.waitHours === b.waitHours
}

/**
 * Whether `value` fits the `known` projects: its order lists each of them once and nothing else,
 * its weights have exactly those keys, and its focus names each of them at most once.
 */
function fits(value: Priorities, known: readonly string[]): boolean {
  const names = new Set(known)
  const order = new Set(value.order)
  const keys = Object.keys(value.weights)
  const focus = new Set(value.focus)
  return order.size === value.order.length && order.size === names.size &&
    value.order.every((name) => names.has(name)) &&
    keys.length === names.size && keys.every((name) => names.has(name)) &&
    focus.size === value.focus.length && value.focus.every((name) => names.has(name))
}

/**
 * Sets the priorities to `value` when the priorities in force at `now` are `expected`, in one
 * transaction with their `engine.priorities_set` audit row (`{ old, new }`) and a change notice that
 * refreshes open dashboards. A `value` that does not fit the projects known now is `invalid`.
 * A `value` equal to the priorities now is `unchanged`, whatever `expected` says, so a retried set
 * that landed already answers as it did; any other priorities that are not `expected` are `changed`
 * with the priorities now. None of the three writes anything. A set writes the policy row and every
 * project's row: a focus turned on ends at the next engine-local midnight after `now`, one already
 * on keeps its end, one off is `NULL`. Two sets take one lock, so the second reads the first's
 * priorities. `value` must be a valid `PrioritiesBody` value already.
 */
export async function setPriorities(
  sql: postgres.Sql,
  value: Priorities,
  expected: Priorities,
  actor: ProjectActor,
  now: Date,
): Promise<SetPrioritiesOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${PRIORITIES_LOCK})`
    const { priorities: current, until } = await readStanding(db, now)
    if (!fits(value, current.order)) return { outcome: `invalid` }
    const on = new Set(value.focus)
    const priorities: Priorities = {
      order: [...value.order],
      weights: Object.fromEntries(value.order.map((name) => [name, value.weights[name]])),
      focus: value.order.filter((name) => on.has(name)),
      mode: value.mode,
      waitHours: value.waitHours,
    }
    const change = { priorities, previous: current }
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (same(priorities, current)) return { outcome: `unchanged`, change }
    if (!same(current, expected)) return { outcome: `changed`, current }
    const midnight = nextEngineMidnight(now)
    const rows = priorities.order.map((project, position) => ({
      project,
      position,
      weight: priorities.weights[project],
      focus_until: on.has(project) ? until.get(project) ?? midnight : null,
      updated_by: actor.userId,
    }))
    if (rows.length > 0) {
      await db`
        INSERT INTO project_priorities ${db(rows)}
        ON CONFLICT (project) DO UPDATE
          SET position = EXCLUDED.position, weight = EXCLUDED.weight,
              focus_until = EXCLUDED.focus_until, updated_by = EXCLUDED.updated_by,
              updated_at = now()`
    }
    await db`
      INSERT INTO engine_priority_policy (mode, wait_hours, updated_by)
      VALUES (${priorities.mode}, ${priorities.waitHours}, ${actor.userId})
      ON CONFLICT (id) DO UPDATE
        SET mode = EXCLUDED.mode, wait_hours = EXCLUDED.wait_hours,
            updated_by = EXCLUDED.updated_by, updated_at = now()`
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${PRIORITIES_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${PRIORITIES_ENTITY},
        ${db.json({ old: { ...current }, new: priorities } as never)}
      )`
    await announceEngineChange(db, 1)
    return { outcome: `set`, change }
  }) as SetPrioritiesOutcome
}
