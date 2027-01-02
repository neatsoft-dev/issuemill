/**
 * Records, for every pull request a merge pass logs a line about, the facts that pass read, what it
 * did, and what {@link nextStep} answers (docs/queue-pulls.md, "One decision per pull request").
 * It listens at the pass's own ports, so it asks GitHub, the CI and the start guard nothing.
 *
 * @module
 */
import { withDeadline } from "@spy4x/server/healthcheck"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { canceledWip, type Pipeline, pipelineRef, type RedKind } from "./ci-flake.ts"
import { gateOutdated, gatePassedHead, requiresMergeCommit } from "./gate-sweep.ts"
import { failureCategory } from "./failure.ts"
import {
  checkState,
  type GitHub,
  type MainCommit,
  type MergeView,
  pushedCommits,
  RED,
} from "./github.ts"
import {
  activeChecks,
  checksHold,
  currentChecks,
  deciding,
  type Issues,
  isWip,
  lastPushGreen,
  LeadState,
  MAIN_GREEN,
  MAX_MERGE_FAILURES,
  MAX_UNREAD_PIPELINES,
  type MergeCandidate,
  type MergeDeps,
  NO_CI,
  pushContext,
  RedAct,
  redChecks,
  snapshotRollup,
  splitApprovals,
  WIP,
} from "./merge-green.ts"
import { install } from "@server/engine-settings/install.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { repoOf } from "./refs.ts"
import {
  Base,
  Checks,
  Main,
  Mergeable,
  type NextStep,
  nextStep,
  type PullFacts,
  Push,
  Read,
  Step,
  stepOfLine,
  WaitFor,
} from "./next-step.ts"

/** One pull request of a pass, as {@link savePullSteps} stores it. */
export interface PullRow {
  facts: PullFacts
  /** Unknown when the log line names no known step. */
  did: NextStep | null
  /** `owner/repo#n`. */
  pr: string
  /** The commit its gate passed on. */
  head: string
  next: NextStep
}

/** How long a recorded step is kept after its last pass. */
export const PULL_STEPS_KEEP_MS = 21 * 24 * 60 * 60 * 1000

/** How long storing the steps of a pass may take, or wait for a lock. */
const SAVE_LIMIT_MS = 5000

type Snapshot = Awaited<ReturnType<GitHub[`mergeSnapshots`]>> extends Map<string, infer S> ? S
  : never

/** A shared read lacks the branch and labels, and may lack the last gate comment. */
function seenOf(pull: MergeView | Snapshot) {
  const { title, headRefOid: head, author } = pull
  const fresh = `baseRefName` in pull
  const comments = fresh ? pull.comments ?? [] : pull.comments.nodes
  const rollup = fresh ? pull.statusCheckRollup ?? [] : snapshotRollup(head, pull)?.checks ?? null
  const held = requiresMergeCommit(title, fresh ? pull.headRefName : ``) ||
    author?.login !== install().owner ||
    rollup?.some((check) => checkState(check) === `ACTION_REQUIRED`)
  return {
    read: fresh ? Read.Fresh : Read.Snapshot,
    state: pull.state,
    title,
    draft: pull.isDraft,
    head,
    byHand: held ||
      (fresh && pull.labels ? pull.labels.some(({ name }) => OWNER_LABELS.includes(name)) : null),
    mergeable: pull.mergeable,
    behind: pull.mergeStateStatus === `BEHIND`,
    gate: !fresh && pull.comments.pageInfo.hasNextPage ? undefined : gatePassedHead(comments),
    base: fresh ? pull.baseRefName : undefined,
    comments,
    rollup,
  }
}

/**
 * What the checks of a head say under its project's rule, in {@link checksHold}'s order, or `null`
 * when an errored wip check beside full ones may only have been canceled and the pass did not look.
 */
