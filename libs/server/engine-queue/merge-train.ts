/**
 * Automatic history-preserving merge trains inside merge on green (docs/queue-merge.md,
 * "Merge trains"). Single ready PRs still merge immediately via squash; a train forms only when a
 * repository allows merge commits, has no active train PR, main is green, and at least two
 * eligible gate-passed owner PRs are queued behind `BEHIND` or held by `pushHold` (when
 * `!mergeAll`).
 *
 * Every git operation runs in a detached scratch worktree (`scratch-tree.ts`) with `--no-ff
 * --no-edit` so source commits keep their history. Before merging a green train PR with `--merge`,
 * the engine re-verifies every listed source PR freshly from GitHub and git instead of trusting
 * the train PR's body manifest alone.
 *
 * @module
 */
import { checkoutOf, install } from "@server/engine-settings/install.ts"
import { closeOut, prIssues } from "./close-out.ts"
import { entriesOf } from "./escapes.ts"
import { gateOutdated, gatePassedHead, TRAIN_MARKER } from "./gate-sweep.ts"
import { checkState, GREEN, type MergeView, RED_CHECK } from "./github.ts"
import type {
  CheckRule,
  MainRead,
  MergeCandidate,
  MergeDeps,
  Rollup,
  Tally,
} from "./merge-green.ts"
import { closeNarrowed } from "./narrowed.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { ISSUE_REF, projectOf, TEXT_MAX } from "./refs.ts"
import {
  inScratchTree,
  type PrPushPorts,
  pushPrHead,
  safeBranch,
  STEP_MS,
  stepsOf,
  StepStop,
} from "./scratch-tree.ts"
import { oneLine } from "./starter.ts"

/** Maximum number of source PRs combined into one merge train. */
export const MAX_TRAIN_PRS = 10

/** Maximum number of times an active train PR refreshes against a moving default branch. */
export const MAX_TRAIN_REFRESHES = 2

/** Maximum number of cancelled/stopped CI closes for the same head before falling back. */
export const MAX_TRAIN_CANCELLED_CLOSES = 2

/** How long a train PR may remain pending or unmergeable before releasing its sources. */
export const MAX_TRAIN_PENDING_MS = 2 * 60 * 60 * 1000

/** How long a refreshed train PR may reserve its base branch against ordinary ready PRs. */
export const MAX_TRAIN_RESERVE_MS = 30 * 60 * 1000

/** Maximum number of failed merge attempts on a train head before releasing its sources. */
export const MAX_TRAIN_MERGE_FAILURES = 3

/** Hidden marker posted on every automated base refresh of a merge train PR. */
export const TRAIN_REFRESH_MARKER = `<!-- issuemill-train-refresh -->`

const SOURCE = `merge-green`
const SHA = /^[0-9a-f]{40}$/
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/
const REAL_FAILURE: readonly string[] = [`FAILURE`, `TIMED_OUT`, `STARTUP_FAILURE`]
const STOPPED_CHECK: readonly string[] = [`ERROR`, `CANCELLED`]
const BEHIND_ERROR = /not up to date|out of date/i
const WIP = `[WIP]`

/** One reviewed source PR included in a merge train. */
export interface TrainSource {
  /** `owner/repo#n`. */
  pr: string
  /** Exact gate-passed head commit SHA. */
  head: string
  /** Source PR's head branch name. */
  branch: string
  /** Same-repo owner issues closed by this source PR (`owner/repo#n`). */
  issues: string[]
}

/** Result of assembling a merge train in git. */
export interface AssembledTrain {
  /** Head commit SHA pushed to the train branch. */
  head: string
  /** Base branch commit SHA the train started from. */
  baseSha: string
  /** Source PRs cleanly merged into the train, in merge order. */
  included: TrainSource[]
  /** Candidates skipped during assembly (e.g. merge conflict or `.github/` path). */
  skipped: { pr: string; reason: string }[]
}

/** Git operations needed to assemble, verify, and refresh merge trains in a scratch worktree. */
export interface MergeTrainGit {
  assemble(spec: {
    repo: string
    base: string
    branch: string
    candidates: readonly TrainSource[]
  }): Promise<AssembledTrain | null>
  verify(spec: {
    repo: string
    base: string
    branch: string
    trainHead: string
    sources: readonly { pr: string; head: string }[]
  }): Promise<{ ok: true } | { ok: false; reason: string }>
  refresh(spec: {
    repo: string
    base: string
    branch: string
    trainHead: string
  }): Promise<{ ok: true; head: string } | { ok: false; reason: string }>
}

/** Narrow cached state of a train source PR from a full view or prefetch snapshot. */
export interface CachedSourceState {
  state: string
  isDraft: boolean
  title: string
  headRefOid: string
  labels?: readonly { name: string }[]
}

/** Narrow callbacks supplied by `merge-green.ts` so `merge-train.ts` avoids circular imports. */
export interface TrainHelpers {
  readMain(repo: string): Promise<MainRead>
  mainHold(main: MainRead, pr: MergeCandidate): string | null
  pushHold(
    pr: MergeCandidate,
    view: MergeView,
    main: MainRead,
  ): Promise<{ why: string } | { why: null; tip?: string }>
  issuesHold(
    pr: MergeCandidate,
    issues: readonly string[],
    ignoreRef?: string,
  ): Promise<string | null>
  checks(pr: MergeCandidate, view: MergeView): Promise<{ rollup: Rollup; hold: string | null }>
  hasTrainFailed(pr: string, head: string): Promise<boolean>
  markTrainFailed(pr: string, head: string): Promise<void>
  tallyTrainCancelled(pr: string, head: string): Promise<Tally>
  tallyPending(pr: string, head: string): Promise<Tally>
  tallyMergeFailed(pr: string, head: string): Promise<Tally>
  leadLive(pr: string, head: string, item: string): Promise<boolean>
  cachedView(pr: string): MergeView | undefined
  sourceState(pr: string): CachedSourceState | undefined
  recordTrainMerged(repo: string, rule: CheckRule, tip?: string): void
  markSourceMerged(pr: string, view: MergeView): void
  mainTip(repo: string): Promise<string | undefined>
}

