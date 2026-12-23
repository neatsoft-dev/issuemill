import type postgres from "postgres"
import { type PlanOrder, projectOf, RunMode } from "@domain/engine"
import { PLAN_NAME_PREFIX } from "@server/engine-queue/apply-plan.ts"
import { RunStatus } from "@server/engine-runs/run.ts"

/** The most issues one planning order carries to the page. */
export const PLAN_ORDER_MAX = 200

/** An issue in a repository: `owner/repo#n`. */
const REF = /^[\w.-]+\/[\w.-]+#\d+$/

/**
 * Each repository's newest planning run that ended done with an `order` list in its answer, newest
 * first: the order as the run gave it, not as `applyPlan` cut it to its candidates. The answer is
 * model-written, so the order keeps only `owner/repo#n` strings, each once at its first place, and
 * at most {@link PLAN_ORDER_MAX} of them. Only the repositories and issues whose project `sees`
 * lets through are given, cut before that maximum, so hidden issues never push out visible ones.
 */
export async function readPlanOrders(
  db: postgres.Sql,
  sees: (project: string) => boolean,
): Promise<PlanOrder[]> {
  const seesRef = (ref: string) => sees(projectOf(ref, ``, ``))
  const rows = await db<{ name: string; runId: string; endedAt: Date; order: unknown[] }[]>`
    SELECT DISTINCT ON (name) name, id AS "runId", ended_at AS "endedAt", result->'order' AS "order"
    FROM runs
    WHERE mode = ${RunMode.Plan} AND status = ${RunStatus.Done}
      AND starts_with(name, ${PLAN_NAME_PREFIX}) AND jsonb_typeof(result->'order') = 'array'
    ORDER BY name, ended_at DESC`
  return rows
    .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime())
    .map((row) => ({
      repo: row.name.slice(PLAN_NAME_PREFIX.length),
      runId: row.runId,
      endedAt: row.endedAt.toISOString(),
      order: [
        ...new Set(
          row.order.filter((ref): ref is string =>
            typeof ref === `string` && REF.test(ref) && seesRef(ref)
          ),
        ),
      ].slice(0, PLAN_ORDER_MAX),
    }))
    .filter((plan) => seesRef(`${plan.repo}#0`))
}
