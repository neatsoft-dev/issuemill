/**
 * Saves the work a run left unpushed when its end leaves the issue open (docs/engine-queue.md,
 * "Claims"): its finished commits would otherwise sit only in a local worktree, and the next run
 * would spend its time building them again. Ported from the old engine's `src/run-rescue.ts`, with
 * the same handoff wording, since leads already read that format.
 *
 * @module
 */
import type postgres from "postgres"
import { checkoutOf } from "@server/engine-settings/install.ts"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { addEvent } from "@server/engine-runs/store.ts"
import { RESCUE_PUSH_MS, type Run, RunEventKind, RunStatus } from "@server/engine-runs/run.ts"
import { type Exec, GH_TIMEOUT_MS } from "./github.ts"

/** The most of a command's output a handoff quotes. */
const OUTPUT_TAIL_CHARS = 300

/** The heading of the handoff section the rescue adds. */
const HEADING = `## Unpushed work`

/** One entry of `git worktree list --porcelain`; `branch` is unset on a detached HEAD. */
export interface Worktree {
  path?: string
  head?: string
  branch?: string
}

/** Parses `git worktree list --porcelain`. Git lists the main checkout first. */
export function parseWorktrees(porcelain: string): Worktree[] {
  return porcelain.split(/\n\n+/).filter((block) => block.trim()).map((block) => ({
    path: /^worktree (.+)$/m.exec(block)?.[1],
    head: /^HEAD (\w+)$/m.exec(block)?.[1],
    branch: /^branch refs\/heads\/(.+)$/m.exec(block)?.[1],
  }))
}

/** The run whose work is being saved. `events` is its event log. */
export interface RescuedRun {
  cwd: string
  startedAt: Date
  events: string
  /**
   * The commits handed over for merging and still pending, by this run or another item's; a branch
   * whose open pull request is at one of them is not pushed.
   */
  mergeHeads: string[]
  /** The worktrees the item's stored reason names as left unpushed by an earlier run. */
  leftBefore?: string[]
}

/** Another run still going. `events` is its event log; `null`: the log could not be read. */
export interface ActiveRun {
  id: string
  cwd: string
  events: string | null
}

/** What {@link rescueUnpushed} needs from the host: commands, and the home the checkouts are in. */
export interface RescuePorts {
  exec: Exec
  home: string
}

/**
 * Whether `text` names the folder `path` itself: `/w/fix/foo` and `/w/fix/foo/src/a.ts` name
 * `/w/fix/foo`, `/w/fix/foo-bar` and `/w/fix/foo+backup` do not. A dot counts as part of a longer
 * name only when more of the name follows it, so a sentence may end on the path.
 */
export function namesPath(text: string, path: string): boolean {
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) {
    const next = text.slice(at + path.length, at + path.length + 2)
    if (!/^(?:[\w+-]|\.[\w+-])/.test(next)) return true
  }
  return false
}

/** Every string inside a tool call's input, however deep. */
function strings(value: unknown): string[] {
  if (typeof value === `string`) return [value]
  return value && typeof value === `object` ? Object.values(value).flatMap(strings) : []
}

/**
 * The text of the tool calls a run made itself, from its event log. Tool results, user messages,
 * system lines and malformed lines are left out: they can quote any path on the machine, such as
 * the output of `git worktree list`, without the run having worked there.
 */
export function ownToolInput(events: string): string {
  const own: string[] = []
  for (const line of events.split(`\n`)) {
    try {
      const event = JSON.parse(line)
      const content = event?.type === `assistant` ? event.message?.content : null
      if (!Array.isArray(content)) continue
      for (const item of content) {
        if (item?.type === `tool_use`) own.push(...strings(item.input))
      }
    } catch {
      continue
    }
  }
  return own.join(`\n`)
}

/** Runs a command; one that throws counts as a failed one. */
async function attempt(
  exec: Exec,
  argv: string[],
  signal: AbortSignal,
): Promise<RunCommandResult> {
  try {
    return await exec(argv, { signal })
  } catch (error) {
    return { success: false, code: -1, stdout: ``, stderr: String(error) }
  }
}

/** Runs git in `dir`; a read gets its own {@link GH_TIMEOUT_MS} unless `signal` is given. */
export function git(
  exec: Exec,
  dir: string,
  args: string[],
  signal = AbortSignal.timeout(GH_TIMEOUT_MS),
): Promise<RunCommandResult> {
  return attempt(exec, [`git`, `-C`, dir, ...args], signal)
}

