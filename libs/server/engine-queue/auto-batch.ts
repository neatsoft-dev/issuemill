/** One durable combined review and CI run per repository. No pass waits for either. */
import type postgres from "postgres"
import { RunStatus } from "@server/engine-runs/run.ts"
import { type batchGit, type BatchPlan, MergeUnconfirmed } from "./batch-git.ts"
import { retireBatches } from "./batch-repair.ts"
import type { ReviewResult } from "./batch-review.ts"
import type { MergedPull } from "./close-out.ts"
import type { MergeCandidate } from "./merge-green.ts"
import { READ_POOL, readRepos } from "./github.ts"

interface Source extends MergedPull {
  builtFor: string | null
}

/** Save the exact source close-outs before the merge can remove them from the next gate sweep. */
interface Active {
  plan: BatchPlan
  sources: Source[]
  required: string[]
  review: string | null
  pr: number | null
  started: number
  failures: number
  /** Persist before sending the merge request. A timeout cannot tell us whether it landed. */
  reconciling?: boolean
  /** Only an answer from GitHub lifts a known owner hold, never a failed read. */
  ownerHeld?: boolean
  /**
   * A change this plan left out, which goes first once this batch lands or its code is rejected. A
   * review that could not judge drops it: a change on `alone` gets the next turn instead.
   */
  turn?: Turn
}

interface Turn {
  pr: string
  head: string
}

/** Keep only local run references. A rollback to a rejected head must remain blocked. */
export interface Rejection extends Turn {
  run: string
  base: string
  combined: string
  repairable: boolean
}

/** A batch given up on and not yet retired: the next cleanup waits until `after`. */
export interface Leftover {
  plan: BatchPlan
  pr: number | null
  after?: number
}

/** What a repository's state keeps through every save, whether a plan or a cooldown. */
export interface Kept {
  rejected?: Rejection[]
  cleanup?: Leftover[]
  /** The `pr@head` set of the last combined review that failed. */
  refused?: string[]
  /** `pr@head` of each change a combined review could not judge: it merges on its own. */
  alone?: string[]
}

export type BatchState = (Active | { retryAt: number; turn?: Turn }) & Kept
type Save = (state: BatchState | null) => Promise<void>
type Lane = (state: BatchState | null, save: Save) => Promise<void>

export interface BatchPorts {
  pending(): Promise<string[]>
  locked(repo: string, run: Lane): Promise<void>
  /** `required` null does not compare the project's required checks. */
  enabled(
    project: string,
    required: string[] | null,
    items: string[],
    repair?: boolean,
  ): Promise<boolean>
  git: ReturnType<typeof batchGit>
  review(
    project: string,
    plan: BatchPlan,
    previous: string | null,
    poll?: boolean,
  ): Promise<ReviewResult>
}

/**
 * All lanes of one sweep share this reserved session. A competing dispatcher must skip the
 * repository, including its singles. Writes commit independently before each external effect.
 */
export function batchStore(db: postgres.ReservedSql, now: () => Date) {
  return {
    async pending() {
      const rows = await db<{ repo: string }[]>`SELECT repo FROM queue_batches b
        JOIN queue_projects p ON p.project = split_part(b.repo, '/', 2)
        JOIN project_accounts a ON a.project = p.project
        JOIN groups g ON g.id = a.group_id AND g.deleted_at IS NULL
        WHERE (state ? 'plan' OR state ? 'cleanup') AND NOT shadow AND merge_on_green
          AND NOT EXISTS (SELECT FROM project_stops s WHERE s.project = p.project)
          AND NOT EXISTS (SELECT FROM engine_pause WHERE until IS NULL OR until > ${now()})`
      return rows.map(({ repo }) => repo)
    },
    async locked(repo: string, run: Lane) {
      const key = `queue-batch:${repo}`
      const [row] = await db`SELECT pg_try_advisory_lock(hashtextextended(${key},0)) AS won`
      if (!row.won) return
      try {
        const [saved] = await db<
          { state: BatchState }[]
        >`SELECT state FROM queue_batches WHERE repo = ${repo}`
        await run(saved?.state ?? null, async (state) => {
          if (!state) await db`DELETE FROM queue_batches WHERE repo = ${repo}`
          else {
            const json = JSON.stringify(state)
            await db`INSERT INTO queue_batches (repo, state) VALUES (${repo}, ${json}::text::jsonb)
              ON CONFLICT (repo) DO UPDATE SET state = excluded.state`
          }
        })
      } finally {
        await db`SELECT pg_advisory_unlock(hashtextextended(${key},0))`
      }
    },
    async enabled(project: string, required: string[] | null, items: string[], repair = false) {
      const rows = await db`SELECT 1 FROM queue_projects p JOIN project_accounts a USING (project)
        JOIN groups g ON g.id = a.group_id AND g.deleted_at IS NULL
        WHERE project = ${project} AND NOT shadow AND merge_on_green
          AND (${required}::text[] IS NULL OR required_checks = ${required}::text[])
          AND NOT EXISTS (SELECT FROM project_stops WHERE project = p.project)
          AND NOT EXISTS (SELECT FROM engine_pause WHERE until IS NULL OR until > ${now()})
          AND (NOT ${repair} OR NOT EXISTS (SELECT FROM asks WHERE issue = ANY(${items}::text[])
            AND closed_at IS NULL AND answered_at IS NULL AND kind IN ('action','decision','manual','question')))
          AND NOT EXISTS (SELECT FROM runs WHERE status = ${RunStatus.Running} AND issue = ANY(${items}::text[]))
          AND NOT EXISTS (SELECT FROM engine_runs WHERE status = 'running' AND issue = ANY(${items}::text[]))`
      return rows.length > 0
    },
  }
}

