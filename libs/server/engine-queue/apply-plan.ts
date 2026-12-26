/**
 * Applies an ended planning run's answer to the queue (docs/engine-queue.md, "Planning runs on a
 * live project"), the idea of the old engine's `applyPlan` (`src/agent-run.ts`). The answer is
 * model-written, so it is data: its repository and candidates come from the engine's own
 * `tick_plan_inputs` row, never from the answer, and every entry that is no candidate of that
 * repository is left out and counted in the run's closing note.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { RunMode } from "@domain/engine"
import { isOwnRef } from "@server/engine-settings/install.ts"
import { type Run, RunStatus, STATUS_NAMES } from "@server/engine-runs/run.ts"
import { saveIssueLink, saveNote } from "@server/engine-runs/store.ts"
import type { GitHub } from "./github.ts"
import { ordered } from "./plan.ts"
import { type QueueItem, QueueStatus, waitCycle } from "./queue.ts"

/** The most relations one answer may write. */
export const PLAN_RELATIONS_MAX = 50

/** What a planning run's name starts with; the rest is its repository (`starter.ts`). */
export const PLAN_NAME_PREFIX = `plan `

/** A list in the answer; its entries are checked one by one. */
const List = type(`unknown[]`)
/** An issue in one of the owner's repositories. */
const OwnedRef = type(/^[\w.-]+\/[\w.-]+#\d+$/).narrow((ref) => isOwnRef(ref))
/** A relation the queue may write: both ends the owner's issues, a kind it knows. */
const Relation = type({ from: OwnedRef, to: OwnedRef, kind: `'blocked_by' | 'related'` })

/** What {@link applyPlan} needs from the host. */
export interface ApplyPlanDeps {
  sql: postgres.Sql
  github: Pick<GitHub, `linkBlockedBy` | `blockerStates`>
  now(): Date
}

/** The parts of a run {@link applyPlan} reads. */
export type PlanRun = Pick<Run, `id` | `name` | `mode` | `status` | `result`>

/**
 * Applies `run`'s answer when it is a planning run; any other run changes nothing.
 *
 * - The run did not end `done`, its repository has no planning input, or its answer has no `order`:
 *   nothing changes and a note says why.
 * - Else its `order`, cut to the candidates it was given, each once, is stored for every later plan
 *   (`tick_plan_inputs.order_refs`) and ranks the repository's queued items now: the ranks they
 *   hold are handed out again in the new order, so items that are no candidate keep their places.
 * - Each `blocked_by` relation from a candidate to another of the owner's issues is linked on GitHub
 *   and recorded in `issue_links`; a link that fails is a note. One that would close a wait cycle
 *   through the known links ({@link knownWaits}) or an earlier one of this answer is left out, with
 *   a note naming the cycle. Each `related` one is recorded in
 *   `issue_links` only, with its other issue's state from one GitHub read for all of them; an
 *   issue GitHub cannot find is left out, and a read that fails is one note.
 *
 * Running it twice leaves the same queue: the order and ranks come out the same, and a link GitHub
 * already lists is not posted again.
 */
export async function applyPlan(deps: ApplyPlanDeps, run: PlanRun): Promise<void> {
  if (run.mode !== RunMode.Plan) return
  const note = (text: string) => saveNote(deps.sql, run.id, `plan: ${text}`, deps.now())
  const keep = `the queue keeps its order`
  if (run.status !== RunStatus.Done) {
    return void await note(`ended ${STATUS_NAMES[run.status]}; ${keep}`)
  }
  const repo = run.name.startsWith(PLAN_NAME_PREFIX) ? run.name.slice(PLAN_NAME_PREFIX.length) : ``
  const [input] = await deps.sql<{ refs: string[] }[]>`
    SELECT refs FROM tick_plan_inputs WHERE repo = ${repo}`
  if (!input) return void await note(`no planning input for "${repo.slice(0, 100)}"; ${keep}`)
  const listed = List(run.result?.order)
  if (listed instanceof type.errors) return void await note(`the answer has no order; ${keep}`)
  const candidates = new Set(input.refs)
  const order = [...new Set(listed.filter((ref) => typeof ref === `string` && candidates.has(ref)))]
    .map(String)
  const ignored = listed.length - order.length
  await deps.sql.begin(async (tx) => {
    await tx`UPDATE tick_plan_inputs SET order_refs = ${order}::text[] WHERE repo = ${repo}`
    await rerank(tx, input.refs, order, deps.now())
  })
  const relations = List(run.result?.relations)
  const all = relations instanceof type.errors ? [] : relations
  const proposed = all.slice(0, PLAN_RELATIONS_MAX)
  let written = 0
  let skipped = all.length - proposed.length
  const related: typeof Relation.infer[] = []
  const waits: Waits = proposed.length ? await knownWaits(deps.sql) : new Map()
  for (const raw of proposed) {
    const relation = Relation(raw)
    if (
      relation instanceof type.errors || !candidates.has(relation.from) ||
      relation.from.toLowerCase() === relation.to.toLowerCase()
    ) {
      skipped++
      continue
    }
    if (relation.kind === `related`) {
      related.push(relation)
      continue
    }
    // The later entry wins: `from` waits on `to` alone, so only a way back from `to` is a cycle.
    const cycle = waitCycle(
      [...waits.values(), { issue: relation.from, waitsOn: [relation.to] }],
      relation.from,
    )
    if (cycle) {
      skipped++
      await note(
        `left out ${relation.from} blocked by ${relation.to}: ` +
          `it closes a wait cycle: ${cycle.join(` → `)}`,
      )
      continue
    }
    try {
      const blocker = await deps.github.linkBlockedBy(relation.from, relation.to)
      await saveIssueLink(deps.sql, relation.from, relation.to, blocker, deps.now())
      if (blocker.open) addWait(waits, relation.from, relation.to)
      written++
    } catch (error) {
      await note(
        `could not link ${relation.from} blocked by ${relation.to}: ${(error as Error).message}`,
      )
    }
  }
  if (related.length) {
    try {
      const states = await deps.github.blockerStates(related.map((relation) => relation.to))
      for (const relation of related) {
        const state = states.get(relation.to.toLowerCase())
        if (!state) {
          skipped++
          continue
        }
        await saveIssueLink(deps.sql, relation.from, relation.to, state, deps.now(), `related`)
        written++
      }
    } catch (error) {
      await note(`could not read the related issues: ${(error as Error).message}`)
    }
  }
  await note(
    `order of ${order.length} applied to ${repo}, ${ignored} entries left out; ` +
      `${written} of ${all.length} relations written, ${skipped} left out`,
  )
}

/** Who waits on what, one row per issue, by its lower-cased name. */
type Waits = Map<string, Pick<QueueItem, `issue` | `waitsOn`>>

/** Adds that `issue` waits on `ref`, in the row the issue has whatever its letter case. */
function addWait(waits: Waits, issue: string, ref: string): void {
  const key = issue.toLowerCase()
  const row = waits.get(key)
  if (row) row.waitsOn.push(ref)
  else waits.set(key, { issue, waitsOn: [ref] })
}

/** The waits the engine knows: the open `blocked_by` links and what the waiting rows wait on. */
async function knownWaits(sql: postgres.Sql): Promise<Waits> {
  const rows = await sql<{ issue: string; ref: string }[]>`
    SELECT from_issue AS issue, to_issue AS ref FROM issue_links WHERE kind = 'blocked_by' AND open
    UNION ALL
    SELECT issue, unnest(waits_on) FROM queue_items WHERE status = ${QueueStatus.Waiting}`
  const waits: Waits = new Map()
  for (const { issue, ref } of rows) addWait(waits, issue, ref)
  return waits
}

/**
 * Hands the ranks the queued items of `refs` hold out again in the order `ordered` (`plan.ts`)
 * gives: the `p1` group first, then `p1-tooling`, then every other source; inside each group the
 * items `order` names, in its order, then the rest by rank. An unblock item at rank 0 is left as it
 * is.
 */
async function rerank(
  tx: postgres.TransactionSql,
  refs: readonly string[],
  order: readonly string[],
  now: Date,
): Promise<void> {
  const rows = await tx<{ issue: string; title: string; source: string; rank: number }[]>`
    SELECT issue, title, source, rank FROM queue_items
     WHERE issue = ANY(${[...refs]}::text[]) AND status = ${QueueStatus.Queued} AND rank > 0
     ORDER BY rank, issue`
  const ranks = rows.map((row) => row.rank)
  for (const [index, row] of ordered(rows, order).entries()) {
    if (row.rank === ranks[index]) continue
    await tx`UPDATE queue_items SET rank = ${ranks[index]}, updated_at = ${now}
      WHERE issue = ${row.issue} AND status = ${QueueStatus.Queued} AND rank > 0`
  }
}