/** The end of a failed command's output, on one line. */
export function outputTail(result: RunCommandResult): string {
  const text = (result.stderr || result.stdout).replace(/\s+/g, ` `).trim()
  return text.slice(-OUTPUT_TAIL_CHARS) || `the command exited with code ${result.code}`
}

/**
 * The result of `start`, or `null` when the deadline cut it off. It answers at the deadline even
 * while a hook still runs: aborting kills git, but the hook's children keep git's output pipe open,
 * and the command's result waits for that pipe to close.
 */
export function beforeDeadline(
  signal: AbortSignal,
  start: () => Promise<RunCommandResult>,
): Promise<RunCommandResult | null> {
  if (signal.aborted) return Promise.resolve(null)
  return Promise.race([
    start(),
    new Promise<null>((resolve) =>
      signal.addEventListener(`abort`, () => resolve(null), { once: true })
    ),
  ])
}

/** What a rescue did with a run's unpushed commits. */
export interface Rescued {
  /** The handoff section: its heading and one line per worktree, or nothing to say. */
  lines: string[]
  /** The worktrees whose commits are known to be, or may be, only on this machine. */
  unpushed: string[]
}

/** Why a branch is not pushed: the line to say, if any, and whether its commits are only local. */
interface Blocker {
  line: string | null
  local: boolean
}

/**
 * Why a branch must not be pushed, or `null` when it may be. `held` are the commits handed over for
 * merging that HEAD holds, `amount` its commits not on origin. The first that fits wins:
 *
 * - past the deadline nothing is asked: a branch with a held commit is kept back, and for any other
 *   the answer is `null`, so the caller says no push started;
 * - a merged pull request that holds HEAD leaves nothing to say;
 * - an open pull request of this branch at a held commit keeps it back: a push would move it past
 *   the gate;
 * - a failed check keeps the branch back;
 * - any other merged pull request keeps it back too: the branch may have been deleted on the remote,
 *   and a push would bring it back, also when a stale `origin/<branch>` ref is left.
 *
 * So a held commit that no open pull request of this branch is at stops nothing, as on a branch
 * stacked on a reviewed one.
 */
async function pushBlocker(
  exec: Exec,
  repo: string,
  path: string,
  branch: string,
  held: readonly string[],
  amount: string,
  signal: AbortSignal,
): Promise<Blocker | null> {
  const kept = (head: string): Blocker => ({
    line: `not pushed, because commit ${head.slice(0, 7)} of it was handed over for merging, ` +
      `and a push would hold that merge. Only that worktree holds its ${amount} not on origin.`,
    local: true,
  })
  const last = held.at(-1)
  if (signal.aborted) return last ? kept(last) : null
  // Without an answer, an open pull request at a held commit cannot be ruled out.
  const failed = (why: string): Blocker =>
    last ? kept(last) : {
      line:
        `the check for a merged pull request failed, so the commits exist only in that worktree. ${why}`,
      local: true,
    }
  const argv = [`gh`, `pr`, `list`, `--repo`, repo, `--head=${branch}`, `--state`, `all`]
  const found = await beforeDeadline(
    signal,
    () => attempt(exec, [...argv, `--json`, `number,headRefOid,state`], signal),
  )
  if (!found) return failed(`The check did not finish by the deadline.`)
  if (!found.success) return failed(`gh said: ${outputTail(found)}`)
  try {
    const list = JSON.parse(found.stdout)
    if (!Array.isArray(list)) return failed(`gh did not answer with a list.`)
    const pulls = list.filter((pull) => pull && typeof pull === `object`)
    const merged = pulls.filter(({ state }) => state === `MERGED`)
    for (const { headRefOid } of merged) {
      // Only a full commit id reaches git; a commit git does not have counts as not holding HEAD.
      if (typeof headRefOid !== `string` || !/^[0-9a-f]{40}$/.test(headRefOid)) continue
      const holds = await git(exec, path, [`merge-base`, `--is-ancestor`, `HEAD`, headRefOid])
      if (holds.success) return { line: null, local: false }
    }
    const reviewed = held.find((head) =>
      pulls.some(({ state, headRefOid }) => state === `OPEN` && headRefOid === head)
    )
    if (reviewed) return kept(reviewed)
    if (!merged.length) return null
    return {
      line: `left as it is, because its pull request #${merged[0].number} already merged. ` +
        `The remote branch stays deleted.`,
      local: false,
    }
  } catch {
    return failed(`gh did not answer with a list.`)
  }
}