/** Base branch reserved by an active refreshed merge train for the rest of a lane sweep. */
export interface TrainReservation {
  base: string
  pr: string
}

/** Result of settling an active train PR for one repository lane. */
export interface TrainSettle {
  /** Whether an engine-managed train PR remains open after this pass. */
  active: boolean
  /** Whether this pass closed a train PR, preventing a same-pass replacement train. */
  closed: boolean
  /** Source PR refs currently riding an open train or just merged by one. */
  riding: Set<string>
  /** Base branch held for a refreshed train so ordinary ready PRs do not invalidate it. */
  reservedBase?: TrainReservation | null
}

/** Whether `path` touches `.github` or anything beneath `.github/`. */
export function touchesGithub(path: string): boolean {
  const lower = path.toLowerCase()
  return lower === `.github` || lower.startsWith(`.github/`)
}

/** Whether a `pushHold` hold reason is waiting on main's push check (not an error or red push). */
export function isPushWait(why: string): boolean {
  return why.startsWith(`waiting for `) || why.startsWith(`main checks do not match `)
}

function parseDiffHunks(diff: string): Set<string> {
  const hunks = new Set<string>()
  let key: string | null = null
  let body: string[] = []
  const flush = () => {
    if (key !== null) hunks.add(`${key}\n${body.join(`\n`)}`)
    key = null
    body = []
  }
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith(`diff --git `)) {
      flush()
      continue
    }
    const match = HUNK_HEADER.exec(line)
    if (match) {
      flush()
      key = `${match[1]},${match[2] ?? `1`}`
      continue
    }
    if (key !== null && (line.startsWith(`-`) || line.startsWith(`+`) || line.startsWith(`\\`))) {
      body.push(line)
    }
  }
  flush()
  return hunks
}

/**
 * Whether two `-U0` unified diffs for the same file repeat an identical hunk on the same base
 * lines while each side also carries at least one separate hunk in that file.
 */
export function hasConvergentSameFileEdit(leftDiff: string, rightDiff: string): boolean {
  const left = parseDiffHunks(leftDiff)
  if (left.size < 2) return false
  const right = parseDiffHunks(rightDiff)
  if (right.size < 2) return false
  let shared = 0
  for (const hunk of left) {
    if (right.has(hunk)) shared++
  }
  return shared > 0 && left.size > shared && right.size > shared
}

async function hasConvergentEdit(
  git: (...args: string[]) => string[],
  steps: ReturnType<typeof stepsOf>,
  prevHead: string,
  candHead: string,
): Promise<boolean> {
  const mergeBaseRes = await steps.attempt(
    `finding merge base`,
    git(`merge-base`, prevHead, candHead),
  )
  if (!mergeBaseRes.success) return false
  const mergeBase = mergeBaseRes.stdout.trim()
  if (!SHA.test(mergeBase) || mergeBase === prevHead) return false
  const leftFiles = entriesOf(
    await steps.step(
      `checking train paths`,
      git(`diff`, `--name-only`, `--no-renames`, `-z`, mergeBase, prevHead),
    ),
  )
  if (leftFiles.length === 0) return false
  const leftSet = new Set(leftFiles)
  const rightFiles = entriesOf(
    await steps.step(
      `checking candidate paths`,
      git(`diff`, `--name-only`, `--no-renames`, `-z`, mergeBase, candHead),
    ),
  )
  const commonFiles = rightFiles.filter((file) => leftSet.has(file))
  for (const file of commonFiles) {
    const leftDiff = await steps.step(
      `diffing train file`,
      git(
        `--literal-pathspecs`,
        `diff`,
        `--no-renames`,
        `--no-ext-diff`,
        `--no-textconv`,
        `--no-color`,
        `--inter-hunk-context=0`,
        `-U0`,
        mergeBase,
        prevHead,
        `--`,
        file,
      ),
    )
    const rightDiff = await steps.step(
      `diffing candidate file`,
      git(
        `--literal-pathspecs`,
        `diff`,
        `--no-renames`,
        `--no-ext-diff`,
        `--no-textconv`,
        `--no-color`,
        `--inter-hunk-context=0`,
        `-U0`,
        mergeBase,
        candHead,
        `--`,
        file,
      ),
    )
    if (hasConvergentSameFileEdit(leftDiff, rightDiff)) return true
  }
  return false
}

/** Formats the generated body of a merge-train pull request. */
export function trainBody(
  base: string,
  baseSha: string,
  sources: readonly TrainSource[],
): string {
  const list = sources.map(({ pr, head }) => `- #${pr.slice(pr.indexOf(`#`) + 1)} at ${head}`)
  const issueNums = [
    ...new Set(sources.flatMap(({ issues }) => issues.map((ref) => Number(ref.split(`#`)[1])))),
  ].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b)
  const closes = issueNums.map((n) => `Closes #${n}`)
  return [
    `<!-- agent -->`,
    TRAIN_MARKER,
    `Automatic merge train combining ${sources.length} reviewed PRs on \`${base}\` ` +
    `(\`${baseSha.slice(0, 7)}\`).`,
    ``,
    `Included PRs:`,
    ...list,
    ...(closes.length ? [``, ...closes] : []),
  ].join(`\n`)
}

