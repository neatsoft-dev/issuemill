/**
 * The starter (docs/queue-dispatch.md, "When a pass runs"): after a tick has committed, it starts one
 * lead run for each `start` and each `continue` decision, and one planning run for each `plan`
 * decision, through the run lifecycle
 * (`@server/engine-runs`). Only the dispatcher calls it; `engine:tick` records its decisions and
 * starts nothing. Every machine access is a port, so the tests run no process. Nothing throws out
 * of a pass: a refusal or a failure is one log line.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type FollowUpCause, RunMode } from "@domain/engine"
import {
  BRIEF_LESSON_KINDS,
  type LessonGroup,
  lessonLines,
} from "@server/engine-lessons/lessons.ts"
import { BRIEF_MAX_BYTES } from "@server/engine-runs/flags.ts"
import type { Outcome, StartInput } from "@server/engine-runs/+lib.ts"
import type { IssueThread } from "./github.ts"
import type { LoadSignals } from "./load-hold.ts"
import type { launchClaims } from "./launches.ts"
import type { ParkedStart, RecordedRelation } from "./mirror.ts"
import { MODELS } from "./parked.ts"
import { byteLength, candidateTexts, firstLines } from "./plan-texts.ts"
import { checkoutOf, install, isOwnRef } from "@server/engine-settings/install.ts"
import { type Decision, DecisionKind, type PlanStart, type QueueItem } from "./queue.ts"
import { ORIGIN_LABELS } from "./issue-origin.ts"
import { ISSUE_REF, repoOf } from "./refs.ts"

/** The old engine's service: while it may be running, the new engine starts nothing. */
export const OLD_ENGINE_UNIT = `runs-dashboard.service`
/** The states of {@link OLD_ENGINE_UNIT} that allow a start. Any other output refuses it. */
const STOPPED_STATES = [`inactive`, `failed`]

/** The text every lead run's brief starts with. */
export const LEAD_BRIEF_FILE = new URL(`./lead-brief.md`, import.meta.url)

/** A lead run's limits: the deadline in seconds, the budget in micro-dollars, and its turns. */
export const LEAD_DEADLINE_SEC = 10_800
export const LEAD_BUDGET_MICROS = 100_000_000
export const LEAD_MAX_TURNS = 99_999
/** How long a claim holds its item: the run's deadline plus 15 minutes, as in the old engine. */
export const LEAD_LEASE_MS = (LEAD_DEADLINE_SEC + 900) * 1000

/** The text every planning run's brief starts with. */
export const PLAN_BRIEF_FILE = new URL(`./plan-brief.md`, import.meta.url)

/** A planning run's limits, as the old engine's: 20 minutes, $5 and 40 turns. */
export const PLAN_DEADLINE_SEC = 1_200
export const PLAN_BUDGET_MICROS = 5_000_000
export const PLAN_MAX_TURNS = 40
/** The most bytes a planning brief's list of issues that are no candidates takes. */
export const OTHER_ISSUES_MAX_BYTES = 100_000

/** A repository the starter plans: `owner/name`, each part a plain folder name. */
const REPO = /^[\w.-]+\/[\w.-]+$/

/** The longest GitHub-sourced value a brief or a log line carries. */
const LINE_MAX = 500

/** What a brief reads from an item's queue row. */
export type BriefItem = Pick<QueueItem, `issue` | `title` | `source` | `reason` | `handoff`>

