/**
 * The nightly docs job (docs/engine-docs.md): each night, for every live project, a run checks the
 * documentation and comments that the pull requests merged by midnight changed against the
 * code, and corrects them in one pull request, which a second run reviews. A systemd timer calls
 * {@link main} every few minutes through the night. One pass settles the runs that ended, then
 * starts what is next, so it never waits for a run, and a pass that dies is made up by the next.
 * Every machine access is a port, so the tests start nothing.
 *
 * @module
 */
import { RunMode } from "@domain/engine"
import { dirname } from "@std/path"
import { type } from "arktype"
import { gatePassedHead } from "@server/engine-queue/gate-sweep.ts"
import type { GitHub } from "@server/engine-queue/github.ts"
import { DOCS_AGENT, issueHeader, originLabel } from "@server/engine-queue/issue-origin.ts"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { install } from "@server/engine-settings/+lib.ts"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { type CommandAnswer, type ReviewDeps, tellOwner } from "@server/engine-review/review.ts"
import {
  EDIT_OWN_FOLDER,
  type Outcome,
  RunAnswer,
  RunStatus,
  type StartInput,
} from "@server/engine-runs/+lib.ts"
import { addedDocLines, batchOf, hasWork, materialText, MAX_LINES } from "./material.ts"
import type { Coverage, PullMaterial } from "./material.ts"
import { copyDir, DOCS_TITLE, type DocsCopy, type DocsGit, type OpenDocs } from "./publish.ts"
import { DOCS_BRANCH, FINDINGS_MARKER, type PullReads } from "./pulls.ts"
import { DocsKind, type DocsRun, DocsState, type DocsStore } from "./store.ts"
import { bullets } from "./text.ts"

/** The runs' names, on the Runs page. */
export const DOCS_RUN = `nightly docs`
export const DOCS_REVIEW_RUN = `nightly docs review`

/** What a run may do: read its own copy, and for a writing one, edit it. No shell, no network. */
const READ_ALLOW = [`Read(./**)`, `Grep(./**)`, `Glob(./**)`]
const WRITE_ALLOW = [...READ_ALLOW, EDIT_OWN_FOLDER]

/** One run's limits. */
export const DOCS_DEADLINE_SEC = 1_800
export const DOCS_MAX_TURNS = 100
export const DOCS_BUDGET_MICROS = 3_000_000

/** All docs runs of one engine day together may cost this much; a running one counts at its budget. */
export const DOCS_DAY_BUDGET_MICROS = 20_000_000

/** Docs runs alive at once, over all projects. */
export const MAX_ALIVE = 2

/** One project's runs a night: checks, corrections of a refused pull request, and failures. */
export const MAX_CHECKS = 4
export const MAX_FIXES = 2
export const MAX_FAILURES = 2

/** The first night of a project covers this much. */
const FIRST_MS = 24 * 3_600_000
/** How far back failed checks still make the next batch smaller. */
const FAILURES_MS = 7 * 24 * 3_600_000
const MIN_LINES = 200

const AGENT = `<!-- agent -->`
const WIP_TITLE = `[WIP] ${DOCS_TITLE}`

/** The job's own comment that withdraws the review of `head` while corrections follow. */
const holdText = (head: string): string =>
  `${AGENT}\nMore corrections follow, so a review of ${head} no longer counts (needs-fix).`

/** The start of the title of a project's one open issue for faults in its code. */
export const FAULTS_TITLE = `The nightly docs check found code that differs from its docs`

const PULL_BODY = `${AGENT}
## In short

This corrects documentation and code comments that no longer matched the code after the last merged
pull requests. It changes no code.

## How it was checked

The nightly docs job wrote it. Code compared every changed file with \`main\` and refuses a change to
anything but Markdown prose and comments. A second run then checks each changed sentence against the
code. The comments below say what each night corrected.
`

/** The open documentation pull request of a project. */
interface OpenPull extends OpenDocs {
  number: number
  title: string
}