interface Sweep {
  repo: string
  /** Changed in place; the lane's `save` persists it. */
  kept: Kept
  publishing(): void
  ready: MergeCandidate[]
  /** The PRs this pass has not settled: `ready`, and those GitHub cannot judge yet. */
  unsettled: ReadonlySet<MergeCandidate>
  /** The PRs GitHub did not return this pass, to the sweep or to the lane. */
  unread: ReadonlySet<string>
  inspect(pr: MergeCandidate, base?: string): Promise<Source | null>
  /**
   * Whether a fresh read shows an owner label on `pr`, or `manual` on one of its open issues.
   * Throws when `pr` or an issue cannot be read.
   */
  ownerHeld(pr: MergeCandidate): Promise<boolean>
  refresh(): void
  close(source: Source): Promise<void>
  pace(pr: string, required: readonly string[]): Promise<string | undefined>
  now(): Date
  log(line: string): void
  stopped(): Promise<boolean>
}

/** The `pr@head` form `refused` and `alone` are kept in. */
export const members = (included: BatchPlan[`included`]) =>
  included.map(({ pr, head }) => `${pr}@${head}`)

export const MAX_AGE = 2 * 60 * 60_000
export const RETRY_AFTER = 30 * 60_000

/**
 * True reserves this pass for the batch. A failed, stale or expired batch gives singles a turn
 * immediately and a cooldown prevents the same broken combination from starving them. With no
 * cooldown and no turn, a ready change on `alone` gets the turn before the next plan.
 */