/** What the starter needs from the machine. */
export interface StarterDeps extends ReturnType<typeof launchClaims> {
  /** What `systemctl --user is-active` printed for {@link OLD_ENGINE_UNIT}; throws if it never ran. */
  oldEngineState(): Promise<string>
  /**
   * Why the deploy marker or hold refuses starts (`deployRefusalAt`, `deploy-marker.ts`), or
   * `null` when neither does; throws when it cannot tell.
   */
  deployRefusal(): Promise<string | null>
  /** The text of {@link LEAD_BRIEF_FILE}. */
  leadBrief(): Promise<string>
  /** The item's queue row as it stands after the commit, or `null` when it is gone. */
  readItem(issue: string): Promise<BriefItem | null>
  /** Claims the queued item for the run `runId`; answers false when it is not queued any more. */
  claim(issue: string, runId: string, leaseUntil: Date, now: Date): Promise<boolean>
  /** Queues again the item the run `runId` claimed. */
  giveBack(runId: string): Promise<void>
  /** The parked run `id` from its own row, or `null` when it is no longer parked with a handoff. */
  readParked(id: string): Promise<ParkedStart | null>
  /** Records that the run `runId` continues `parkedId`; false when another run did already. */
  claimParked(parkedId: string, runId: string, now: Date): Promise<boolean>
  /** The text of {@link PLAN_BRIEF_FILE}. */
  planBrief(): Promise<string>
  /** Records `refs` as `repo`'s planning input; false when a start was claimed too recently. */
  claimPlan(repo: string, refs: readonly string[], now: Date): Promise<boolean>
  /** The relations already recorded from the candidates `refs`. */
  readRelations(refs: readonly string[]): Promise<RecordedRelation[]>
  /** The owner's open issues of `repo` with the owner's text alone (`GitHub.ownIssueThreads`). */
  readThreads(repo: string): Promise<IssueThread[]>
  /**
   * Closes the `runs` rows left running by a unit that died before `finish`, then settles the ended
   * runs whose queue item is still claimed.
   */
  closeDeadRuns(): Promise<void>
  /**
   * The load signals for the lead briefs; a starting pass passes the tick's, so a signal the tick
   * read is not read again (`startingPass`, `dispatcher.ts`).
   */
  signals: LoadSignals
  /** The open lessons by kind, most minutes first (`lessonKinds`, `engine-lessons`). */
  openLessons(): Promise<LessonGroup[]>
  /** Best-effort: ensures `labels` exist in `repo` before a lead run starts. */
  ensureLabels?(repo: string, labels: readonly string[]): Promise<void>
  /** Starts one run through the lifecycle. */
  start(input: StartInput): Promise<Outcome>
  now(): Date
  /** The home folder. */
  home: string
  log(line: string): void
}

/**
 * `text` on one line, at most {@link LINE_MAX} characters: GitHub writes titles and sources, and a
 * line break in one could otherwise add a section of its own to the brief.
 */
export const oneLine = (text: string) =>
  text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ` `).trim().slice(0, LINE_MAX)

const messageOf = (error: unknown) =>
  oneLine(error instanceof Error ? error.message : String(error))

/** The old engine's state from `exec`; throws when `systemctl` never ran or was killed. */
export async function oldEngineState(
  exec: (argv: string[]) => Promise<RunCommandResult>,
): Promise<string> {
  const done = await exec([`systemctl`, `--user`, `is-active`, OLD_ENGINE_UNIT])
  if (done.code < 0 || done.signal) throw new Error(done.error ?? `systemctl did not finish`)
  return done.stdout
}

/** Why `output` of `systemctl is-active` refuses a start, or `null` when the old engine is stopped. */
export function refusal(output: string): string | null {
  const state = output.replace(/\n$/, ``)
  if (STOPPED_STATES.includes(state)) return null
  return state ? `${OLD_ENGINE_UNIT} is "${oneLine(state)}"` : `${OLD_ENGINE_UNIT} printed no state`
}

/** What every lead brief of one pass shares, read once at start time. */
export interface PassFacts {
  /** The `- Load:` line, or `null` when no signal could be read. */
  load: string | null
  /** The `## Open lessons` section's body. */
  lessons: string
}

/** What a lead brief says about why its run starts, from the tick's decision. */
export interface StartWhy {
  /** The decision's reason, or `null` for a start outside the queue. */
  why: string | null
  /** The claim on the issue is stale. */
  stale: boolean
  /** The merge it waited on went green. */
  mergeRun: boolean
}