/** What the job needs from the machine. */
export interface DocsDeps extends Pick<ReviewDeps, `groupHold` | `push`> {
  now(): Date
  newId(): string
  /** Why nothing may start or be pushed now, or null. */
  stop(): Promise<string | null>
  /** Runs `fn` unless another pass runs, which answers null. */
  alone<T>(fn: () => Promise<T>): Promise<T | null>
  /** The live projects that are not stopped. */
  projects(): Promise<string[]>
  /** The owner's repository of a project, or null when its checkout is another owner's. */
  repoOf(project: string): Promise<string | null>
  store: DocsStore
  pulls: PullReads
  git: DocsGit
  github: Pick<
    GitHub,
    | `openPullsTitled`
    | `createPull`
    | `commentPull`
    | `dropWip`
    | `openIssueByTitle`
    | `createIssue`
    | `commentIssue`
  >
  /** Whether a text holds no secret. */
  scan: SecretScan
  start(input: StartInput): Promise<Outcome>
  /** The two briefs, with their `{{places}}`. */
  briefs(): Promise<{ docs: string; review: string }>
}

/** What a run is asked to do. */
interface Job extends Coverage {
  kind: DocsKind
  rest: number
  detail: string
  copy(id: string): Promise<DocsCopy>
  brief(copy: DocsCopy): Promise<string>
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : `${error}`

/** The verdict a review's summary starts with, for `head`, or null. */
export function verdictOf(summary: string, head: string): boolean | null {
  const [, word, commit] = /^\s*`?DOCS (PASS|REJECT) ([0-9a-f]{40})\b/.exec(summary) ?? []
  return commit === head ? word === `PASS` : null
}

const CHECK_TASK = `Pull requests were merged lately. Correct what they left wrong, unclear or ` +
  `stale in the documentation and comments they changed.`
const FIX_TASK =
  `Your colleague's documentation pull request was refused. The files here already ` +
  `hold it. Correct what the review listed.`

/** One pass over the live projects. Answers its lines, and the ones the owner must hear. */
export async function docsPass(deps: DocsDeps): Promise<{ lines: string[]; faults: string[] }> {
  const { store, github } = deps
  const lines: string[] = []
  const faults: string[] = []
  const midnight = localDayBounds(deps.now()).start

  const openPull = async (repo: string): Promise<OpenPull | null> => {
    const found = (await github.openPullsTitled(repo, DOCS_TITLE))
      .find(({ headRefName }) => headRefName.startsWith(DOCS_BRANCH))
    return found
      ? {
        number: found.number,
        title: found.title,
        branch: found.headRefName,
        head: found.headRefOid,
      }
      : null
  }

  const post = async (text: string, send: (text: string) => Promise<unknown>) => {
    if (!await deps.scan(text)) throw new Error(`the secret scan refused a text`)
    await send(text)
  }

  /** Says on the pull request that `head` passed its review, so the merge step takes it. */
  const allowMerge = async (ref: string, head: string) => {
    const text = `${AGENT}\nReviewer gate passed on ${head}.\n<!-- gate-passed ${head} -->`
    // The comment last: without it a pass finds the pull request still held, and tries again.
    await github.dropWip(ref, DOCS_TITLE)
    await github.commentPull(ref, text)
  }

  /** Withdraws every review of `head`: neither its title nor its comments let it merge now. */
  const holdMerge = async (ref: string, head: string) => {
    // Merge on green can remove WIP while the gate still passes.
    await github.commentPull(ref, holdText(head))
    await github.dropWip(ref, WIP_TITLE)
  }

  /** Whether only the job's own hold keeps `head` from merging: no later review failed it. */
  const onlyHeld = async (repo: string, { number, head }: OpenPull): Promise<boolean> => {
    const comments = await deps.pulls.comments(repo, number)
    const others = comments.filter(({ body }) => body.trim() !== holdText(head))
    return gatePassedHead(comments) === null && gatePassedHead(others) === head
  }

  /** Files what the run says is wrong in the code, in the project's one open issue. */
  const fileFaults = async (repo: string, noticed: string[]) => {
    const found = bullets(noticed)
    if (found.length === 0) return
    const list = found.join(`\n`)
    const open = await github.openIssueByTitle(repo, FAULTS_TITLE, install().owner)
    if (open) {
      const text = `${AGENT}\nThe nightly docs check found more:\n\n${list}`
      return await post(text, (body) => github.commentIssue(open, body))
    }
    const text = `${issueHeader(`docs`)}
## In short

The documentation promises something the code does not do, in the places below. An agent found them
while it corrected documentation, and nobody has checked them yet.

${list}

## What I suggest

Check each place against the code first. Fix the code where the documentation says what was meant,
and the documentation where it does not.

## Done when

- [ ] Each place above is fixed in the code or in the documentation, or shown to be right.
`
    const labels = [`bug`, `p3-medium`, `effort-medium`, originLabel(`docs`)]
    await post(text, (body) => github.createIssue(repo, FAULTS_TITLE, body, labels))
  }

  /** Pushes what a writing run corrected and says so on its pull request. */
  const settleWriting = async (run: DocsRun, repo: string, answer: RunAnswer) => {
    if (!run.tree) throw new Error(`the run has no copy`)
    const open = await openPull(repo)
    let pull = open?.number ?? null
    const stillOpen = async (head: string | undefined) => {
      const now = await openPull(repo)
      if ((now?.number ?? null) !== pull || now?.head !== head) {
        throw new Error(`the pull request merged or moved while corrections went to it`)
      }
    }
    const done = await deps.git.publish(run.id, repo, run.tree, open, async () => {
      if (open) await holdMerge(`${repo}#${open.number}`, open.head)
      await stillOpen(open?.head)
    })
    if (done.head !== null) {
      if (pull === null) {
        const ref = await github.createPull(repo, `main`, done.branch, WIP_TITLE, PULL_BODY)
        pull = Number(ref.split(`#`)[1])
      }
      await stillOpen(done.head)
    }
    const left = done.leftOut.length > 0 ? `; left out: ${done.leftOut.join(`, `)}` : ``
    const detail = `${run.detail}; corrected ${done.files.length} files${left}`
    await store.end(run.id, { state: DocsState.Done, detail, pull }, deps.now())
    lines.push(`docs ${run.project}: ${detail}`)
    const said = bullets(answer.summary.split(`\n`))
    if (pull !== null && done.files.length > 0 && said.length > 0) {
      const text = `${AGENT}\nCorrected:\n\n${said.join(`\n`)}`
      await post(text, (body) => github.commentPull(`${repo}#${pull}`, body))
    }
    await fileFaults(repo, answer.noticed)
  }

  /** Records a review's verdict and says it on the pull request, when that still stands there. */
  const settleReview = async (run: DocsRun, repo: string, answer: RunAnswer) => {
    const head = run.tree ?? ``
    const passed = verdictOf(answer.summary, head)
    const found = bullets(answer.noticed)
    if (passed === null || (!passed && found.length === 0)) {
      throw new Error(`the review gave no clear verdict`)
    }
    const open = await openPull(repo)
    if (open?.head === head) {
      const ref = `${repo}#${open.number}`
      if (passed) {
        await allowMerge(ref, head)
      } else {
        await holdMerge(ref, head)
        const text = `${AGENT}\n${FINDINGS_MARKER}\n### Wording to correct\n\n${found.join(`\n`)}`
        await post(text, (body) => github.commentPull(ref, body))
      }
    }
    const detail = passed ? `the review passed` : `the review refused ${found.length} sentences`
    await store.end(run.id, { state: DocsState.Done, detail, passed }, deps.now())
    lines.push(`docs ${run.project}: ${detail}`)
  }

  /**
   * The project's repository, or null when it is not the engine owner's. One with a configured
   * folder is spelled as configured, because that folder is found by the exact name.
   */
  const ownRepo = async (project: string): Promise<string | null> => {
    const repo = await deps.repoOf(project)
    if (!repo?.startsWith(`${install().owner}/`)) return null
    const configured = [...install().checkouts.values()]
    return configured.find((own) => own.repo.toLowerCase() === repo.toLowerCase())?.repo ?? repo
  }

  /** Settles a run that ended; answers the folder of one that still works. */
  const settle = async (run: DocsRun): Promise<string | null> => {
    const ended = await store.engineRun(run.id)
    if (ended?.status === RunStatus.Running) return ended.cwd
    let copy = ended?.cwd
    try {
      const repo = await ownRepo(run.project)
      const dir = repo && copyDir(run.id, repo)
      copy ??= dir ?? undefined
      if (!ended) throw new Error(`the run never started`)
      // The copy's folder says which repository the run was started for.
      if (!repo || dir !== ended.cwd) {
        throw new Error(`its checkout no longer names the repository the run was started for`)
      }
      if (ended.status !== RunStatus.Done) {
        throw new Error(`the run ended as ${RunStatus[ended.status].toLowerCase()}`)
      }
      const answer = RunAnswer(ended.result)
      if (answer instanceof type.errors) throw new Error(`the run gave no valid answer`)
      await (run.kind === DocsKind.Review ? settleReview : settleWriting)(run, repo, answer)
    } catch (error) {
      const why = errorText(error)
      faults.push(`docs ${run.project}: ${why}`)
      // Changes nothing when the work itself was done and only a comment failed.
      await store.end(run.id, { state: DocsState.Failed, detail: why }, deps.now())
    }
    try {
      if (copy) await deps.git.drop(run.id, copy)
    } catch (error) {
      faults.push(`docs ${run.project}: its copy stays: ${errorText(error)}`)
    }
    return null
  }

  /** The next check: the oldest merged pull requests that fit one run, or null without work. */
  const nextCheck = async (
    project: string,
    repo: string,
    open: OpenPull | null,
    recent: DocsRun[],
  ): Promise<Job | null> => {
    const { mergedUntil: since, lineOffset } = covered.get(project)!
    if (since >= midnight) return null
    // A batch that failed comes back at half its size, so one too large never blocks the project.
    const checks = recent.filter(({ kind }) => kind === DocsKind.Check)
    const failed = checks.length - 1 - checks.findLastIndex(({ state }) => state === DocsState.Done)
    const max = Math.max(MIN_LINES, Math.floor(MAX_LINES / 2 ** failed))
    const merged = (await deps.pulls.mergedSince(repo, since))
      .filter(({ mergedAt }) => mergedAt <= midnight)
    const read: PullMaterial[] = []
    // Never skip lines from a later merge if the partial group is absent.
    const skip = merged[0]?.mergedAt.getTime() === since.getTime() + 1 ? lineOffset : 0
    let size = -skip
    for (const pull of merged) {
      if (size > max) break
      const lines = (await deps.pulls.files(repo, pull.number)).flatMap(addedDocLines)
      const findings = await deps.pulls.findings(repo, pull.number, install().owner)
      read.push({ ...pull, lines, findings })
      size += lines.length
    }
    const nothing = async () => {
      const id = deps.newId()
      const detail = `nothing to check in ${merged.length} merged pull requests`
      const row = { id, project, kind: DocsKind.Check, state: DocsState.Done, tree: null, rest: 0 }
      await store.add({
        ...row,
        mergedUntil: midnight,
        lineOffset: 0,
        pull: null,
        detail,
        createdAt: deps.now(),
      })
      lines.push(`docs ${project}: ${detail}`)
      return null
    }
    if (read.length === 0) return await nothing()
    const batch = batchOf(read, max, skip)
    if (!hasWork(batch)) return await nothing()
    const rest = batch.rest + merged.length - read.length
    return {
      kind: DocsKind.Check,
      mergedUntil: rest === 0 ? midnight : batch.mergedUntil,
      lineOffset: batch.lineOffset,
      rest,
      detail: `checked ${batch.pulls.length} merged pull requests`,
      copy: (id) => deps.git.copy(id, repo, open, materialText(repo, batch)),
      brief: async () =>
        (await deps.briefs()).docs.replaceAll(`{{repo}}`, repo).replaceAll(`{{task}}`, CHECK_TASK),
    }
  }

  /** What `project` needs next tonight, or null. */
  const nextJob = async (project: string, repo: string): Promise<Job | null> => {
    const recent = await store.runsSince(project, new Date(deps.now().getTime() - FAILURES_MS))
    if (recent.some(({ state }) => state === DocsState.Running)) return null
    const tonight = recent.filter(({ createdAt }) => createdAt >= midnight)
    // A row that is done without a copy was no run: a first night's start, or nothing to check.
    const count = (kind: DocsKind) =>
      tonight.filter((run) =>
        run.kind === kind && (run.tree !== null || run.state !== DocsState.Done)
      ).length
    if (tonight.filter(({ state }) => state === DocsState.Failed).length >= MAX_FAILURES) {
      return null
    }
    const open = await openPull(repo)
    if (count(DocsKind.Check) < MAX_CHECKS) {
      const check = await nextCheck(project, repo, open, recent)
      if (check) return check
    }
    if (!open) return null
    const common = { mergedUntil: midnight, lineOffset: 0, rest: 0 }
    const verdict = await store.verdict(project, open.head)
    if (verdict === null) {
      return {
        ...common,
        kind: DocsKind.Review,
        detail: `reviewing`,
        copy: (id) => deps.git.copyForReview(id, repo, open),
        brief: async ({ tree }) =>
          (await deps.briefs()).review.replaceAll(`{{repo}}`, repo).replaceAll(`{{head}}`, tree),
      }
    }
    // Its merge was held for corrections that were then not pushed.
    if (verdict && await onlyHeld(repo, open)) {
      await allowMerge(`${repo}#${open.number}`, open.head)
    }
    if (verdict || count(DocsKind.Fix) >= MAX_FIXES) return null
    const listed = await deps.pulls.findings(repo, open.number, install().owner)
    return {
      ...common,
      kind: DocsKind.Fix,
      detail: `corrected what the review listed`,
      copy: (id) => deps.git.copy(id, repo, open, listed.join(`\n`)),
      brief: async () =>
        (await deps.briefs()).docs.replaceAll(`{{repo}}`, repo).replaceAll(`{{task}}`, FIX_TASK),
    }
  }

  /** Copies the files, records the run and starts it; says whether one now runs. */
  const startJob = async (project: string, repo: string, job: Job): Promise<boolean> => {
    const id = deps.newId()
    const open = await openPull(repo)
    const { kind, mergedUntil, rest, detail } = job
    const review = kind === DocsKind.Review
    const add = (state: DocsState, tree: string | null) =>
      store.add({
        id,
        project,
        kind,
        state,
        tree,
        mergedUntil,
        lineOffset: job.lineOffset,
        rest,
        pull: open?.number ?? null,
        detail,
        createdAt: deps.now(),
      })
    let copied = false
    try {
      const copy = await job.copy(id)
      await add(DocsState.Running, copy.tree)
      copied = true
      const { body, accountUnavailable } = await deps.start({
        id,
        name: review ? DOCS_REVIEW_RUN : DOCS_RUN,
        mode: RunMode.Read,
        model: review ? `opus` : DOCS_AGENT.model,
        effort: DOCS_AGENT.effort,
        cwd: copy.dir,
        deadlineSec: DOCS_DEADLINE_SEC,
        budgetMicros: DOCS_BUDGET_MICROS,
        maxTurns: DOCS_MAX_TURNS,
        allow: review ? READ_ALLOW : WRITE_ALLOW,
        brief: await job.brief(copy),
      })
      if (body.success) {
        lines.push(`docs ${project}: started ${id}`)
        return true
      }
      if (!accountUnavailable) throw new Error(body.error)
      await store.forget(id)
      lines.push(`docs ${project}: ${body.error}`)
    } catch (error) {
      const why = `could not start: ${errorText(error)}`
      faults.push(`docs ${project}: ${why}`)
      // Recorded even without a copy, so a copy that keeps failing is not tried all night.
      if (!copied) await add(DocsState.Running, null)
      await store.end(id, { state: DocsState.Failed, detail: why }, deps.now())
    }
    await deps.git.drop(id, copyDir(id, repo))
    return false
  }

  /**
   * The moment `project` is covered up to. Its first night is recorded at once, so a run that
   * fails or has to wait does not move the start.
   */
  const coveredUntil = async (project: string): Promise<Coverage> => {
    const known = await store.coveredUntil(project)
    if (known) return known
    const since = new Date(midnight.getTime() - FIRST_MS)
    const row = { id: deps.newId(), project, kind: DocsKind.Check, state: DocsState.Done }
    const detail = `the first night: covers what merged from here on`
    const none = { lineOffset: 0, tree: null, rest: 0, pull: null }
    await store.add({ ...row, ...none, mergedUntil: since, detail, createdAt: deps.now() })
    return { mergedUntil: since, lineOffset: 0 }
  }

  // Two projects of one repository would open two pull requests in it. The folder of a run's copy
  // names its repository even when its project's checkout has changed since; GitHub names ignore case.
  const key = (copy: string) => dirname(copy).toLowerCase()
  const taken = new Set<string>()
  let alive = 0
  for (const run of await store.running()) {
    const copy = await settle(run)
    if (copy === null) continue
    alive++
    taken.add(key(copy))
  }
  const repos = new Map<string, string>()
  for (const project of await deps.projects()) {
    try {
      const repo = await ownRepo(project)
      if (!repo || taken.has(key(copyDir(`next`, repo)))) continue
      taken.add(key(copyDir(`next`, repo)))
      repos.set(project, repo)
    } catch (error) {
      // No push, since every pass would send it; the daily report names a project left behind.
      lines.push(`docs ${project}: ${errorText(error)}`)
    }
  }
  const covered = new Map<string, Coverage>()
  for (const project of repos.keys()) covered.set(project, await coveredUntil(project))
  for (
    const [project, repo] of [...repos]
      .sort(([a], [b]) =>
        covered.get(a)!.mergedUntil.getTime() - covered.get(b)!.mergedUntil.getTime()
      )
  ) {
    if (alive >= MAX_ALIVE) break
    if (await store.costSince(midnight) + DOCS_BUDGET_MICROS > DOCS_DAY_BUDGET_MICROS) {
      lines.push(`docs: today's docs runs reached their budget`)
      break
    }
    try {
      const hold = await deps.groupHold(copyDir(`next`, repo))
      if (hold) {
        lines.push(`docs ${project}: ${hold}`)
        continue
      }
      const job = await nextJob(project, repo)
      if (job && await startJob(project, repo, job)) alive++
    } catch (error) {
      const why = errorText(error)
      faults.push(`docs ${project}: ${why}`)
      // Counts to MAX_FAILURES, so the owner is not told of the same trouble at every pass.
      const at = deps.now()
      const row = { id: deps.newId(), project, kind: DocsKind.Check, tree: null, rest: 0 }
      const running = { ...row, state: DocsState.Running, pull: null, detail: ``, createdAt: at }
      await store.add({ ...running, mergedUntil: midnight, lineOffset: 0 })
      await store.end(row.id, { state: DocsState.Failed, detail: why }, at)
    }
  }
  return { lines, faults }
}

/** Runs one pass and tells the owner what failed in it; takes no arguments. */
export async function main(args: readonly string[], deps: DocsDeps): Promise<CommandAnswer> {
  if (args.length > 0) return { code: 2, text: `usage: engine:docs` }
  const notice = { title: `Nightly docs check failed`, prefix: `docs` } as const
  try {
    const stop = await deps.stop()
    if (stop) return { code: 0, text: `docs: ${stop}` }
    const pass = await deps.alone(() => docsPass(deps))
    if (!pass) return { code: 0, text: `docs: another pass runs` }
    const text = [...pass.lines, ...pass.faults].join(`\n`) || `docs: nothing to do`
    return await tellOwner(deps, notice, { code: pass.faults.length ? 1 : 0, text }, pass.faults)
  } catch (error) {
    const line = `the docs check could not run: ${errorText(error)}`
    return await tellOwner(deps, notice, { code: 1, text: line }, [line])
  }
}