/** Parses included `{ pr, head }` entries from a merge-train body, or `null` if malformed. */
export function parseTrainBody(
  repo: string,
  body: string | null | undefined,
): { pr: string; head: string }[] | null {
  if (!body || body.length > TEXT_MAX) return null
  const lines = body.split(/\r?\n/)
  if (lines[0]?.trim() !== `<!-- agent -->` || lines[1]?.trim() !== TRAIN_MARKER) return null
  const entries: { pr: string; head: string }[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    const match = /^- #([1-9]\d*) at ([0-9a-f]{40})$/.exec(line.trim())
    if (!match) continue
    const pr = `${repo}#${match[1]}`
    if (seen.has(pr)) return null
    seen.add(pr)
    entries.push({ pr, head: match[2] })
  }
  return entries.length >= 2 ? entries : null
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

const prNumber = (ref: string) => Number(ref.slice(ref.indexOf(`#`) + 1))

const oldestFirst = (a: MergeCandidate, b: MergeCandidate) =>
  a.passedAt.localeCompare(b.passedAt) || prNumber(a.pr) - prNumber(b.pr)

function validateRepo(repo: string) {
  if (!ISSUE_REF.test(`${repo}#1`) || repo.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new StepStop(`${repo.slice(0, 120)} is no owner/repo`)
  }
}

/**
 * Host git implementation of {@link MergeTrainGit} running in detached scratch worktrees of each
 * repository's main checkout (`scratch-tree.ts`).
 */
export function mergeTrainer(ports: PrPushPorts): MergeTrainGit {
  return {
    async assemble({ repo, base, branch, candidates }) {
      validateRepo(repo)
      if (!safeBranch(base) || !safeBranch(branch) || !branch.startsWith(`train/`)) {
        throw new StepStop(`unsafe train or base branch name`)
      }
      const steps = stepsOf(ports.run)
      const tag = branch.slice(`train/`.length).replace(/[^A-Za-z0-9._-]/g, `_`)
      const baseRef = `refs/ringmaster-next/train-base/${tag}`
      const mainCheckout = checkoutOf(repo)
      const tempRefs: string[] = []
      try {
        return await inScratchTree(
          ports,
          steps,
          {
            repo,
            fetch: [`+refs/heads/${base}:${baseRef}`],
            refs: [baseRef],
            at: baseRef,
            fetchStep: `fetching ${base} for merge train`,
          },
          async (tree) => {
            const { git } = tree
            const baseSha = (await steps.step(`reading base head`, git(`rev-parse`, `HEAD`))).trim()
            if (!SHA.test(baseSha)) throw new StepStop(`base head could not be read`)
            const included: TrainSource[] = []
            const skipped: { pr: string; reason: string }[] = []
            for (const cand of candidates.slice(0, MAX_TRAIN_PRS)) {
              if (!SHA.test(cand.head) || !safeBranch(cand.branch)) {
                skipped.push({ pr: cand.pr, reason: `unsafe branch or head` })
                continue
              }
              const candRef = `refs/ringmaster-next/train-src/${tag}-${prNumber(cand.pr)}`
              tempRefs.push(candRef)
              const fetched = await steps.attempt(
                `fetching ${cand.pr}`,
                [
                  `git`,
                  `-C`,
                  mainCheckout,
                  `fetch`,
                  `--refmap=`,
                  `origin`,
                  `+refs/heads/${cand.branch}:${candRef}`,
                ],
              )
              if (!fetched.success) {
                skipped.push({ pr: cand.pr, reason: `fetch failed` })
                continue
              }
              const exists = await steps.attempt(
                `checking commit`,
                git(`cat-file`, `-e`, `${cand.head}^{commit}`),
              )
              if (!exists.success) {
                skipped.push({ pr: cand.pr, reason: `head commit missing` })
                continue
              }
              const prevHead = (await steps.step(`reading HEAD`, git(`rev-parse`, `HEAD`))).trim()
              const merged = await steps.attempt(
                `merging ${cand.pr}`,
                git(`merge`, `--no-ff`, `--no-edit`, cand.head),
              )
              if (!merged.success) {
                await steps.attempt(`aborting conflicted merge`, git(`merge`, `--abort`)).catch(
                  () => null,
                )
                skipped.push({ pr: cand.pr, reason: `merge conflict` })
                continue
              }
              const nextHead = (await steps.step(`reading HEAD`, git(`rev-parse`, `HEAD`))).trim()
              if (nextHead === prevHead) {
                skipped.push({ pr: cand.pr, reason: `already in base` })
                continue
              }
              const diffFiles = entriesOf(
                await steps.step(
                  `checking changed paths`,
                  git(`diff`, `--name-only`, `--no-renames`, `-z`, prevHead, nextHead),
                ),
              )
              if (diffFiles.some(touchesGithub)) {
                await steps.step(`reverting .github change`, git(`reset`, `--hard`, prevHead))
                skipped.push({ pr: cand.pr, reason: `touches .github/` })
                continue
              }
              if (await hasConvergentEdit(git, steps, prevHead, cand.head)) {
                await steps.step(
                  `reverting convergent same-file edit`,
                  git(`reset`, `--hard`, prevHead),
                )
                skipped.push({ pr: cand.pr, reason: `convergent same-file edits` })
                continue
              }
              included.push(cand)
            }
            if (included.length < 2) return null
            const allChanged = entriesOf(
              await steps.step(
                `checking train paths`,
                git(`diff`, `--name-only`, `--no-renames`, `-z`, baseSha, `HEAD`),
              ),
            )
            if (allChanged.some(touchesGithub)) return null
            const head = (await steps.step(`reading train head`, git(`rev-parse`, `HEAD`))).trim()
            if (!SHA.test(head)) throw new StepStop(`train head could not be read`)
            await pushPrHead(ports, steps, tree, repo, branch, `pushing merge train`)
            return { head, baseSha, included, skipped }
          },
        )
      } finally {
        for (const ref of tempRefs) {
          await ports.run([`git`, `-C`, mainCheckout, `update-ref`, `-d`, ref], {
            signal: AbortSignal.timeout(STEP_MS),
          }).catch(() => null)
        }
      }
    },

    async verify({ repo, base, branch, trainHead, sources }) {
      try {
        validateRepo(repo)
        if (
          !safeBranch(base) || !safeBranch(branch) || !branch.startsWith(`train/`) ||
          !SHA.test(trainHead) || sources.length < 2 || sources.some((s) => !SHA.test(s.head))
        ) return { ok: false, reason: `invalid train parameters` }
        const steps = stepsOf(ports.run)
        const tag = branch.slice(`train/`.length).replace(/[^A-Za-z0-9._-]/g, `_`)
        const baseRef = `refs/ringmaster-next/train-verify-base/${tag}`
        const trainRef = `refs/ringmaster-next/train-verify-head/${tag}`
        return await inScratchTree(
          ports,
          steps,
          {
            repo,
            fetch: [`+refs/heads/${base}:${baseRef}`, `+refs/heads/${branch}:${trainRef}`],
            refs: [baseRef, trainRef],
            at: trainRef,
            fetchStep: `fetching train for verification`,
          },
          async ({ git }) => {
            const actual = (await steps.step(`reading train head`, git(`rev-parse`, `HEAD`))).trim()
            if (actual !== trainHead) return { ok: false, reason: `train head moved` }
            const changed = entriesOf(
              await steps.step(
                `checking train diff`,
                git(`diff`, `--name-only`, `--no-renames`, `-z`, `${baseRef}...${trainHead}`),
              ),
            )
            if (changed.some(touchesGithub)) {
              return { ok: false, reason: `train diff touches .github/` }
            }
            const allowed = new Set(sources.map((s) => s.head))
            const seen = new Set<string>()
            const raw = (await steps.step(
              `inspecting train history`,
              git(`rev-list`, `--parents`, `--first-parent`, `${baseRef}..${trainHead}`),
            )).trim()
            if (!raw) return { ok: false, reason: `train has no commits past ${base}` }
            for (const line of raw.split(`\n`)) {
              const parts = line.trim().split(` `)
              if (parts.length !== 3) {
                return { ok: false, reason: `train contains non-merge commit ${parts[0]}` }
              }
              const [commit, firstParent, secondParent] = parts
              if (allowed.has(secondParent)) {
                seen.add(secondParent)
              } else {
                const isBase = await steps.attempt(
                  `checking base refresh parent`,
                  git(`merge-base`, `--is-ancestor`, secondParent, baseRef),
                )
                if (!isBase.success) {
                  return { ok: false, reason: `train contains unverified commit ${secondParent}` }
                }
              }
              const actualTree = (await steps.step(
                `reading merge tree`,
                git(`rev-parse`, `${commit}^{tree}`),
              )).trim()
              const clean = await steps.attempt(
                `recomputing clean merge tree`,
                git(`merge-tree`, `--write-tree`, `--no-messages`, firstParent, secondParent),
              )
              if (!clean.success) {
                return {
                  ok: false,
                  reason: `merge commit ${commit.slice(0, 7)} does not merge cleanly`,
                }
              }
              const expectedTree = clean.stdout.trim().split(`\n`)[0]?.trim() ?? ``
              if (!SHA.test(expectedTree) || actualTree !== expectedTree) {
                return {
                  ok: false,
                  reason: `merge commit ${commit.slice(0, 7)} tree differs from clean merge`,
                }
              }
            }
            for (const { pr, head } of sources) {
              if (!seen.has(head)) {
                return { ok: false, reason: `source ${pr} at ${head.slice(0, 7)} missing in train` }
              }
            }
            return { ok: true }
          },
        )
      } catch (error) {
        return { ok: false, reason: messageOf(error) }
      }
    },

    async refresh({ repo, base, branch, trainHead }) {
      try {
        validateRepo(repo)
        if (
          !safeBranch(base) || !safeBranch(branch) || !branch.startsWith(`train/`) ||
          !SHA.test(trainHead)
        ) return { ok: false, reason: `invalid refresh parameters` }
        const steps = stepsOf(ports.run)
        const tag = branch.slice(`train/`.length).replace(/[^A-Za-z0-9._-]/g, `_`)
        const baseRef = `refs/ringmaster-next/train-refresh-base/${tag}`
        const trainRef = `refs/ringmaster-next/train-refresh-head/${tag}`
        return await inScratchTree(
          ports,
          steps,
          {
            repo,
            fetch: [`+refs/heads/${base}:${baseRef}`, `+refs/heads/${branch}:${trainRef}`],
            refs: [baseRef, trainRef],
            at: trainRef,
            fetchStep: `fetching train for refresh`,
          },
          async (tree) => {
            const { git } = tree
            const actual = (await steps.step(`reading train head`, git(`rev-parse`, `HEAD`))).trim()
            if (actual !== trainHead) return { ok: false, reason: `train head moved` }
            const merged = await steps.attempt(
              `merging ${base} into train`,
              git(
                `merge`,
                `--no-ff`,
                `--no-edit`,
                `-m`,
                `Merge origin/${base} into ${branch}`,
                baseRef,
              ),
            )
            if (!merged.success) {
              await steps.attempt(`aborting conflicted refresh`, git(`merge`, `--abort`)).catch(
                () => null,
              )
              return { ok: false, reason: `merge conflict refreshing train` }
            }
            const nextHead = (await steps.step(`reading refreshed head`, git(`rev-parse`, `HEAD`)))
              .trim()
            if (nextHead === trainHead) return { ok: false, reason: `train already up to date` }
            const changed = entriesOf(
              await steps.step(
                `checking refreshed paths`,
                git(`diff`, `--name-only`, `--no-renames`, `-z`, `${baseRef}...HEAD`),
              ),
            )
            if (changed.some(touchesGithub)) {
              return { ok: false, reason: `refreshed train touches .github/` }
            }
            await pushPrHead(ports, steps, tree, repo, branch, `pushing refreshed merge train`)
            return { ok: true, head: nextHead }
          },
        )
      } catch (error) {
        return { ok: false, reason: messageOf(error) }
      }
    },
  }
}

async function closeTrain(
  deps: MergeDeps,
  repo: string,
  trainPr: string,
  branch: string,
  reason: string,
): Promise<void> {
  const comment = `<!-- agent -->\nClosing merge train: ${reason}.`
  await deps.github.closePull(trainPr, comment).catch((error) =>
    deps.log(oneLine(`${SOURCE}: ${trainPr} close failed: ${messageOf(error)}`))
  )
  if (safeBranch(branch) && branch.startsWith(`train/`)) {
    await deps.github.deleteBranch(repo, branch).catch((error) =>
      deps.log(oneLine(`${SOURCE}: ${trainPr} delete branch ${branch} failed: ${messageOf(error)}`))
    )
  }
}

async function markAllFailed(
  manifest: readonly { pr: string; head: string }[],
  helpers: TrainHelpers,
): Promise<void> {
  for (const { pr, head } of manifest) await helpers.markTrainFailed(pr, head)
}

function syntheticCandidate(trainPr: string, head: string, rule: CheckRule): MergeCandidate {
  return {
    pr: trainPr,
    head,
    item: trainPr,
    title: `[Train]`,
    passedAt: ``,
    fixesRedMain: false,
    redFix: null,
    builtFor: null,
    checks: rule,
    stopped: null,
  }
}

function countRefreshes(view: MergeView): number {
  const owner = install().owner
  return (view.comments ?? []).filter((c) =>
    c.author?.login === owner && c.body.trimStart().startsWith(`<!-- agent -->`) &&
    c.body.includes(TRAIN_REFRESH_MARKER)
  ).length
}

const noneResult = (): TrainSettle => ({ active: false, closed: false, riding: new Set() })
const closedResult = (): TrainSettle => ({ active: false, closed: true, riding: new Set() })

/** Checks cached candidate state for every source PR without making GitHub API calls. */
async function trainSourcesFresh(
  manifest: readonly { pr: string; head: string }[],
  open: readonly MergeCandidate[],
  helpers: TrainHelpers,
): Promise<boolean> {
  const byPr = new Map(open.map((cand) => [cand.pr, cand]))
  for (const { pr, head } of manifest) {
    const cand = byPr.get(pr)
    if (
      !cand || cand.head !== head || cand.title.startsWith(WIP) || !cand.checks.merging ||
      cand.checks.manualOnly
    ) {
      return false
    }
    if (await helpers.leadLive(pr, head, cand.item)) return false
    const cached = helpers.sourceState(pr)
    if (
      cached && (
        cached.state !== `OPEN` || cached.isDraft || cached.title.startsWith(WIP) ||
        cached.labels?.some(({ name }) => OWNER_LABELS.includes(name)) ||
        cached.headRefOid !== head
      )
    ) {
      return false
    }
  }
  return true
}

async function reserveBaseIfEligible(
  trainPr: string,
  view: MergeView,
  manifest: readonly { pr: string; head: string }[],
  open: readonly MergeCandidate[],
  waited: number,
  deps: MergeDeps,
  helpers: TrainHelpers,
): Promise<TrainReservation | null> {
  if (waited >= MAX_TRAIN_RESERVE_MS) return null
  if (await deps.manualOnly(projectOf(trainPr))) return null
  if (!await trainSourcesFresh(manifest, open, helpers)) return null
  return { base: view.baseRefName, pr: trainPr }
}

async function holdOrTimeoutTrain(
  repo: string,
  trainPr: string,
  view: MergeView,
  manifest: readonly { pr: string; head: string }[],
  riding: Set<string>,
  open: readonly MergeCandidate[],
  allowReserve: boolean,
  why: string,
  deps: MergeDeps,
  helpers: TrainHelpers,
): Promise<TrainSettle> {
  const { since } = await helpers.tallyPending(trainPr, view.headRefOid)
  const waited = deps.now().getTime() - since.getTime()
  if (waited >= MAX_TRAIN_PENDING_MS) {
    const reason = `timed out waiting (${why}); returning PRs to single-PR queue`
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${reason}`))
    await markAllFailed(manifest, helpers)
    await closeTrain(deps, repo, trainPr, view.headRefName, reason)
    return closedResult()
  }
  const reservedBase = allowReserve && countRefreshes(view) > 0
    ? await reserveBaseIfEligible(trainPr, view, manifest, open, waited, deps, helpers)
    : null
  deps.log(oneLine(`${SOURCE}: ${trainPr} held: ${why}`))
  return { active: true, closed: false, riding, reservedBase }
}

/**
 * Checks for an active engine-managed merge-train PR in `repo` and advances its lifecycle (wait,
 * refresh, close on failure/staleness/timeout, or re-verify and `--merge`). Never touches PRs
 * lacking `TRAIN_MARKER` or carrying owner labels (`manual` / `needs-decision`).
 */
export async function settleActiveTrain(
  repo: string,
  open: readonly MergeCandidate[],
  deps: MergeDeps,
  helpers: TrainHelpers,
): Promise<TrainSettle> {
  const trainGit = deps.mergeTrain
  if (!trainGit || deps.signal?.aborted) return noneResult()
  const rule = open.find((pr) => pr.checks.merging && !pr.checks.manualOnly)?.checks
  if (!rule) return noneResult()
  const trains = await deps.github.openTrainPulls(repo).catch((error) => {
    deps.log(oneLine(`${SOURCE}: ${repo} train lookup failed: ${messageOf(error)}`))
    return null
  })
  if (!trains || trains.length === 0) return noneResult()
  const activeTrain = trains[0]
  const trainPr = `${repo}#${activeTrain.number}`
  const view = await deps.github.mergeView(trainPr).catch((error) => {
    deps.log(oneLine(`${SOURCE}: ${trainPr} read failed: ${messageOf(error)}`))
    return null
  })
  if (!view || view.state !== `OPEN`) return noneResult()
  const owner = install().owner
  if (view.author?.login !== owner || view.isCrossRepository) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: train PR is not owned by ${owner}`))
    return { active: true, closed: false, riding: new Set() }
  }
  // Never close or delete a hand-made `[Train]` / `train/` PR that lacks the engine marker.
  if (!view.body?.includes(TRAIN_MARKER)) {
    return noneResult()
  }
  // Check draft and owner labels BEFORE parsing manifest or entering any close/delete path.
  if (view.isDraft || view.labels?.some(({ name }) => OWNER_LABELS.includes(name))) {
    const heldRiding = new Set(parseTrainBody(repo, view.body)?.map((entry) => entry.pr) ?? [])
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: train PR is a draft or has an owner label`))
    return { active: true, closed: false, riding: heldRiding }
  }
  const manifest = parseTrainBody(repo, view.body)
  if (!manifest) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: malformed merge train manifest`))
    await closeTrain(deps, repo, trainPr, view.headRefName, `malformed merge train manifest`)
    return closedResult()
  }
  const riding = new Set(manifest.map((entry) => entry.pr))
  const synthetic = syntheticCandidate(trainPr, view.headRefOid, rule)
  const main = await helpers.readMain(repo)
  const mainWhy = helpers.mainHold(main, synthetic)
  if (mainWhy) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: ${mainWhy}`))
    return { active: true, closed: false, riding }
  }
  if (view.mergeable === `CONFLICTING`) {
    deps.log(
      oneLine(`${SOURCE}: ${trainPr} closed: merge train conflicts with ${view.baseRefName}`),
    )
    await closeTrain(
      deps,
      repo,
      trainPr,
      view.headRefName,
      `conflicts with ${view.baseRefName}; returning PRs to queue`,
    )
    return closedResult()
  }
  const { rollup, hold: checkHold } = await helpers.checks(synthetic, view)
  const states = rollup.map(checkState)
  if (states.includes(`ACTION_REQUIRED`)) {
    return await holdOrTimeoutTrain(
      repo,
      trainPr,
      view,
      manifest,
      riding,
      open,
      false,
      `CI needs approval`,
      deps,
      helpers,
    )
  }
  const allFinished = states.length > 0 &&
    states.every((s) => GREEN.includes(s) || RED_CHECK.includes(s))
  if (allFinished && states.some((s) => REAL_FAILURE.includes(s))) {
    deps.log(
      oneLine(
        `${SOURCE}: ${trainPr} closed: train CI failed, returning ${manifest.length} PR(s) to single-PR queue`,
      ),
    )
    await markAllFailed(manifest, helpers)
    await closeTrain(
      deps,
      repo,
      trainPr,
      view.headRefName,
      `CI failed; returning included PRs to the single-PR queue`,
    )
    return closedResult()
  }
  if (allFinished && states.some((s) => STOPPED_CHECK.includes(s))) {
    let capped = false
    for (const { pr, head } of manifest) {
      const { count } = await helpers.tallyTrainCancelled(pr, head)
      if (count >= MAX_TRAIN_CANCELLED_CLOSES) {
        capped = true
        await helpers.markTrainFailed(pr, head)
      }
    }
    const reason = capped
      ? `CI run cancelled/stopped ${MAX_TRAIN_CANCELLED_CLOSES} times; returning PRs to single-PR queue`
      : `CI run was cancelled or stopped; rebuilding on next pass`
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${reason}`))
    await closeTrain(deps, repo, trainPr, view.headRefName, reason)
    return closedResult()
  }
  if (view.mergeStateStatus === `BEHIND`) {
    return await refreshTrain(repo, trainPr, view, manifest, riding, open, deps, helpers)
  }
  if (checkHold || view.mergeable !== `MERGEABLE`) {
    return await holdOrTimeoutTrain(
      repo,
      trainPr,
      view,
      manifest,
      riding,
      open,
      true,
      checkHold ?? `GitHub says it is ${view.mergeable}`,
      deps,
      helpers,
    )
  }
  if (await deps.manualOnly(projectOf(trainPr))) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: manual merge only`))
    return { active: true, closed: false, riding }
  }
  const push = await helpers.pushHold(synthetic, view, main)
  if (push.why !== null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: ${push.why}`))
    return { active: true, closed: false, riding }
  }
  // Check for overlapping file edits or new migrations on main since the train branched off.
  const tip = push.tip ?? (await deps.github.defaultTip(repo).catch(() => null))?.oid
  if (!tip) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: default branch tip could not be read`))
    return { active: true, closed: false, riding }
  }
  const overlapped = await deps.github.overlaps(repo, tip, view.headRefOid).catch(() => null)
  if (overlapped === null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: file overlap comparison failed`))
    return { active: true, closed: false, riding }
  }
  if (overlapped) {
    return await refreshTrain(repo, trainPr, view, manifest, riding, open, deps, helpers)
  }
  const migrations = await deps.github.migrationsGained(
    repo,
    view.baseRefName,
    view.headRefOid,
    tip,
  ).catch(() => null)
  if (migrations === null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: migration comparison failed`))
    return { active: true, closed: false, riding }
  }
  if (migrations.length > 0) {
    return await refreshTrain(repo, trainPr, view, manifest, riding, open, deps, helpers)
  }
  // Fresh re-verification of every included source PR and git diff before merging.
  const byPr = new Map(open.map((cand) => [cand.pr, cand]))
  const verifiedSources: {
    cand: MergeCandidate
    view: MergeView
    issues: string[]
  }[] = []
  const abortStale = async (why: string): Promise<TrainSettle> => {
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${why}`))
    await closeTrain(deps, repo, trainPr, view.headRefName, why)
    return closedResult()
  }
  const defaultBranch = await deps.github.defaultBranch(repo).catch(() => null)
  if (defaultBranch === null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: default branch could not be read`))
    return { active: true, closed: false, riding }
  }
  if (view.baseRefName !== defaultBranch) {
    return await abortStale(`train base is not the default branch`)
  }
  const trainFiles = await deps.github.pullFiles(trainPr)
  if (trainFiles?.some(touchesGithub)) {
    return await abortStale(`train diff touches .github/`)
  }
  for (const { pr, head } of manifest) {
    const cand = byPr.get(pr)
    if (!cand || cand.head !== head || !cand.checks.merging || cand.checks.manualOnly) {
      return await abortStale(
        `source ${pr} is no longer an eligible candidate at ${head.slice(0, 7)}`,
      )
    }
    if (await helpers.leadLive(pr, head, cand.item)) {
      return await abortStale(`source ${pr} is claimed by an active lead run`)
    }
    const sourceView = await deps.github.mergeView(pr).catch(() => null)
    if (
      !sourceView || sourceView.state !== `OPEN` || sourceView.author?.login !== owner ||
      sourceView.isCrossRepository || sourceView.isDraft || sourceView.title.startsWith(WIP) ||
      sourceView.labels?.some(({ name }) => OWNER_LABELS.includes(name)) ||
      sourceView.headRefOid !== head || gatePassedHead(sourceView.comments ?? []) !== head
    ) {
      return await abortStale(
        `source ${pr} changed, closed, or lost its gate at ${head.slice(0, 7)}`,
      )
    }
    const baseInfo = await deps.github.pullBase(pr).catch(() => null)
    if (
      !baseInfo || sourceView.baseRefName !== baseInfo.main ||
      gateOutdated(sourceView.comments ?? [], head, baseInfo.changedAt)
    ) {
      return await abortStale(`source ${pr} base changed after its gate passed`)
    }
    const issues = prIssues(pr, sourceView.closingIssuesReferences, cand.builtFor, cand.listedAs)
    const issueWhy = await helpers.issuesHold(cand, issues, trainPr)
    if (issueWhy) return await abortStale(`source ${pr} held by issues: ${issueWhy}`)
    const files = await deps.github.pullFiles(pr)
    if (!files || files.some(touchesGithub)) {
      return await abortStale(`source ${pr} files unreadable or touch .github/`)
    }
    verifiedSources.push({ cand, view: sourceView, issues })
  }
  const gitCheck = await trainGit.verify({
    repo,
    base: view.baseRefName,
    branch: view.headRefName,
    trainHead: view.headRefOid,
    sources: manifest,
  })
  if (!gitCheck.ok) return await abortStale(`git verification failed: ${gitCheck.reason}`)
  if (await deps.manualOnly(projectOf(trainPr))) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: manual merge only`))
    return { active: true, closed: false, riding }
  }
  let mergeErr = await deps.github.mergePull(trainPr, view.headRefOid, `merge`).then(
    () => null,
    messageOf,
  )
  if (mergeErr !== null && !BEHIND_ERROR.test(mergeErr)) {
    const after = await deps.github.mergeView(trainPr).catch(() => null)
    if (after?.state === `MERGED` && after.headRefOid === view.headRefOid) mergeErr = null
  }
  if (mergeErr !== null) {
    if (BEHIND_ERROR.test(mergeErr)) {
      return await refreshTrain(repo, trainPr, view, manifest, riding, open, deps, helpers, true)
    }
    const { count } = await helpers.tallyMergeFailed(trainPr, view.headRefOid)
    if (count >= MAX_TRAIN_MERGE_FAILURES) {
      const why = `merge failed ${count} times: ${mergeErr}`
      deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${why}`))
      await markAllFailed(manifest, helpers)
      await closeTrain(deps, repo, trainPr, view.headRefName, why)
      return closedResult()
    }
    deps.log(
      oneLine(
        `${SOURCE}: ${trainPr} merge failed (${count} of ${MAX_TRAIN_MERGE_FAILURES}): ${mergeErr}`,
      ),
    )
    return { active: true, closed: false, riding }
  }
  helpers.recordTrainMerged(repo, rule, push.tip)
  deps.log(
    oneLine(
      `${SOURCE}: ${trainPr} merged at ${
        view.headRefOid.slice(0, 7)
      } (${verifiedSources.length} PRs)`,
    ),
  )
  for (const { cand, view: sourceView, issues } of verifiedSources) {
    helpers.markSourceMerged(cand.pr, sourceView)
    if (
      !sourceView.isCrossRepository && sourceView.headRefName !== view.baseRefName &&
      safeBranch(sourceView.headRefName)
    ) {
      // Re-check live head before deleting so a late push to the source branch is never lost.
      const liveSource = await deps.github.mergeView(cand.pr).catch(() => null)
      if (
        liveSource && liveSource.headRefOid === cand.head &&
        liveSource.headRefName === sourceView.headRefName && !liveSource.isCrossRepository
      ) {
        await deps.github.deleteBranch(repo, sourceView.headRefName).catch((error) =>
          deps.log(
            oneLine(
              `${SOURCE}: ${cand.pr} delete branch ${sourceView.headRefName} failed: ${
                messageOf(error)
              }`,
            ),
          )
        )
      } else {
        deps.log(
          oneLine(
            `${SOURCE}: ${cand.pr} kept branch ${sourceView.headRefName}: head moved or unreadable`,
          ),
        )
      }
    }
    const closed = {
      pr: cand.pr,
      head: cand.head,
      branch: sourceView.headRefName,
      issues,
    }
    const lines = deps.cleanups
      ? await deps.cleanups.finish(
        { ...closed, builtFor: cand.builtFor, body: sourceView.body },
        deps.checkouts,
      )
      : [
        ...await closeOut(deps.github, deps.checkouts, closed),
        ...await closeNarrowed(deps.github, cand.pr, cand.builtFor, sourceView.body),
      ]
    for (const line of lines) deps.log(oneLine(`${SOURCE}: ${line}`))
  }
  return { active: false, closed: false, riding }
}