/** A start outside the queue: its item's reason says why. */
export const NO_WHY: StartWhy = { why: null, stale: false, mergeRun: false }

/**
 * The lines a merge run's and a stale claim's brief carry. The merge run's says when it may deploy,
 * as the tick's hold does (`close-out-main.ts`).
 */
export const MERGE_RUN_LINE =
  `- Merge run: the checks it waited on are green (the handoff names them); merge any PR it names, do the close-out and the after steps only. It runs outside its project's lead limit. Right before a deploy, read the newest push pipeline of \`main\` in the repository you deploy: deploy only when it is green on the commit you deploy, or when that \`main\` has no push pipeline at all; otherwise deploy nothing, say so in \`summary\`, and end \`parked\` with a \`merge\` entry for a merged PR of that repository, with its full \`head\`, whose \`after\` holds the steps left, so the tick starts this run again once that \`main\` is green.`
export const STALE_CLAIM_LINE =
  `- Claim: stale (\`in-progress\`, no commit or new claim for 24 hours); resume it, see the brief`

/** The note `## Open lessons` carries when they could not be read. */
export const LESSONS_UNREAD = `Could not be read this pass.`

/**
 * The `- Load:` line: `- Load: host CPU pressure 12% (60 s average), CI backlog 2 pending (at the
 * tick)`, without each part that is `null`, or `null` when both are. The old engine's line reads
 * the user's processes only and says `user CPU pressure`.
 */
export function loadLine(pressure: number | null, ciPending: number | null): string | null {
  const parts = [
    ...(pressure === null ? [] : [`host CPU pressure ${pressure}% (60 s average)`]),
    ...(ciPending === null ? [] : [`CI backlog ${ciPending} pending`]),
  ]
  return parts.length ? `- Load: ${parts.join(`, `)} (at the tick)` : null
}

/** `read`'s value, or `null` when it throws: a signal that cannot be read is left out. */
const orNull = async <T>(read: () => Promise<T | null>): Promise<T | null> => {
  try {
    return await read()
  } catch {
    return null
  }
}

/**
 * The facts every lead brief of a pass shares: the load and the project's open lessons, the
 * {@link BRIEF_LESSON_KINDS} kinds with the most minutes. The load comes from `deps.signals`, which
 * in a starting pass are the tick's own reads, so nothing the tick read is asked again. Neither
 * read fails a start: a signal that cannot be read is left out, and lessons that cannot be read
 * leave {@link LESSONS_UNREAD}.
 */
export async function passFacts(
  deps: Pick<StarterDeps, `signals` | `openLessons` | `log`>,
): Promise<PassFacts> {
  const load = loadLine(
    await orNull(() => deps.signals.pressure()),
    await orNull(() => deps.signals.ciPending()),
  )
  try {
    return {
      load,
      lessons: lessonLines((await deps.openLessons()).slice(0, BRIEF_LESSON_KINDS)),
    }
  } catch (error) {
    deps.log(`starter: open lessons not read: ${messageOf(error)}`)
    return { load, lessons: LESSONS_UNREAD }
  }
}

/**
 * The brief of `item`'s lead run: the shared text, `## Your issue` with the item, why it starts now,
 * whether it is a merge run, the load and whether its claim is stale, then the handoff the last run
 * stored, its lines kept as written, and `## Open lessons`. Every GitHub-written value is on one line.
 */
export function leadBriefText(
  brief: string,
  item: BriefItem,
  start: StartWhy,
  facts: PassFacts,
): string {
  const lines = [
    `- Issue: ${oneLine(item.issue)}`,
    `- Title: ${oneLine(item.title)}`,
    `- Source: ${oneLine(item.source)}`,
    ...(item.reason ? [`- Where an earlier run left it: ${oneLine(item.reason)}`] : []),
    ...(start.why ? [`- Why now: ${oneLine(start.why)}`] : []),
    ...(start.mergeRun ? [MERGE_RUN_LINE] : []),
    ...(facts.load ? [facts.load] : []),
    ...(start.stale ? [STALE_CLAIM_LINE] : []),
  ]
  const handoff = item.handoff ? [`## The last run's handoff`, item.handoff] : []
  return [
    brief.trim(),
    `## Your issue`,
    lines.join(`\n`),
    ...handoff,
    `## Open lessons`,
    facts.lessons,
  ].join(`\n\n`)
}

