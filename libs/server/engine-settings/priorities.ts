/**
 * The new engine's own project priorities set from the API (docs/engine-queue.md, "Set the
 * priorities"): the order of projects, each one's weight and the longest wait, stored in this
 * instance's `project_priorities` and one-row `engine_priority_policy`, never in the mirrored
 * `engine_project_priorities`, which the mirror overwrites. A pass with a live project ranks its
 * queue by {@link readPriorities} through `ownInputs` (`@server/engine-queue/own-settings.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import {
  DEFAULT_WAIT_HOURS,
  DEFAULT_WEIGHT,
  type Priorities,
  PRIORITIES_SET_EVENT,
  type PrioritiesChange,
} from "@domain/engine"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { readProjectNames } from "@server/engine-overview/projects.ts"
import { readOwnProjects } from "@server/engine-queue/own-settings.ts"
import type { ProjectActor } from "./add-project.ts"
import { type GroupScope, inScope, readProjectGroups } from "./groups.ts"

/** What a set came to: the change (or no change), or why nothing was written. */
export type SetPrioritiesOutcome =
  | { outcome: `set` | `unchanged`; change: PrioritiesChange }
  | { outcome: `changed`; current: Priorities }
  | { outcome: `invalid` }

/** The audit row's `entity_type`. */
export const PRIORITIES_ENTITY = `engine`

/** Any number, so two sets run one after the other. */
const PRIORITIES_LOCK = 4_900_326

/**
 * The priorities in force. The projects are the ones Projects
 * lists ({@link readProjectNames}): the registered ones in registration order, then every other
 * one (known only from runs, the queue or a lead limit) in that list's order; call this the known
 * order. Until a policy is set, imported weights keep the known
 * order. New projects follow any explicit order.
 */
export async function readPriorities(
  sql: postgres.Sql | postgres.TransactionSql,
): Promise<Priorities> {
  const registered = (await readOwnProjects(sql)).map((p) => p.name)
  const known = new Set(registered)
  const projects = [
    ...registered,
    ...(await readProjectNames(sql)).filter((name) => !known.has(name)),
  ]
  const [policy] = await sql<{ waitHours: number }[]>`
    SELECT wait_hours AS "waitHours" FROM engine_priority_policy`
  const weights: Record<string, number> = {}
  const own = new Map(
    (await sql<{ project: string; position: number; weight: number }[]>`
      SELECT project, position, weight FROM project_priorities`)
      .map((row) => [row.project, row]),
  )
  const place = (name: string) => own.get(name)?.position ?? Number.MAX_SAFE_INTEGER
  // A stable sort: ties and projects without a row keep the known order.
  const order = policy ? projects.sort((a, b) => place(a) - place(b)) : projects
  for (const name of order) {
    weights[name] = own.get(name)?.weight ?? DEFAULT_WEIGHT
  }
  return { order, weights, waitHours: policy?.waitHours ?? DEFAULT_WAIT_HOURS }
}

/**
 * What a writer who sees only the `visible` projects reads of `priorities`: the order and
 * weights of those projects alone, with the host-wide longest wait.
 */
export function viewPriorities(priorities: Priorities, visible: ReadonlySet<string>): Priorities {
  const order = priorities.order.filter((name) => visible.has(name))
  return {
    order,
    weights: Object.fromEntries(order.map((name) => [name, priorities.weights[name]])),
    waitHours: priorities.waitHours,
  }
}

/**
 * The `full` priorities after a writer who sees only the `visible` projects sets `value`, which
 * lists exactly those ({@link fits}). Every other project keeps its place in the order and its
 * weight; the visible projects' places are filled, first first, with `value.order`, and their
 * weights come from `value`, as does the longest wait.
 */
export function mergePriorities(
  full: Priorities,
  value: Priorities,
  visible: ReadonlySet<string>,
): Priorities {
  let next = 0
  const order = full.order.map((name) => visible.has(name) ? value.order[next++] : name)
  const source = (name: string) => visible.has(name) ? value : full
  return {
    order,
    weights: Object.fromEntries(order.map((name) => [name, source(name).weights[name]])),
    waitHours: value.waitHours,
  }
}