async function refreshTrain(
  repo: string,
  trainPr: string,
  view: MergeView,
  manifest: readonly { pr: string; head: string }[],
  riding: Set<string>,
  open: readonly MergeCandidate[],
  deps: MergeDeps,
  helpers: TrainHelpers,
  forceFresh = false,
): Promise<TrainSettle> {
  const byPr = new Map(open.map((cand) => [cand.pr, cand]))
  let unread: string | null = null
  for (const { pr, head } of manifest) {
    const cand = byPr.get(pr)
    const cached = helpers.sourceState(pr)
    const needsConfirm = forceFresh || !cand || cand.head !== head || !cached ||
      cached.state !== `OPEN` || cached.headRefOid !== head
    if (!needsConfirm) continue
    const sourceView = await deps.github.mergeView(pr).catch(() => null)
    if (!sourceView) {
      unread ??= pr
      continue
    }
    if (sourceView.state !== `OPEN` || sourceView.headRefOid !== head) {
      const why = `source ${pr} merged, closed, or changed from ${head.slice(0, 7)}`
      deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${why}`))
      await closeTrain(deps, repo, trainPr, view.headRefName, why)
      return closedResult()
    }
  }
  if (unread !== null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} held: source ${unread} state could not be read`))
    return { active: true, closed: false, riding }
  }
  const refreshes = countRefreshes(view)
  if (refreshes >= MAX_TRAIN_REFRESHES) {
    const why = `exceeded ${MAX_TRAIN_REFRESHES} base refreshes; returning PRs to single-PR queue`
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${why}`))
    await markAllFailed(manifest, helpers)
    await closeTrain(deps, repo, trainPr, view.headRefName, why)
    return closedResult()
  }
  // Post the refresh marker BEFORE pushing so a failed comment never produces an uncounted refresh.
  const commentErr = await deps.github.commentPull(
    trainPr,
    `<!-- agent -->\n${TRAIN_REFRESH_MARKER}\nRefreshing merge train with ` +
      `\`origin/${view.baseRefName}\` from \`${view.headRefOid.slice(0, 7)}\`.`,
  ).then(() => null, messageOf)
  if (commentErr !== null) {
    deps.log(oneLine(`${SOURCE}: ${trainPr} refresh aborted: comment failed: ${commentErr}`))
    return { active: true, closed: false, riding }
  }
  const result = await deps.mergeTrain!.refresh({
    repo,
    base: view.baseRefName,
    branch: view.headRefName,
    trainHead: view.headRefOid,
  })
  if (!result.ok) {
    const why = `base refresh failed (${result.reason})`
    deps.log(oneLine(`${SOURCE}: ${trainPr} closed: ${why}`))
    await closeTrain(deps, repo, trainPr, view.headRefName, why)
    return closedResult()
  }
  const { since } = await helpers.tallyPending(trainPr, result.head)
  const waited = deps.now().getTime() - since.getTime()
  const reservedBase = await reserveBaseIfEligible(
    trainPr,
    view,
    manifest,
    open,
    waited,
    deps,
    helpers,
  )
  deps.log(
    oneLine(
      `${SOURCE}: ${trainPr} refreshed with origin/${view.baseRefName} at ${
        result.head.slice(0, 7)
      }`,
    ),
  )
  return { active: true, closed: false, riding, reservedBase }
}