/** Resolve the assignment before preparing a brief or taking a claim. */
function leadFolder(issue: string, cwd?: string): string {
  const repo = ISSUE_REF.exec(issue)?.[1]
  if (!repo || !isOwnRef(issue)) throw new Error(`Invalid lead issue ${oneLine(issue)}`)
  const checkout = checkoutOf(repo)
  const root = install().codeRoot
  if (cwd === undefined || cwd === root) return checkout
  const folder = checkout.slice(root.length + 1)
  if (cwd === checkout || cwd.startsWith(`${root}/worktrees/${folder}/`)) return cwd
  throw new Error(`The parked folder does not match ${repo}`)
}

/** The run that works on `item`. */
export const leadInput = (
  item: BriefItem,
  brief: string,
  start: StartWhy,
  facts: PassFacts,
): StartInput => ({
  name: `lead ${item.issue}`,
  issue: item.issue,
  mode: RunMode.Lead,
  model: `opus`,
  effort: `medium`,
  cwd: leadFolder(item.issue),
  deadlineSec: LEAD_DEADLINE_SEC,
  budgetMicros: LEAD_BUDGET_MICROS,
  maxTurns: LEAD_MAX_TURNS,
  allow: [],
  brief: leadBriefText(brief, item, start, facts),
})

/**
 * The brief of the run that continues `parked`: the shared text, the issue, then the parked run's
 * handoff, its lines kept as written.
 */
export function continueBriefText(brief: string, parked: ParkedStart, facts: PassFacts): string {
  const lines = [
    `- Issue: ${parked.issue ? oneLine(parked.issue) : `none`}`,
    `- Continues: the parked run ${parked.id}, from its handoff`,
    ...(facts.load ? [facts.load] : []),
  ]
  return [
    brief.trim(),
    `## Your issue`,
    lines.join(`\n`),
    `## The last run's handoff`,
    parked.handoff,
    `## Open lessons`,
    facts.lessons,
  ].join(`\n\n`)
}

/**
 * Why the parked row `parked` may not be started, or `null`: its model, its folder, which must be
 * the code root (`ENGINE_CODE_ROOT`) or a folder in it, or its issue reference. The tick checked
 * the same, so a refusal here means the row changed or names another folder.
 */
export function parkedRefusal(parked: ParkedStart): string | null {
  if (!MODELS.includes(parked.model)) return `its model ${oneLine(parked.model)} is not allowed`
  const root = install().codeRoot
  const parts = parked.cwd.slice(root.length).split(`/`).slice(1)
  if (
    !(parked.cwd === root || parked.cwd.startsWith(`${root}/`)) ||
    parts.some((part) => part === `` || part === `.` || part === `..`)
  ) {
    return `its folder ${oneLine(parked.cwd)} is not in ${root}`
  }
  if (parked.issue !== null && !ISSUE_REF.test(parked.issue)) {
    return `its issue ${oneLine(parked.issue)} is no owner/repo#n`
  }
  return null
}

/** A parked issue at the code root resumes in its checkout. */
export const continueInput = (
  parked: ParkedStart,
  brief: string,
  facts: PassFacts,
): StartInput => ({
  name: parked.issue ? `lead ${parked.issue}` : `lead`,
  ...(parked.issue ? { issue: parked.issue } : {}),
  mode: RunMode.Lead,
  model: parked.model,
  effort: `medium`,
  cwd: parked.issue === null ? parked.cwd : leadFolder(parked.issue, parked.cwd),
  deadlineSec: LEAD_DEADLINE_SEC,
  budgetMicros: LEAD_BUDGET_MICROS,
  maxTurns: LEAD_MAX_TURNS,
  allow: [],
  brief: continueBriefText(brief, parked, facts),
})