export async function autoBatch(
  ports: BatchPorts,
  state: BatchState | null,
  save: Save,
  sweep: Sweep,
): Promise<boolean> {
  const { repo, kept, ready, inspect, now } = sweep
  const project = repo.split(`/`)[1]
  const log = (message: string) => sweep.log(`merge-green: ${repo} batch: ${message}`)
  const alone = new Set(kept.alone)
  const isAlone = ({ pr, head }: MergeCandidate) => alone.has(`${pr.split(`#`)[1]}@${head}`)
  const batchable = (pr: MergeCandidate) => pr.checks.merging && pr.checks.required.length > 0
  if (state && `retryAt` in state) {
    // With no cooldown and no turn, a change that must merge on its own goes before a new plan.
    // Otherwise batches that keep naming changes would never let those merge.
    if (state.retryAt === 0) {
      for (const candidate of ready) {
        if (!isAlone(candidate) || !batchable(candidate)) continue
        if (await sweep.ownerHeld(candidate).catch(() => true)) continue
        state.turn = { pr: candidate.pr, head: candidate.head }
        state.retryAt = now().getTime() + MAX_AGE
        await save(state)
        log(`#${candidate.pr.split(`#`)[1]} merges on its own before the next batch`)
        return false
      }
    }
    const { turn } = state
    const waiting = turn &&
      [...sweep.unsettled].find((r) => r.pr === turn.pr && r.head === turn.head)
    // A left-out change's wait ends early once it has landed, moved or been held. GitHub calls it
    // UNKNOWN for minutes after the batch merges, which must not end it. It is read again only
    // for an owner hold, which neither a snapshot nor an UNKNOWN answer shows.
    if (
      now().getTime() < state.retryAt &&
      (!turn || (waiting && !await sweep.ownerHeld(waiting).catch(() => false)))
    ) return false
    state = null
  }
  const { git } = ports
  let batch = state
  let publishing = false
  const hold = async (active: Active) => {
    log(`#${active.pr} held by owner label`)
    if (!active.ownerHeld) {
      active.ownerHeld = true
      await save(active)
    }
    return true
  }
  const required = [...(ready[0]?.checks.required ?? batch?.required ?? [])]
  const items = ready.map((pr) => pr.item)
  const enabled = async () =>
    !await sweep.stopped() && await ports.enabled(project, required, items)
  const waitFor = (pr: string) => {
    log(`could not read ${pr}, the batch waits`)
    return true
  }
  // A PR GitHub did not return is not one that left the batch: keep it, up to its two hours.
  if (batch && now().getTime() - batch.started < MAX_AGE) {
    const missing = batch.plan.included.map(({ pr }) => `${repo}#${pr}`)
      .find((pr) => sweep.unread.has(pr))
    if (missing) return waitFor(missing)
  }
  const fallback = async () => {
    sweep.refresh()
    // An unsupported or failed plan can use the entire pass. Leave time for singles next time.
    if (!batch) await save({ retryAt: now().getTime() + RETRY_AFTER })
    return !await enabled()
  }
  const release = async (why: string, merged = false) => {
    log(why)
    if (!await enabled()) return true
    if (batch?.review === `failed`) kept.refused = members(batch.plan.included)
    if (batch) {
      if (merged) {
        for (const source of batch.sources) await sweep.close(source)
      } else await git.cleanup(batch.plan, batch.pr)
    }
    const time = now().getTime()
    const turn = batch?.turn
    // A merge waits only for a left-out change, long enough for main's push check, which holds
    // singles and can take over an hour. A failure released here cools down, with no turn.
    const next = !merged
      ? { retryAt: time + RETRY_AFTER }
      : turn
      ? { retryAt: time + MAX_AGE, turn }
      : null
    // A landed batch is over once its sources are closed out: a branch that cannot be removed
    // is saved as a leftover first, so it never keeps the repository.
    if (merged && batch) {
      kept.cleanup = [...kept.cleanup ?? [], { plan: batch.plan, pr: batch.pr }]
    }
    await save(next)
    if (merged) await retireBatches(ports, repo, kept, next, save, now(), sweep.log)
    return merged || await fallback()
  }
  try {
    const eligible = ready.filter((pr) => batchable(pr) && !isAlone(pr))
    if (batch?.pr) {
      const status = await git.status(batch.plan, batch.pr, batch.required)
      if (status === `held`) return await hold(batch)
      batch.ownerHeld = false
      if (status === `merged`) {
        // A merge by the owner's hand keeps its sources like the dispatcher's own.
        batch.reconciling = true
        return await release(`resuming close-out`, true)
      }
      batch.reconciling = false
      if (batch.failures >= 3) return await release(`merge retry limit reached`)
      if (status === `failed`) return await release(`combined checks failed`)
      if (
        now().getTime() - batch.started < MAX_AGE && status === `pending` &&
        batch.plan.included.every(({ pr, head }) =>
          eligible.some((r) => r.pr === `${repo}#${pr}` && r.head === head)
        )
      ) {
        log(`#${batch.pr} waiting for CI`)
        return true
      }
    }
    if (batch && now().getTime() - batch.started >= MAX_AGE) return await release(`expired`)
    if (eligible.length < 2) return batch ? await release(`sources no longer eligible`) : false
    const sources = new Map<number, Source>()
    const selected = batch?.plan.included
    let page = eligible
    if (selected) {
      page = eligible.filter((r) =>
        selected.some((s) => r.pr === `${repo}#${s.pr}` && s.head === r.head)
      )
    } else if (eligible.length > READ_POOL) {
      // Titles only guide reads. The planner checks pinned paths. Keep one ordinary source
      // and preserve queue order so the first change left out still gets its turn.
      const hints = new Set(eligible.filter((r) => /^test(?:\([^)]+\))?:/.test(r.title)))
      if (hints.size >= 2 && hints.size < eligible.length) {
        const ordinary = eligible.filter((r) => !hints.has(r))
        const keep = new Set([...hints].slice(0, READ_POOL - 1))
        for (const r of ordinary.slice(0, READ_POOL - keep.size)) keep.add(r)
        page = eligible.filter((r) => keep.has(r))
      }
    }
    page = page.slice(0, READ_POOL)
    if (batch?.pr) {
      // A published batch gets one fresh source inspection, after the combined CI read.
      for (const source of batch.sources) {
        if (page.some((r) => r.pr === source.pr)) {
          sources.set(Number(source.pr.split(`#`)[1]), source)
        }
      }
    } else {
      for await (const [pr, result] of readRepos(page, (source) => inspect(source))) {
        if (result.status === `rejected` && state) return waitFor(pr.pr)
        if (result.status !== `fulfilled` || !result.value) continue
        sources.set(Number(pr.pr.split(`#`)[1]), result.value)
      }
    }
    if (sources.size < 2) return batch ? await release(`source hold`) : await fallback()
    if (!await enabled()) return true
    if (!batch) {
      const plan = await git.plan(project, required, [...sources.keys()])
      if (!plan) return await fallback()
      // Batches go before singles, so a change left out of this one gets a turn after it.
      const left = ready.find((r) => {
        const number = Number(r.pr.split(`#`)[1])
        return (isAlone(r) && batchable(r)) ||
          (sources.has(number) && !plan.included.some(({ pr }) => pr === number))
      })
      batch = {
        turn: left && { pr: left.pr, head: left.head },
        plan,
        required,
        sources: [],
        review: null,
        pr: null,
        started: now().getTime(),
        failures: 0,
      }
    }
    const { plan, pr } = batch
    if (
      plan.repo !== repo || plan.included.length < 2 ||
      plan.included.some(({ pr, head }) => sources.get(pr)?.head !== head) ||
      JSON.stringify(required) !== JSON.stringify(batch.required)
    ) return await release(`stale plan`)
    batch.sources = plan.included.map(({ pr }) => sources.get(pr)!)
    await save(batch)
    if (batch.review !== `passed`) {
      if (batch.review === `failed` || batch.review === `unavailable`) {
        return await release(`combined review ${batch.review}`)
      }
      const refused = new Set(kept.refused)
      if (
        !batch.review && refused.size === plan.included.length &&
        members(plan.included).every((member) => refused.has(member))
      ) return await release(`combined review already failed on these heads`)
      const result = await ports.review(project, plan, batch.review)
      // Existing code runs are polled under the lane lock before singles can act.
      if (result && typeof result !== `string`) return true
      batch.review = result
      if (batch.review === `failed` || batch.review === `unavailable`) {
        return await release(`combined review ${batch.review}`)
      }
      await save(batch)
      if (batch.review !== `passed`) {
        log(`waiting for combined review`)
        return true
      }
    }
    if (!pr) {
      const held = await sweep.pace(batch.sources[0].pr, required)
      if (held) {
        log(held)
        return true
      }
    }
    if (!await git.valid(plan, required, pr ?? undefined)) {
      return await release(`base or source changed`)
    }
    if (!pr) {
      if (!await enabled()) return true
      publishing = true
      sweep.publishing()
      batch.pr = await git.publish(plan)
      await save(batch)
      log(`published #${batch.pr}`)
      return true
    }
    const status = await git.status(plan, pr, required)
    if (status === `held`) return await hold(batch)
    if (status === `pending`) return true
    if (status === `failed`) return await release(`checks changed`)
    if (status === `green`) {
      // Source gates and issue ownership can change while the combined checks are read.
      sweep.refresh()
      const fresh: Source[] = []
      for await (const [pr, result] of readRepos(page, (source) => inspect(source, plan.base))) {
        if (result.status === `rejected`) return waitFor(pr.pr)
        if (result.value) fresh.push(result.value)
      }
      if (fresh.length < page.length) return await release(`source hold`)
      batch.sources = fresh
      batch.reconciling = true
      await save(batch)
      if (!await enabled()) return true
      await git.merge(plan, pr, required)
    }
    return await release(`#${pr} merged`, true)
  } catch (error) {
    log(`operation failed: ${error instanceof Error ? error.message : error}`)
    if (!batch) return await fallback()
    // GitHub answered, so the PR is merged and a label no longer holds it.
    if (error instanceof MergeUnconfirmed) batch.ownerHeld = false
    if (batch.ownerHeld) return true
    if (++batch.failures < 3 || batch.reconciling) {
      await save(batch)
      return true
    }
    if (!await enabled()) return true
    kept.cleanup = [...kept.cleanup ?? [], { plan: batch.plan, pr: batch.pr }]
    const cooldown = { retryAt: now().getTime() + RETRY_AFTER }
    await save(cooldown)
    await retireBatches(ports, repo, kept, cooldown, save, now(), sweep.log)
    // A detached publication still owns the lock. Singles must run on a fresh pass.
    return publishing || await fallback()
  }
}