/**
 * Forms a new history-preserving merge train when `pool` holds at least two eligible gate-passed
 * owner PRs queued behind `BEHIND` or `pushHold` (for `!mergeAll`). Returns the set of PR refs
 * included in the opened train PR (empty when no train formed).
 */
export async function formMergeTrain(
  repo: string,
  pool: readonly MergeCandidate[],
  deps: MergeDeps,
  helpers: TrainHelpers,
): Promise<Set<string>> {
  const none = new Set<string>()
  const trainGit = deps.mergeTrain
  if (!trainGit || deps.signal?.aborted) return none
  const unique = [...new Map(pool.map((pr) => [pr.pr, pr])).values()].sort(oldestFirst)
  if (unique.length < 2) return none
  const first = unique[0]
  if (!first.checks.merging || first.checks.manualOnly || first.stopped !== null) return none
  if (await deps.manualOnly(projectOf(first.item))) return none
  const main = await helpers.readMain(repo)
  if (helpers.mainHold(main, { ...first, fixesRedMain: false }) !== null) return none
  const allowed = await deps.github.allowsMergeCommit(repo).catch((error) => {
    deps.log(oneLine(`${SOURCE}: ${repo} skipped train: ${messageOf(error)}`))
    return false
  })
  if (!allowed) {
    deps.log(oneLine(`${SOURCE}: ${repo} skipped train: merge commits disabled`))
    return none
  }
  const owner = install().owner
  const eligible: TrainSource[] = []
  const claimedIssues = new Set<string>()
  let defaultBranch: string | null = null
  for (const pr of unique) {
    if (eligible.length >= MAX_TRAIN_PRS) break
    if (!pr.checks.merging || pr.checks.manualOnly || pr.stopped !== null) continue
    if (await helpers.hasTrainFailed(pr.pr, pr.head)) continue
    if (await helpers.leadLive(pr.pr, pr.head, pr.item)) continue
    const view = helpers.cachedView(pr.pr) ??
      await deps.github.mergeView(pr.pr).catch(() => null)
    if (
      !view || view.state !== `OPEN` || view.author?.login !== owner || view.isCrossRepository ||
      view.isDraft || view.title.startsWith(WIP) ||
      view.labels?.some(({ name }) => OWNER_LABELS.includes(name)) ||
      view.headRefOid !== pr.head || gatePassedHead(view.comments ?? []) !== pr.head ||
      view.mergeable === `CONFLICTING`
    ) continue
    const baseInfo = await deps.github.pullBase(pr.pr).catch(() => null)
    if (
      !baseInfo || view.baseRefName !== baseInfo.main ||
      gateOutdated(view.comments ?? [], pr.head, baseInfo.changedAt)
    ) continue
    const { rollup, hold } = await helpers.checks(pr, view)
    const states = rollup.map(checkState)
    if (hold !== null || states.some((s) => RED_CHECK.includes(s))) continue
    const issues = prIssues(pr.pr, view.closingIssuesReferences, pr.builtFor, pr.listedAs)
    if (issues.some((issue) => claimedIssues.has(issue))) continue
    if (await helpers.issuesHold(pr, issues) !== null) continue
    const files = await deps.github.pullFiles(pr.pr)
    if (!files || files.length >= 100 || files.some(touchesGithub)) continue
    defaultBranch ??= baseInfo.main
    for (const issue of issues) claimedIssues.add(issue)
    eligible.push({ pr: pr.pr, head: pr.head, branch: view.headRefName, issues })
  }
  if (eligible.length < 2 || !defaultBranch) return none
  const tip = await helpers.mainTip(repo) ?? `0000000`
  const branch = `train/${tip.slice(0, 7)}-${Math.floor(deps.now().getTime() / 1000)}`
  const assembled = await trainGit.assemble({
    repo,
    base: defaultBranch,
    branch,
    candidates: eligible,
  }).catch((error) => {
    deps.log(oneLine(`${SOURCE}: ${repo} merge train assembly failed: ${messageOf(error)}`))
    return null
  })
  if (!assembled || assembled.included.length < 2) {
    deps.log(oneLine(`${SOURCE}: ${repo} skipped train: fewer than 2 PRs merged cleanly`))
    return none
  }
  const title = `[Train] Merge ${assembled.included.length} reviewed PRs`
  const body = trainBody(defaultBranch, assembled.baseSha, assembled.included)
  let trainPr: string
  try {
    trainPr = await deps.github.createPull(repo, defaultBranch, branch, title, body)
  } catch (error) {
    await deps.github.deleteBranch(repo, branch).catch(() => {})
    deps.log(oneLine(`${SOURCE}: ${repo} merge train PR create failed: ${messageOf(error)}`))
    return none
  }
  deps.log(
    oneLine(
      `${SOURCE}: opened merge train ${trainPr} (${assembled.included.length} PRs on ${branch})`,
    ),
  )
  return new Set(assembled.included.map((s) => s.pr))
}