/**
 * Claims `parkedId` for a new run and starts that run from the parked row, and logs how that
 * went. A row that no longer passes {@link parkedRefusal} keeps its claim, so it is never tried
 * again. A start that answers a failure gives the claim back; one that throws keeps it, because
 * its unit may be running. Answers why the run did not start, or `null` when it did.
 */
async function continueOne(
  deps: StarterDeps,
  decision: Decision,
  brief: string,
  facts: PassFacts,
): Promise<string | null> {
  const parkedId = decision.parked!
  const label = `continue ${parkedId}`
  try {
    const id = uuidV7()
    const parked = await deps.readParked(parkedId)
    if (!parked) return unstarted(deps.log, label, `skipped`, `it is no longer parked`)
    const refused = parkedRefusal(parked)
    const lost = () => unstarted(deps.log, label, `skipped`, `another run continued or ended it`)
    if (refused) {
      if (!await deps.claimParked(parkedId, id, deps.now())) return lost()
      return unstarted(deps.log, label, `refused for good`, refused)
    }
    if (parked.issue !== decision.issue) {
      return unstarted(deps.log, label, `skipped`, `issue changed`)
    }
    const input = continueInput(parked, brief, facts)
    let why: string | null = null
    const started = await deps.launchClaim({ parked: parkedId }, id, deps.now(), async () => {
      const { body } = await deps.start({
        ...input,
        id,
        cause: `handoff`,
        finishing: true,
      })
      if (body.success) deps.log(`starter: ${label} started: ${JSON.stringify(body.output)}`)
      else why = unstarted(deps.log, label, `failed`, oneLine(body.error))
      return body.success
    })
    return started === null ? lost() : why
  } catch (error) {
    return unstarted(deps.log, label, `failed`, messageOf(error))
  }
}

/**
 * The brief of the planning run on `plan`: the shared text, the repository, its candidates in the
 * queue's order now, their texts from `threads`, the titles of the other issues there, and the
 * relations already recorded from the candidates. Every GitHub-written value is on one line of its
 * own. The texts get the room the other parts leave under {@link BRIEF_MAX_BYTES}, past which the
 * supervisor refuses a brief.
 */
export function planBriefText(
  brief: string,
  plan: PlanStart,
  relations: readonly RecordedRelation[],
  threads: readonly IssueThread[],
): string {
  const refs = new Set(plan.candidates.map((candidate) => candidate.issue))
  const others = threads.filter((thread) => !refs.has(thread.issue)).map((thread) =>
    `- ${thread.issue}: ${oneLine(thread.title)}`
  )
  const candidates = plan.candidates.map((candidate) =>
    `- ${oneLine(candidate.issue)}: ${oneLine(candidate.title)} (source: ${
      oneLine(candidate.source)
    })`
  )
  const known = relations.map((relation) => {
    const state = relation.open === null ? `` : relation.open ? ` (open)` : ` (closed)`
    return `- ${oneLine(relation.from)} ${oneLine(relation.kind)} ${oneLine(relation.to)}${state}`
  })
  const withTexts = (texts: string) =>
    [
      brief.trim(),
      `## Your repository`,
      plan.repo,
      `## Candidates, in the queue's order now`,
      candidates.join(`\n`),
      `## The candidates' texts`,
      texts || `None.`,
      `## The owner's other open issues`,
      others.length ? firstLines(others, OTHER_ISSUES_MAX_BYTES) : `None.`,
      `## Relations already recorded`,
      known.length ? known.join(`\n`) : `None.`,
    ].join(`\n\n`)
  const room = BRIEF_MAX_BYTES - byteLength(withTexts(``))
  return withTexts(candidateTexts([...refs], threads, room))
}