/** Whether `a` and `b` hold the same order, weights and wait. */
function same(a: Priorities, b: Priorities): boolean {
  const list = (names: readonly string[]) => JSON.stringify(names)
  const keys = (weights: Record<string, number>) => Object.keys(weights).sort()
  return list(a.order) === list(b.order) &&
    list(keys(a.weights)) === list(keys(b.weights)) &&
    keys(a.weights).every((name) => a.weights[name] === b.weights[name]) &&
    a.waitHours === b.waitHours
}

/**
 * Whether `value` fits the `known` projects: its order lists each of them once and nothing else,
 * and its weights have exactly those keys.
 */
function fits(value: Priorities, known: readonly string[]): boolean {
  const names = new Set(known)
  const order = new Set(value.order)
  const keys = Object.keys(value.weights)
  return order.size === value.order.length && order.size === names.size &&
    value.order.every((name) => names.has(name)) &&
    keys.length === names.size && keys.every((name) => names.has(name))
}

/**
 * Sets the priorities of the projects `scope` sees (`null`: the host, which sees all) to `value`
 * when what that scope sees of the priorities in force ({@link viewPriorities}) is
 * `expected`, in one transaction with their `engine.priorities_set` audit row (`{ old, new }`, the
 * full priorities) and a change notice that refreshes open dashboards. Every other project keeps
 * its place and weight ({@link mergePriorities}); the longest wait is host-wide and comes from
 * `value`. A `value` that does not list exactly the projects `scope` sees
 * now is `invalid`, naming nothing. A `value` equal to the priorities now is `unchanged`, whatever
 * `expected` says, so a retried set that landed already answers as it did; any other priorities
 * that are not `expected` are `changed` with what `scope` sees now. None of the three writes
 * anything. A set writes the policy row and every project's row. The
 * answer's `change` shows only what `scope` sees. Two sets take one lock, so the second reads the
 * first's priorities. `value` must be a valid `PrioritiesBody` value already.
 */
export async function setPriorities(
  sql: postgres.Sql,
  value: Priorities,
  expected: Priorities,
  actor: ProjectActor,
  scope: GroupScope | null,
): Promise<SetPrioritiesOutcome> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    // Read committed: every read after the lock sees what the set before it committed.
    await db`SELECT pg_advisory_xact_lock(${PRIORITIES_LOCK})`
    const current = await readPriorities(db)
    const groups = await readProjectGroups(db)
    const visible = new Set(
      current.order.filter((name) => inScope(scope, groups.get(name)?.group.id ?? null)),
    )
    if (!fits(value, [...visible])) return { outcome: `invalid` }
    const priorities = mergePriorities(current, value, visible)
    const seen = viewPriorities(current, visible)
    const change = { priorities: viewPriorities(priorities, visible), previous: seen }
    // Checked before `expected`: a retried set that already landed is unchanged, not a conflict.
    if (same(priorities, current)) return { outcome: `unchanged`, change }
    if (!same(seen, expected)) return { outcome: `changed`, current: seen }
    const rows = priorities.order.map((project, position) => ({
      project,
      position,
      weight: priorities.weights[project],
      updated_by: actor.userId,
    }))
    if (rows.length > 0) {
      await db`
        INSERT INTO project_priorities ${db(rows)}
        ON CONFLICT (project) DO UPDATE
          SET position = EXCLUDED.position, weight = EXCLUDED.weight,
              updated_by = EXCLUDED.updated_by, updated_at = now()`
    }
    await db`
      INSERT INTO engine_priority_policy (wait_hours, updated_by)
      VALUES (${priorities.waitHours}, ${actor.userId})
      ON CONFLICT (id) DO UPDATE
        SET wait_hours = EXCLUDED.wait_hours, updated_by = EXCLUDED.updated_by, updated_at = now()`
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
