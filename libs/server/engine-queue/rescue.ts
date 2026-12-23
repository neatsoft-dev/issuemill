/**
 * Saves the work of a run that ended with no answer (docs/engine-queue.md, "Claims"): its finished
 * commits would otherwise sit only in a local worktree, and the next run would spend its time
 * building them again. Ported from the old engine's `src/run-rescue.ts`, with the same handoff
 * wording, since leads already read that format.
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

/**
 * Why a branch with no `origin/<branch>` ref must not be pushed, or `null` when it may be. Such a
 * branch may have been squash-merged and deleted on the remote, and a push would bring it back. A
 * branch with the ref needs no check: its push is a plain fast-forward.
 */
async function pushBlocker(
  exec: Exec,
  repo: string,
  path: string,
  branch: string,
  signal: AbortSignal,
): Promise<string | null> {
  const ref = `refs/remotes/origin/${branch}`
  if ((await git(exec, path, [`rev-parse`, `--verify`, `--quiet`, ref])).success) return null
  const failed = (why: string) =>
    `the check for a merged pull request failed, so the commits exist only in that worktree. ${why}`
  const argv = [`gh`, `pr`, `list`, `--repo`, repo, `--head=${branch}`, `--state`, `merged`]
  const found = await beforeDeadline(
    signal,
    () => attempt(exec, [...argv, `--json`, `number`], signal),
  )
  if (!found) return failed(`The check did not finish by the deadline.`)
  if (!found.success) return failed(`gh said: ${outputTail(found)}`)
  try {
    const merged = JSON.parse(found.stdout)
    if (!Array.isArray(merged)) return failed(`gh did not answer with a list.`)
    return merged.length
      ? `left as it is, because its pull request #${merged[0].number} already merged. ` +
        `The remote branch stays deleted.`
      : null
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
 * Pushes the commits a run with no answer made in its own worktrees, and returns the handoff lines
 * that report it: a `## Unpushed work` heading and one line per worktree, or nothing when there is
 * nothing to say. It never throws: every failure becomes a line.
 *
 * A worktree counts when it is linked to the main checkout `<code root>/<repo name>` of
 * `issue`'s repository, is on a branch other than `main` or `master`, and the run's `cwd` or its
 * own tool calls name its path. One that an `active` run's `cwd` or tool calls name is left to that
 * run. While an active run's log cannot be read, only the run's `cwd` is pushed, since that run may
 * be using any other worktree.
 *
 * A branch is pushed only when its tip was committed during the run, and never when it has no
 * `origin/<branch>` ref and its pull request already merged. The merged check and every push share
 * one deadline, `pushMs`.
 */
export async function rescueUnpushed(
  ports: RescuePorts,
  issue: string,
  run: RescuedRun,
  active: ActiveRun[],
  pushMs = RESCUE_PUSH_MS,
): Promise<string[]> {
  const { exec } = ports
  const repo = issue.split(`#`)[0]
  const main = checkoutOf(repo)
  const list = await git(exec, main, [`worktree`, `list`, `--porcelain`])
  if (!list.success) {
    return [HEADING, `- Could not list the worktrees of ${main}: ${outputTail(list)}`]
  }
  const own = `${run.cwd}\n${ownToolInput(run.events)}`
  const taken = runsText(active)
  const unread = active.find(({ events }) => events === null)
  const trees = parseWorktrees(list.stdout).slice(1).filter(({ path, branch }) =>
    path && branch && ![`main`, `master`].includes(branch) && namesPath(own, path) &&
    !namesPath(taken, path)
  )
  // Git stores whole seconds, so a commit in the run's first second counts as made during it.
  const startedSec = Math.floor(run.startedAt.getTime() / 1000)
  // One deadline for the merged checks and the pushes: the unit's stop limit covers them together.
  const signal = AbortSignal.timeout(pushMs)
  const lines: string[] = []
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
    if (!(Number(tip.stdout.trim()) >= startedSec)) continue
    if (unread && !namesPath(run.cwd, path)) {
      lines.push(
        `- ${where}: not pushed, because the log of active run ${unread.id} could not be read ` +
          `and that run may be using this worktree. The commits exist only in that worktree.`,
      )
      continue
    }
    const blocker = await pushBlocker(exec, repo, path, tree.branch!, signal)
    if (blocker) {
      lines.push(`- ${where}: ${blocker}`)
      continue
    }
    const amount = `${commits} commit${commits === 1 ? `` : `s`}`
    if (signal.aborted) {
      lines.push(
        `- ${where}: the deadline passed before the push of ${amount} started, so they exist ` +
          `only in that worktree.`,
      )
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
      continue
    }
    lines.push(
      pushed.success
        ? `- ${where}: ${amount} pushed to origin.`
        : `- ${where}: the push of ${amount} was refused, so they exist only in that worktree. ` +
          `Git said: ${outputTail(pushed)}`,
    )
  }
  return lines.length ? [HEADING, ...lines] : []
}

/** What {@link rescueRun} needs from the host. */
export interface RescueDeps extends RescuePorts {
  sql: postgres.Sql
  now(): Date
  /** Run `id`'s event log, or `null` when it cannot be read. */
  readEvents(id: string): Promise<string | null>
}

/**
 * Pushes what `run`, which ended with no answer on `issue`, left unpushed, and returns the lines
 * for the next run's handoff, with one note event per line under the heading. The other running
 * runs' worktrees are left alone; when they cannot be listed, they count as one active run whose
 * log cannot be read. When this run's own log cannot be read, only its working folder is checked,
 * and a line says so. Never throws.
 */
export async function rescueRun(
  deps: RescueDeps,
  run: Pick<Run, `id` | `cwd` | `startedAt`>,
  issue: string,
): Promise<string[]> {
  const read = (id: string) => deps.readEvents(id).catch(() => null)
  const others = await deps.sql<{ id: string; cwd: string }[]>`
    SELECT id, cwd FROM runs WHERE status = ${RunStatus.Running} AND id != ${run.id}`
    .catch(() => null)
  const active: ActiveRun[] = others
    ? await Promise.all(others.map(async ({ id, cwd }) => ({ id, cwd, events: await read(id) })))
    : [{ id: `unknown`, cwd: ``, events: null }]
  const events = await read(run.id)
  const rescued = { cwd: run.cwd, startedAt: run.startedAt, events: events ?? `` }
  const lines = await rescueUnpushed(deps, issue, rescued, active)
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
  return lines
}