/**
 * Why `plan` may not be started, or `null`: its repository must be `owner/name` with plain folder
 * names, since its folder is `<code root>/<name>`, and each candidate an issue of it or of a
 * tooling repository (`ENGINE_TOOLING_REPOS`), which the first focus repository on the same account
 * carries (`projectPlans`). The folder comes from the repository alone, never from a candidate.
 */
export function planRefusal(plan: PlanStart): string | null {
  const parts = plan.repo.split(`/`)
  if (!REPO.test(plan.repo) || parts.some((part) => part === `.` || part === `..`)) {
    return `its repository ${oneLine(plan.repo)} is no owner/name`
  }
  const other = plan.candidates.find((candidate) => {
    const repo = ISSUE_REF.exec(candidate.issue)?.[1] ?? ``
    return repo !== plan.repo && !install().toolingRepos.includes(repo)
  })
  return other
    ? `its candidate ${oneLine(other.issue)} is no issue of ${plan.repo} or a tooling repository`
    : null
}

/** The planning run on `plan`, in its repository's main checkout in the code root. */
export const planInput = (
  plan: PlanStart,
  brief: string,
  relations: readonly RecordedRelation[],
  threads: readonly IssueThread[],
): StartInput => ({
  name: `plan ${plan.repo}`,
  mode: RunMode.Plan,
  model: `opus`,
  effort: `medium`,
  cwd: checkoutOf(plan.repo),
  deadlineSec: PLAN_DEADLINE_SEC,
  budgetMicros: PLAN_BUDGET_MICROS,
  maxTurns: PLAN_MAX_TURNS,
  allow: [],
  brief: planBriefText(brief, plan, relations, threads),
})

/**
 * Claims `plan`'s planning input, reads the open issues of its repository and of its candidates',
 * starts its planning run, and logs how that went. The claim is kept after a failed read or start,
 * as the old engine keeps its stamp: a broken unit is not retried on every pass. Answers why the
 * run did not start, or `null` when it did.
 */
async function planOne(deps: StarterDeps, plan: PlanStart, brief: string): Promise<string | null> {
  const label = `plan ${oneLine(plan.repo)}`
  try {
    const refused = planRefusal(plan)
    if (refused) return unstarted(deps.log, label, `refused`, refused)
    const refs = plan.candidates.map((candidate) => candidate.issue).sort()
    if (!await deps.claimPlan(plan.repo, refs, deps.now())) {
      return unstarted(deps.log, label, `skipped`, `another start claimed it`)
    }
    const relations = await deps.readRelations(refs)
    const repos = new Set([plan.repo, ...refs.map((ref) => ISSUE_REF.exec(ref)![1])])
    const threads = await Promise.all([...repos].map((repo) => deps.readThreads(repo)))
    const { body } = await deps.start(planInput(plan, brief, relations, threads.flat()))
    if (body.success) {
      deps.log(`starter: ${label} started: ${JSON.stringify(body.output)}`)
      return null
    }
    return unstarted(deps.log, label, `failed`, oneLine(body.error))
  } catch (error) {
    return unstarted(deps.log, label, `failed`, messageOf(error))
  }
}

/** The text `read` gives, or why it cannot brief a run: it failed or is blank. */
async function briefOf(read: () => Promise<string>, name: string): Promise<string | Error> {
  try {
    const brief = await read()
    return brief.trim() ? brief : new Error(`the ${name} brief is empty`)
  } catch (error) {
    return new Error(messageOf(error))
  }
}

/**
 * Why this pass may not start or merge anything, or `null` when it may: the old engine may be
 * running, or a deploy rewrites the live instance's code or holds the engine. A failed read
 * refuses.
 */