function checksOf(
  { rollup: all, head }: ReturnType<typeof seenOf>,
  pr: MergeCandidate,
  runs: ReadonlyMap<string, Pipeline>,
): Checks | null {
  if (!all) return null
  const rule = pr.checks
  const current = currentChecks(activeChecks(pr, all))
  if (!current.some((check) => !isWip(check))) {
    if (current.length) return Checks.OnlyWip
    if (rule.required.length) return Checks.None
    return checksHold(current, rule) === NO_CI ? Checks.NoCi : Checks.Green
  }
  const errored = current.find((check) => isWip(check) && checkState(check) === `ERROR`)
  const ref = errored && pipelineRef(errored.targetUrl ?? ``)
  const run = ref && runs.get(`${ref.id}/${ref.number}`)
  const rollup = errored && (!run || canceledWip(run, head))
    ? current.filter((check) => check !== errored)
    : current
  const rest = splitApprovals(rollup, rule)
  if (redChecks(rest.rollup)) return Checks.Red
  if (errored && !run) return null
  const why = checksHold(rest.rollup, rest.rule)
  if (rest.awaited.length > 0 && (why === null || why === NO_CI)) return Checks.Approval
  return why === null ? Checks.Green : Checks.Pending
}

/** What main is to merge on green's hold, which this must agree with. */
function mainOf(all: readonly MainCommit[]): Main {
  const commits = pushedCommits(all)
  const at = deciding(commits)
  if (at === null) return Main.Unread
  const { state } = commits[at]
  return state === MAIN_GREEN ? Main.Green : RED.includes(state!) ? Main.Red : Main.Unread
}

function pushOf(commits: readonly MainCommit[], name: string): Push {
  const checks = (commit: MainCommit) => commit.contexts.find((c) => c.context === name)
  if (!commits.some(checks)) return Push.None
  const state = commits[0] && checks(commits[0])?.state
  if (!state) return Push.Missing
  if (state === MAIN_GREEN) return Push.Green
  return RED.includes(state) ? Push.Red : Push.Pending
}

const MERGEABLE: Record<string, Mergeable> = {
  MERGEABLE: Mergeable.Yes,
  CONFLICTING: Mergeable.Conflict,
}

/** What one pass learned about one pull request so far. */
class Notes {
  seen?: ReturnType<typeof seenOf>
  base?: Awaited<ReturnType<GitHub[`pullBase`]>>
  updating = false
  ciFull = false
  failedRead = false
  staleTip = false
  needsBase = false
  redBase: boolean | null = null
  heldForMain?: boolean
  issues: Issues | null = null
  lead: LeadState | null = null
  acts = new Set<RedAct>()
  red: RedKind | null = null
  room: boolean | null = null
  overdue: boolean | null = null
  reposted?: boolean
  refused: boolean | null = null
  unread: boolean | null = null
  active = false
}

function baseOf(seen: Notes[`seen`], base: Notes[`base`]): Base | null {
  if (!base || seen?.base === undefined) return null
  if (seen.base !== base.main) return Base.Other
  return gateOutdated(seen.comments, seen.head, base.changedAt) ? Base.Changed : Base.Main
}

/** Whether its gate holds for the head it has now. */
function gatedOf({ head, gate }: ReturnType<typeof seenOf>, pr: MergeCandidate): boolean | null {
  if (head !== pr.head) return false
  return gate === undefined ? null : gate === head
}

/** Keep only states and counts in the replay input. In particular, drop branch and issue text. */
function factsOf(
  pr: MergeCandidate,
  { seen, base, acts, active, ...notes }: Notes,
  main: Pick<PullFacts, `main` | `push` | `lastPushGreen`> | undefined,
  runs: ReadonlyMap<string, Pipeline>,
): PullFacts {
  const checks = seen ? checksOf(seen, pr, runs) : null
  return {
    read: seen?.read ?? Read.None,
    open: seen ? seen.state === `OPEN` : null,
    gated: seen ? gatedOf(seen, pr) : null,
    draft: seen?.draft ?? null,
    wip: seen ? seen.title.startsWith(WIP) : null,
    byHand: seen?.byHand ?? null,
    base: baseOf(seen, base),
    mergeable: seen ? MERGEABLE[seen.mergeable] ?? Mergeable.Unknown : null,
    behind: seen?.behind ?? null,
    checks: active && checks === Checks.Red ? Checks.Pending : checks,
    main: main?.main ?? null,
    push: main?.push ?? null,
    mergeAll: !!pr.checks.mergeAll,
    lastPushGreen: main?.lastPushGreen ?? null,
    fixesRedMain: pr.fixesRedMain,
    stopped: pr.stopped !== null,
    merging: pr.checks.merging && !pr.checks.manualOnly,
    ...notes,
    acts: [...acts].sort((a, b) => a - b),
  }
}