/**
 * The text that names the folders the `active` runs use: each one's working folder and its own tool
 * calls ({@link ownToolInput}). A run whose log could not be read adds only its folder.
 */
export function runsText(active: readonly ActiveRun[]): string {
  return active.map(({ cwd, events }) => `${cwd}\n${ownToolInput(events ?? ``)}`).join(`\n`)
}

/**
 * Pushes the commits a run made in its own worktrees, and returns the handoff lines that report it
 * (a `## Unpushed work` heading and one line per worktree, or nothing when there is nothing to say)
 * with the worktrees whose commits are still only local. A list, count or time that cannot be read
 * gives a line and no path. It never throws: every failure becomes a line.
 *
 * A worktree counts when it is linked to the main checkout `<code root>/<repo name>` of
 * `issue`'s repository, is on a branch other than `main` or `master`, and the run's `cwd` or its
 * own tool calls name its path. One that an `active` run's `cwd` or tool calls name is left to that
 * run. While an active run's log cannot be read, only the run's `cwd` is pushed, since that run may
 * be using any other worktree.
 *
 * A worktree in `run.leftBefore` counts even when this run never named it, and its push is tried
 * again whatever the age of its tip.
 *
 * Any other branch is pushed only when its tip was committed during the run. No branch is pushed
 * when {@link pushBlocker} finds something against it: an open pull request of the branch at a commit
 * of `run.mergeHeads` (a push would move it past the gate), or a pull request that already merged.
 * The pull request checks and every push share one deadline, `pushMs`; with 0, nothing is asked or
 * pushed.
 */
export async function rescueUnpushed(
  ports: RescuePorts,
  issue: string,
  run: RescuedRun,
  active: ActiveRun[],
  pushMs = RESCUE_PUSH_MS,
): Promise<Rescued> {
  const { exec } = ports
  const repo = issue.split(`#`)[0]
  const main = checkoutOf(repo)
  const list = await git(exec, main, [`worktree`, `list`, `--porcelain`])
  if (!list.success) {
    const line = `- Could not list the worktrees of ${main}: ${outputTail(list)}`
    return { lines: [HEADING, line], unpushed: [] }
  }
  const own = `${run.cwd}\n${ownToolInput(run.events)}`
  const taken = runsText(active)
  const leftBefore = new Set(run.leftBefore)
  const unread = active.find(({ events }) => events === null)
  const trees = parseWorktrees(list.stdout).slice(1).filter(({ path, branch }) =>
    path && branch && ![`main`, `master`].includes(branch) &&
    (leftBefore.has(path) || namesPath(own, path)) && !namesPath(taken, path)
  )
  // Git stores whole seconds, so a commit in the run's first second counts as made during it.
  const startedSec = Math.floor(run.startedAt.getTime() / 1000)
  // One deadline for the pull request checks and pushes: the unit's stop limit covers them all.
  // A timer of 0 would fire late enough for a push to start, so 0 is aborted from the start.
  const signal = pushMs > 0 ? AbortSignal.timeout(pushMs) : AbortSignal.abort()
  const lines: string[] = []
  const unpushed: string[] = []
  for (const tree of trees) {
    const where = `\`${tree.path}\` on branch \`${tree.branch}\``
    const path = tree.path!
    const count = await git(exec, path, [
      `rev-list`,
      `--count`,
      `HEAD`,
      `--not`,
      `--remotes=origin`,
    ])
    if (!count.success) {
      lines.push(`- ${where}: could not count its unpushed commits: ${outputTail(count)}`)
      continue
    }
    const commits = Number(count.stdout.trim())
    if (!commits) continue
    const tip = await git(exec, path, [`log`, `-1`, `--format=%ct`])
    if (!tip.success) {
      lines.push(`- ${where}: could not read the time of its last commit: ${outputTail(tip)}`)
      continue
    }
    if (!leftBefore.has(path) && !(Number(tip.stdout.trim()) >= startedSec)) continue
    if (unread && !namesPath(run.cwd, path)) {
      lines.push(
        `- ${where}: not pushed, because the log of active run ${unread.id} could not be read ` +
          `and that run may be using this worktree. The commits exist only in that worktree.`,
      )
      unpushed.push(path)
      continue
    }
    const amount = `${commits} commit${commits === 1 ? `` : `s`}`
    const held: string[] = []
    for (const head of run.mergeHeads) {
      // A commit git does not have fails the command: git refuses a push onto such a head anyway.
      const found = await git(exec, path, [`merge-base`, `--is-ancestor`, head, `HEAD`])
      if (found.success) held.push(head)
    }
    const blocker = await pushBlocker(exec, repo, path, tree.branch!, held, amount, signal)
    if (blocker) {
      if (blocker.line) lines.push(`- ${where}: ${blocker.line}`)
      if (blocker.local) unpushed.push(path)
      continue
    }
    if (signal.aborted) {
      lines.push(
        `- ${where}: the deadline passed before the push of ${amount} started, so they exist ` +
          `only in that worktree.`,
      )
      unpushed.push(path)
      continue
    }
    // Fully qualified, so git never reads a branch named `+main` or `--mirror` as a force or an
    // option.
    const refspec = `refs/heads/${tree.branch}:refs/heads/${tree.branch}`
    const pushed = await beforeDeadline(
      signal,
      () => git(exec, path, [`push`, `origin`, refspec], signal),
    )
    if (!pushed) {
      lines.push(
        `- ${where}: the push of ${amount} did not finish by the deadline, so it may or may not ` +
          `have reached the remote.`,
      )
      unpushed.push(path)
      continue
    }
    if (!pushed.success) unpushed.push(path)
    lines.push(
      pushed.success
        ? `- ${where}: ${amount} pushed to origin.`
        : `- ${where}: the push of ${amount} was refused, so they exist only in that worktree. ` +
          `Git said: ${outputTail(pushed)}`,
    )
  }
  return { lines: lines.length ? [HEADING, ...lines] : [], unpushed }
}