export async function guard(
  deps: Pick<StarterDeps, `oldEngineState` | `deployRefusal`>,
): Promise<string | null> {
  try {
    const old = refusal(await deps.oldEngineState())
    if (old) return old
  } catch (error) {
    return `the state of ${OLD_ENGINE_UNIT} could not be read: ${messageOf(error)}`
  }
  try {
    const deploy = await deps.deployRefusal()
    return deploy === null ? null : oneLine(deploy)
  } catch (error) {
    return `the deploy marker could not be read: ${messageOf(error)}`
  }
}

/** Logs why the start `label` did not happen, and answers that reason. */
function unstarted(
  log: StarterDeps[`log`],
  label: string,
  how: `failed` | `skipped` | `refused` | `refused for good`,
  why: string,
): string {
  log(`starter: ${label} ${how}: ${why}`)
  return why
}

/**
 * Claims `issue` and starts its lead run under the claimed id, recording the decision's `cause`,
 * and logs how that went. A start that answers a failure gives the item back. A start that throws
 * keeps the claim, because its unit may be running: the lease decides (`expireClaims`,
 * `store.ts`). A `finishing` run (the tick's decision says so: a handoff to continue or a merge to
 * finish) is marked, as a record on its row; a continuation of a parked run
 * always is. Answers why the run did not start, or `null` when it did.
 */
async function startOne(
  deps: StarterDeps,
  decision: Decision,
  start: StartWhy,
  brief: string,
  facts: PassFacts,
): Promise<string | null> {
  const { finishing, cause } = decision
  const issue = decision.issue!
  try {
    const id = uuidV7()
    const item = await deps.readItem(issue)
    if (!item) {
      return unstarted(deps.log, issue, `skipped`, `its queue row is gone`)
    }
    if (item.issue !== issue) return unstarted(deps.log, issue, `skipped`, `issue changed`)
    const input = {
      ...leadInput(item, brief, start, facts),
      id,
      finishing: finishing === true,
      ...(cause ? { cause } : {}),
    }
    const now = deps.now()
    const leaseUntil = new Date(now.getTime() + LEAD_LEASE_MS)
    if (!await deps.claim(issue, id, leaseUntil, now)) {
      return unstarted(deps.log, issue, `skipped`, `it is no longer queued`)
    }
    const repo = repoOf(item.issue)
    if (REPO.test(repo)) {
      await deps.ensureLabels?.(repo, ORIGIN_LABELS).catch(() => {})
    }
    const { body } = await deps.start(input)
    if (body.success) {
      deps.log(`starter: ${issue} started: ${JSON.stringify(body.output)}`)
      return null
    }
    const why = unstarted(deps.log, issue, `failed`, oneLine(body.error))
    await deps.giveBack(id)
    return why
  } catch (error) {
    return unstarted(deps.log, issue, `failed`, messageOf(error))
  }
}

/**
 * Starts a lead run on `item` without claiming a queue row: merge on green's run on a red pipeline
 * or a conflict (`merge-green.ts`), whose item may have no row, recorded with `cause`. The caller
 * has passed {@link guard} and records the start per head. `notStarted` is true only when no run
 * can be running: the brief could not be read, or the start answered a failure; a start that
 * throws may have left a unit running. Its brief has no `Why now` line, since the item's reason
 * says why, but the load and the open lessons, as {@link passFacts} reads them.
 */
export async function startUnqueued(
  deps: Pick<
    StarterDeps,
    `leadBrief` | `readItem` | `start` | `home` | `signals` | `openLessons` | `log`
  >,
  item: BriefItem,
  cause: FollowUpCause,
  id = uuidV7(),
): Promise<{ line: string; notStarted: boolean; uncertain?: true }> {
  let input: StartInput
  try {
    const brief = await deps.leadBrief()
    if (!brief.trim()) throw new Error(`the lead brief is empty`)
    if (cause === `red-ci`) {
      const row = await deps.readItem(item.issue)
      if (row && row.issue !== item.issue) throw new Error(`issue changed`)
      if (row?.handoff) {
        const handoff = item.handoff ? `${item.handoff}\n\n${row.handoff}` : row.handoff
        item = { ...item, handoff }
      }
    }
    input = leadInput(item, brief, NO_WHY, await passFacts(deps))
  } catch (error) {
    return { line: `lead run not started: ${messageOf(error)}`, notStarted: true }
  }
  try {
    const { body } = await deps.start({ ...input, id, cause })
    if (body.success) {
      return { line: `started a lead run: ${JSON.stringify(body.output)}`, notStarted: false }
    }
    return { line: `lead run failed: ${oneLine(body.error)}`, notStarted: true }
  } catch (error) {
    return { line: `lead run failed: ${messageOf(error)}`, notStarted: false, uncertain: true }
  }
}