/**
 * The ports of a merge pass over `toMerge` that also note what goes through them, and the rows
 * those notes make. A pull request's facts are those known when the pass logged what it did about
 * it: the first line that names a step, or its last line when none does. Lines after `rows` was
 * called, from work that goes on off the pass, are not recorded. A fact that cannot be noted stops
 * nothing: `rows` logs the category of the first failure.
 */
export function recordPulls(
  toMerge: readonly MergeCandidate[],
  ports: MergeDeps,
): { ports: MergeDeps; rows(): PullRow[]; waits(): Record<string, string> } {
  const candidates = new Map(toMerge.map((pr) => [pr.pr, pr]))
  const pushes = new Map(
    toMerge.map((pr) => [repoOf(pr.pr), pushContext(pr.checks, repoOf(pr.pr))]),
  )
  const byItem = Map.groupBy(toMerge, (pr) => pr.item)
  const notes = new Map<string, Notes>()
  const mains = new Map<string, Pick<PullFacts, `main` | `push` | `lastPushGreen`>>()
  const rows = new Map<string, PullRow>()
  const green = new Set<string>()
  const merged = new Set<string>()
  const runs = new Map<string, Pipeline>()
  let closed = false
  let failed: { error: unknown } | undefined
  const noting = (take: () => void) => {
    if (closed) return
    try {
      take()
    } catch (error) {
      failed ??= { error }
    }
  }
  const note = (pr: string): Notes => {
    const known = notes.get(pr)
    if (known) return known
    const blank = new Notes()
    notes.set(pr, blank)
    return blank
  }
  const seen = (ref: string, pull: MergeView | Snapshot) => {
    const view = note(ref).seen = seenOf(pull)
    const pr = candidates.get(ref)
    if (pr && view.state === `OPEN` && checksOf(view, pr, runs) === Checks.Green) green.add(ref)
  }
  const logged = (text: string) => {
    const [, ref, line] = /^merge-green: (\S+#\d+) (.+)$/.exec(text) ?? []
    const pr = candidates.get(ref)
    if (!pr || rows.get(ref)?.did) return
    const facts = factsOf(pr, note(ref), mains.get(ref.split(`#`)[0]), runs)
    if (facts.open && facts.checks === Checks.Green) green.add(ref)
    rows.set(ref, {
      pr: ref,
      head: pr.head,
      facts,
      next: nextStep(facts),
      did: stepOfLine(line),
    })
  }
  const github: Pick<
    GitHub,
    `mergeSnapshots` | `pullBase` | `mainCommits`
  > = {
    async mergeSnapshots(refs) {
      const pulls = await ports.github.mergeSnapshots(refs)
      noting(() => {
        for (const [ref, pull] of pulls) seen(ref, pull)
      })
      return pulls
    },
    async pullBase(ref) {
      const base = await ports.github.pullBase(ref)
      noting(() => note(ref).base = base)
      return base
    },
    async mainCommits(repo) {
      noting(() => mains.set(repo, { main: Main.Unread, push: null, lastPushGreen: null }))
      const commits = await ports.github.mainCommits(repo)
      noting(() => {
        const name = pushes.get(repo)!
        mains.set(repo, {
          main: mainOf(commits),
          push: pushOf(commits, name),
          lastPushGreen: lastPushGreen(commits, name),
        })
      })
      return commits
    },
  }
  return {
    ports: {
      ...ports,
      github: { ...ports.github, ...github },
      ci: {
        ...ports.ci,
        async pipeline(ref) {
          const run = await ports.ci.pipeline(ref)
          if (run) noting(() => runs.set(`${ref.id}/${ref.number}`, run))
          return run
        },
        async activeFull(repo, pr, head) {
          const active = await ports.ci.activeFull(repo, pr, head)
          noting(() => note(`${repo}#${pr}`).active = !!active)
          return active
        },
      },
      redHeads: {
        ...ports.redHeads,
        async claim(pr, head, act, item, batch) {
          const claimed = await ports.redHeads.claim(pr, head, act, item, batch)
          if (!claimed) noting(() => note(pr).acts.add(act))
          return claimed
        },
        async lead(pr, head, item, act) {
          const lead = await ports.redHeads.lead(pr, head, item, act)
          if (act === undefined || act === RedAct.Lead) noting(() => note(pr).lead = lead)
          return lead
        },
        async has(pr, head, act) {
          const has = await ports.redHeads.has(pr, head, act)
          // One of another commit, such as the default branch's tip, is not about this head.
          if (
            has && act !== RedAct.BaseTried && act !== RedAct.TrainFailed &&
            act !== RedAct.TrainCancelled
          ) {
            noting(() => note(pr).acts.add(act))
          }
          return has
        },
        async tally(pr, head, act) {
          const tally = await ports.redHeads.tally(pr, head, act)
          noting(() => {
            if (act === RedAct.MergeFailed) note(pr).refused = tally.count >= MAX_MERGE_FAILURES
            if (act === RedAct.PipelineUnread) note(pr).unread = tally.count >= MAX_UNREAD_PIPELINES
          })
          return tally
        },
      },
      room: {
        ...ports.room,
        async why(item) {
          const why = await ports.room.why(item)
          noting(() => {
            for (const pr of byItem.get(item) ?? []) note(pr.pr).room = why === null
          })
          return why
        },
      },
      inspected: (pr, view) => noting(() => seen(pr, view)),
      observed: (pr, { merged: landed, ...facts }) =>
        noting(() => {
          if (landed) merged.add(pr.split(`#`)[0])
          Object.assign(note(pr), facts)
        }),
      log(text) {
        ports.log(text)
        noting(() => logged(text))
      },
    },
    waits() {
      const waits = new Map<string, string>()
      for (const { pr } of toMerge) {
        if (!green.has(pr)) continue
        const repo = pr.split(`#`)[0]
        if (merged.has(repo) || waits.has(repo)) continue
        const row = rows.get(pr)
        const did = row?.did
        waits.set(
          repo,
          !row
            ? `NoTurn`
            : !did
            ? `Other`
            : did.waitFor
            ? WaitFor[did.waitFor]
            : did.step === Step.Merge
            ? `MergeFailed`
            : Step[did.step],
        )
      }
      return Object.fromEntries(waits)
    },
    rows() {
      closed = true
      if (failed) report(ports.log, `pull-steps: a fact was not recorded`, failed)
      return [...rows.values()]
    },
  }
}

/**
 * Stores the rows of a pass. A row equal to its pull request's newest one only moves that one's
 * `last_at` and counts the pass, so a head that waits for hours is one row. Deletes what no pass
 * repeated for {@link PULL_STEPS_KEEP_MS}, also when there are no rows. Gives up after
 * {@link SAVE_LIMIT_MS}, so a locked table holds no pass.
 */
export async function savePullSteps(
  sql: postgres.Sql,
  rows: readonly PullRow[],
  now: Date,
  signal?: AbortSignal,
): Promise<void> {
  const oldest = new Date(now.getTime() - PULL_STEPS_KEEP_MS)
  const added = rows.map(({ pr, head, facts, next, did }) => ({
    id: uuidV7(),
    pr,
    head,
    facts,
    next_step: next.step,
    next_wait: next.waitFor,
    did_step: did?.step ?? null,
    did_wait: did?.waitFor ?? null,
  }))
  await sql.begin(async (tx) => {
    signal?.throwIfAborted()
    // The dispatcher can need its other connection while holding a lock. Drop a contended save.
    await tx`SELECT set_config('lock_timeout', '1ms', true),
      set_config('statement_timeout', ${String(SAVE_LIMIT_MS)}, true)`
    signal?.throwIfAborted()
    await tx`
      WITH added AS (
        SELECT * FROM jsonb_to_recordset(${sql.json(added as never)}) AS a(id UUID, pr TEXT,
          head TEXT, facts JSONB, next_step SMALLINT, next_wait SMALLINT, did_step SMALLINT,
          did_wait SMALLINT)
      ), repeated AS (
        UPDATE pull_steps s SET last_at = ${now}, passes = s.passes + 1
        FROM added a
        WHERE s.id = (SELECT id FROM pull_steps WHERE pr = a.pr ORDER BY last_at DESC, id DESC LIMIT 1)
          AND s.last_at >= ${oldest}
          AND (s.head, s.facts, s.next_step, s.next_wait, s.did_step, s.did_wait)
            IS NOT DISTINCT FROM (a.head, a.facts, a.next_step, a.next_wait, a.did_step, a.did_wait)
        RETURNING s.pr
      ), old AS (
        DELETE FROM pull_steps WHERE last_at < ${oldest}
      )
      INSERT INTO pull_steps (id, pr, head, facts, next_step, next_wait, did_step, did_wait,
        at, last_at)
      SELECT a.id, a.pr, a.head, a.facts, a.next_step, a.next_wait, a.did_step, a.did_wait,
        ${now}, ${now}
      FROM added a WHERE a.pr NOT IN (SELECT pr FROM repeated)`
  })
}

/** A failed diagnostic must not escape into a pass, even if the logger itself fails. */
function report(log: (line: string) => void, what: string, failure?: { error: unknown }) {
  try {
    log(failure ? `${what}: ${failureCategory(failure.error)}` : what)
  } catch {
    // There is nowhere else to report it.
  }
}

/** The merge pass can finish after another tick starts. Only update the pass that sent it. */
export async function storeMergeWaits(
  sql: postgres.Sql,
  tickId: string | undefined,
  waits: Record<string, string>,
  log: (line: string) => void,
) {
  if (!tickId || !Object.keys(waits).length) return
  try {
    // Added to what another repository's pass of the same tick stored.
    const write = sql`UPDATE tick_passes
      SET merge_waits = COALESCE(merge_waits, '{}'::jsonb) || ${sql.json(waits)}
      WHERE tick_id = ${tickId}`
    await withDeadline(write, SAVE_LIMIT_MS, () => write.cancel().catch(() => {}))
  } catch (error) {
    report(log, `dispatcher: merge waits not saved`, { error })
  }
}

interface Save {
  /** The rows that wait, one per pull request. */
  rows: Map<string, PullRow>
  done: Promise<void>
}

/** The newest save of each database, and the one that waits for the save before it. */
const saving = new WeakMap<postgres.Sql, Promise<void>>()
const waiting = new WeakMap<postgres.Sql, Save>()

/**
 * Saves the rows one save at a time: rows that arrive while one runs wait in the next one, the
 * newest of a pull request winning. A pass never waits for a save. Never rejects.
 */
export function storePullSteps(
  sql: postgres.Sql,
  rows: readonly PullRow[],
  now: () => Date,
  log: (line: string) => void,
): Promise<void> {
  const queued = waiting.get(sql)
  const batch = queued?.rows ?? new Map<string, PullRow>()
  for (const row of rows) batch.set(row.pr, row)
  if (queued) return queued.done
  const save = async () => {
    waiting.delete(sql)
    try {
      const limit = new AbortController()
      const writing = savePullSteps(sql, [...batch.values()], now(), limit.signal)
      await withDeadline(writing, SAVE_LIMIT_MS, () => limit.abort())
    } catch (error) {
      report(log, `dispatcher: pull steps not saved`, { error })
    }
  }
  const running = saving.get(sql)
  const done: Promise<void> = (running ? running.then(save) : save()).then(() => {
    if (saving.get(sql) === done) saving.delete(sql)
  })
  saving.set(sql, done)
  if (running) waiting.set(sql, { rows: batch, done })
  return done
}