/** What {@link rescueRun} needs from the host. */
export interface RescueDeps extends RescuePorts {
  sql: postgres.Sql
  now(): Date
  /** Run `id`'s event log, or `null` when it cannot be read. */
  readEvents(id: string): Promise<string | null>
}

/**
 * Pushes what `run` left unpushed on `issue` ({@link rescueUnpushed}, with its deadline `pushMs`),
 * and returns what it returns, with one note event per line under the heading. `mergeHeads` is
 * {@link RescuedRun.mergeHeads} and `leftBefore` {@link RescuedRun.leftBefore}. The other running
 * runs' worktrees are left alone; when they cannot be listed, they count as one active run whose
 * log cannot be read. When this run's own log cannot be read, only its working folder and
 * `leftBefore` are checked, and a line says so. Never throws.
 */
export async function rescueRun(
  deps: RescueDeps,
  run: Pick<Run, `id` | `cwd` | `startedAt`>,
  issue: string,
  mergeHeads: string[],
  leftBefore: string[] = [],
  pushMs?: number,
): Promise<Rescued> {
  const read = (id: string) => deps.readEvents(id).catch(() => null)
  const others = await deps.sql<{ id: string; cwd: string }[]>`
    SELECT id, cwd FROM runs WHERE status = ${RunStatus.Running} AND id != ${run.id}`
    .catch(() => null)
  const active: ActiveRun[] = others
    ? await Promise.all(others.map(async ({ id, cwd }) => ({ id, cwd, events: await read(id) })))
    : [{ id: `unknown`, cwd: ``, events: null }]
  const events = await read(run.id)
  const { cwd, startedAt } = run
  const rescued = { cwd, startedAt, events: events ?? ``, mergeHeads, leftBefore }
  const { lines, unpushed } = await rescueUnpushed(deps, issue, rescued, active, pushMs)
  if (events === null) {
    if (!lines.length) lines.push(HEADING)
    lines.push(
      `- The log of this run could not be read, so only its working folder \`${run.cwd}\` was ` +
        `checked.`,
    )
  }
  for (const line of lines.slice(1)) {
    await addEvent(deps.sql, run.id, RunEventKind.Note, line, deps.now()).catch(() => {})
  }
  return { lines, unpushed }
}