/**
 * Starts one lead run per `start` decision and per `continue` decision, in order, then one planning
 * run per `plan` decision. A pass without one checks nothing. The old engine's state is read once,
 * and anything but a stopped state refuses every start of the pass. A brief that cannot be read
 * refuses the starts that need it. The load and the open lessons are read once, for every lead
 * brief of the pass ({@link passFacts}). A failed start is logged and the next decision still goes
 * on. Answers each decision whose run did not start, with a one-line reason; a decision absent from
 * the map started, or has no run to start (a shadow project's `would` kinds).
 */
export async function startDecided(
  decisions: readonly Decision[],
  deps: StarterDeps,
  withRoom: (decision: Decision, start: (guarded: StarterDeps) => Promise<void>) => Promise<void> =
    (_, start) => start(deps),
): Promise<ReadonlyMap<Decision, string>> {
  const failed = new Map<Decision, string>()
  const attempt = async (
    decision: Decision,
    start: (guarded: StarterDeps) => Promise<string | null>,
  ) => {
    let why: string | null = `no room`
    await withRoom(decision, async (guarded) => {
      why = await start(guarded)
    })
    if (why !== null) failed.set(decision, why)
  }
  const refuse = (starts: readonly { decision: Decision }[], why: string) => {
    for (const { decision } of starts) failed.set(decision, why)
  }
  const leads = decisions.flatMap((decision) => {
    if (decision.kind === DecisionKind.Start && decision.issue) {
      const start = {
        why: decision.reason,
        stale: decision.stale === true,
        mergeRun: decision.mergeRun === true,
      }
      return [{
        decision,
        run: (brief: string, facts: PassFacts) =>
          attempt(decision, (guarded) => startOne(guarded, decision, start, brief, facts)),
      }]
    }
    if (decision.kind === DecisionKind.Continue && decision.parked) {
      return [{
        decision,
        run: (brief: string, facts: PassFacts) =>
          attempt(decision, (guarded) => continueOne(guarded, decision, brief, facts)),
      }]
    }
    return []
  })
  const plans = decisions.flatMap((decision) =>
    decision.kind === DecisionKind.Plan && decision.plan
      ? [{
        decision,
        run: (brief: string) =>
          attempt(decision, (guarded) => planOne(guarded, decision.plan!, brief)),
      }]
      : []
  )
  const count = leads.length + plans.length
  if (count === 0) return failed
  const refused = await guard(deps)
  if (refused) {
    deps.log(`starter: refused ${count} start(s): ${refused}`)
    refuse([...leads, ...plans], refused)
    return failed
  }
  if (leads.length) {
    const brief = await briefOf(() => deps.leadBrief(), `lead`)
    if (brief instanceof Error) {
      deps.log(`starter: refused ${leads.length} start(s): ${brief.message}`)
      refuse(leads, brief.message)
    } else {
      const facts = await passFacts(deps)
      for (const lead of leads) await lead.run(brief, facts)
    }
  }
  if (plans.length) {
    const brief = await briefOf(() => deps.planBrief(), `plan`)
    if (brief instanceof Error) {
      deps.log(`starter: refused ${plans.length} start(s): ${brief.message}`)
      refuse(plans, brief.message)
    } else {
      for (const plan of plans) await plan.run(brief)
    }
  }
  return failed
}
