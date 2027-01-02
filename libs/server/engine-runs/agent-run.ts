/**
 * `deno task engine:agent-run`, what a lead of the new engine calls `agent-run` (docs/engine-runs.md):
 *
 * - `note <text...>` records the run's progress;
 * - `link <owner/repo#n> --blocked-by <owner/repo#n>` makes one issue wait for another on GitHub;
 * - `done <owner/repo#n> <evidence...>` records that a blocked item's prerequisite or action is
 *   done, so the tick queues the item again; refused while the item waits on the owner's answer;
 * - `push <--urgent|--notice|--good> <title> <body>` asks for one push about the run, which its
 *   supervisor or `finish` sends;
 * - `lesson ...` is `engine:lesson` (docs/engine-lessons.md).
 *
 * Prints nothing itself; the entry script prints the outcome as one JSON line.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { isRepo, OLD_REPO } from "@domain/engine"
import { lessonCli, type LessonCliOutcome } from "@server/engine-lessons/+lib.ts"
import type { GitHub } from "@server/engine-queue/+lib.ts"
import {
  HELD_BACK,
  NTFY_MAX_BYTES,
  PUSH_KINDS,
  pushArgs,
  type SecretScan,
} from "@server/engine-pushes/+lib.ts"
import { askPush } from "./push-request.ts"
import { runProject } from "./harness.ts"
import { RunStatus } from "./run.ts"
import { getRun, reserveFiles, saveEvidence, saveIssueLink, saveNote } from "./store.ts"

/** What the commands need. */
export interface AgentRunDeps {
  sql: postgres.Sql
  env: EnvReader
  github: Pick<GitHub, `linkBlockedBy`>
  now(): Date
  /** Whether a push's title and body are safe to save; a scan that cannot run answers false. */
  scan: SecretScan
}

/** The commands, as a refusal lists them. */
export const USAGE = [
  `note <text...>`,
  `link <owner/repo#n> --blocked-by <owner/repo#n>`,
  `done <owner/repo#n> <evidence...>`,
  `reserve --branch <branch> <paths...>`,
  `push <--urgent|--notice|--good> <title> <body>`,
  `lesson --kind <kind> [--minutes <n>] [--tokens <n>] <detail...>`,
].join(`\n`)

/** A run id `ENGINE_RUN_ID` may hold. */
const RunId = type(`string.uuid`)

/**
 * An issue on GitHub as `link` takes it: an owner and a repository within GitHub's limits, never a
 * name of dots, which would walk another API path, and a number that can exist.
 */
const LINK_REF = /^[a-z\d][a-z\d-]{0,38}\/(?!\.+#)[\w.-]{1,100}#[1-9]\d{0,9}$/i

const refuse = (error: string): LessonCliOutcome => ({ code: 1, body: { success: false, error } })
const usage = (error: string) => refuse(`${error}\n${USAGE}`)

/** The worker gh shim passes only an optional explicit target. Never trust the worker's cwd. */
async function checkMerge(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  const denied = refuse(`merge permission not confirmed`)
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? deps.env.get(`AGENT_RUN_ID`) ?? ``)
  if (id instanceof type.errors || args.length > 1) return denied
  try {
    const run = await getRun(deps.sql, id)
    if (run?.status !== RunStatus.Running) return denied
    const name = (slug: string) => (isRepo(slug) ? OLD_REPO : slug).split(`/`).at(-1)!.toLowerCase()
    const project = name(run.issue?.split(`#`)[0] ?? runProject(null, run.cwd))
    const target = args.length ? name(args[0]) : project
    const rows = await deps.sql`
      SELECT bool_or(manual_only) AS manual_only FROM queue_projects
      WHERE lower(project) IN (${project}, ${target}) GROUP BY lower(project)`
    if (rows.length !== (project === target ? 1 : 2)) return refuse(`no such project`)
    if (rows.some((row) => row.manual_only !== false)) return refuse(`manual merge required`)
    return { code: 0, body: { success: true, output: `merge permitted` } }
  } catch {
    return denied
  }
}

/** Records a note on the run in `ENGINE_RUN_ID`; a process outside a run has none to add it to. */
async function note(words: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  if (id instanceof type.errors) return refuse(`note works only inside a run (no ENGINE_RUN_ID)`)
  const text = words.join(` `)
  if (!text.trim()) return refuse(`empty note`)
  if (!await saveNote(deps.sql, id, text, deps.now())) return refuse(`no run ${id}`)
  return { code: 0, body: { success: true, output: `noted` } }
}

/** Links two issues on GitHub, then records the link; every argument is checked before `gh`. */
async function link(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  const [from, flag, to] = args
  const valid = args.length === 3 && flag === `--blocked-by` && LINK_REF.test(from) &&
    LINK_REF.test(to) && from.toLowerCase() !== to.toLowerCase()
  if (!valid) return usage(`link needs two different issues`)
  let blocker
  try {
    blocker = await deps.github.linkBlockedBy(from, to)
  } catch (error) {
    return refuse(`link failed: ${(error as Error).message}`)
  }
  await saveIssueLink(deps.sql, from, to, blocker, deps.now())
  return { code: 0, body: { success: true, output: `${from} is blocked by ${to}` } }
}

/** The most characters of evidence `done` keeps. */
const EVIDENCE_MAX = 2000

/**
 * Records that the run in `ENGINE_RUN_ID` found a blocked item's prerequisite or action done; the
 * tick queues the item again with the evidence in its handoff (docs/queue-review.md, "Recorded
 * evidence"). Every argument is checked before anything is written.
 */
async function done(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  if (id instanceof type.errors) return refuse(`done works only inside a run (no ENGINE_RUN_ID)`)
  const [issue, ...words] = args
  const evidence = words.join(` `)
  if (!LINK_REF.test(issue ?? ``)) return usage(`done needs an issue`)
  if (!evidence.trim() || evidence.length > EVIDENCE_MAX) {
    return usage(`done needs evidence of 1 to ${EVIDENCE_MAX} characters`)
  }
  const saved = await saveEvidence(deps.sql, id.toLowerCase(), issue, evidence, deps.now())
  if (saved === `no run`) return refuse(`no run ${id}`)
  if (saved === `not blocked`) return refuse(`${issue} is not blocked`)
  if (saved === `waits on owner`) return refuse(`${issue} waits on the owner's answer`)
  return {
    code: 0,
    body: { success: true, output: `recorded: ${issue} is released at the next tick` },
  }
}

/**
 * Asks for one push about the run in `ENGINE_RUN_ID`: `--urgent`, `--notice` or `--good` is
 * required. The title and body are checked as `engine:push` checks them; the run's supervisor
 * sends it. The run's page shows a saved push, also one never sent, so the secret scan reads the
 * text first and {@link HELD_BACK} is saved for one it flags or cannot scan.
 */
async function push(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  let flag: string | undefined
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--`) {
      words.push(...args.slice(i + 1))
      break
    }
    if (Object.hasOwn(PUSH_KINDS, arg)) {
      if (flag !== undefined) return usage(`give only one push kind`)
      flag = arg
    } else if (arg.startsWith(`--`)) {
      return usage(`unknown flag ${arg.slice(0, 40)}`)
    } else {
      for (const word of args.slice(i)) {
        if (Object.hasOwn(PUSH_KINDS, word)) return usage(`give only one push kind`)
        words.push(word)
      }
      break
    }
  }
  if (flag === undefined) return usage(`push needs --urgent, --notice or --good`)
  if (words.length !== 2) return usage(`push needs a title and a body`)
  const [title, body] = words
  if (!body.trim() || body === `-`) return usage(`the body is empty`)
  if (new TextEncoder().encode(body).length > NTFY_MAX_BYTES) {
    return refuse(`the body is over ${NTFY_MAX_BYTES} bytes`)
  }
  let parsed
  try {
    parsed = pushArgs([flag, `--title`, title, `--`, body])
  } catch (error) {
    return usage((error as Error).message)
  }
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  if (id instanceof type.errors) return refuse(`push works only inside a run (no ENGINE_RUN_ID)`)
  const clean = await deps.scan(`${parsed.title}\n${parsed.body}`).catch(() => false)
  const saved = clean ? parsed : { kind: parsed.kind, ...HELD_BACK }
  if (!await askPush(deps.sql, id.toLowerCase(), saved, deps.now())) {
    return refuse(`no running run ${id}`)
  }
  const output = clean
    ? `asked: the run's supervisor sends it`
    : `asked, but the text was held back: gitleaks found a secret in the title or body, or could ` +
      `not run; redact it and ask again`
  return { code: 0, body: { success: true, output } }
}

const RESERVE_PATHS_MAX = 200
const RESERVE_PATH_MAX = 500
const RESERVE_BRANCH_MAX = 200
const CONTROL_CHAR = /\p{Cc}/u
const DRIVE_PREFIX = /^[A-Za-z]:/
const GLOB_CHAR = /[*?{}]/

function singleLine(text: string): string {
  return text.replace(/\p{Cc}+/gu, ` `)
}

function validBranch(branch: string): boolean {
  return branch.length >= 1 && branch.length <= RESERVE_BRANCH_MAX &&
    !branch.startsWith(`-`) && !/\s/.test(branch) &&
    !CONTROL_CHAR.test(branch) && !branch.includes(`..`)
}

function validPath(path: string): boolean {
  if (!path || path.length > RESERVE_PATH_MAX || CONTROL_CHAR.test(path)) return false
  if (path.startsWith(`/`) || path.startsWith(`\\`) || DRIVE_PREFIX.test(path)) return false
  if (path.includes(`\\`) || path.endsWith(`/`) || GLOB_CHAR.test(path)) return false
  for (const segment of path.split(`/`)) {
    if (!segment || segment === `.` || segment === `..`) return false
  }
  return true
}

/**
 * Reserves the repository-relative `paths` for the running run in `ENGINE_RUN_ID`. Every argument
 * is checked before Postgres is touched. Overlapping reservations warn rather than refuse.
 */
async function reserve(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  if (id instanceof type.errors) return refuse(`reserve works only inside a run (no ENGINE_RUN_ID)`)
  let branch: string | undefined
  const rawPaths: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--`) {
      rawPaths.push(...args.slice(i + 1))
      break
    }
    if (arg === `--branch`) {
      if (branch !== undefined) return usage(`give --branch only once`)
      if (i + 1 >= args.length) return usage(`--branch needs a value`)
      branch = args[++i]
    } else if (arg.startsWith(`--`)) {
      return usage(`unknown flag ${arg.slice(0, 40)}`)
    } else {
      rawPaths.push(arg)
    }
  }
  if (branch === undefined || !validBranch(branch)) return usage(`reserve needs a valid --branch`)
  if (rawPaths.length < 1 || rawPaths.length > RESERVE_PATHS_MAX) {
    return usage(`reserve needs 1 to ${RESERVE_PATHS_MAX} paths`)
  }
  const paths: string[] = []
  const seen = new Set<string>()
  for (const path of rawPaths) {
    if (!validPath(path)) return usage(`invalid path ${singleLine(path).slice(0, 80)}`)
    if (!seen.has(path)) {
      seen.add(path)
      paths.push(path)
    }
  }
  const result = await reserveFiles(deps.sql, id.toLowerCase(), branch, paths, deps.now())
  if (result.outcome === `no_running_run`) return refuse(`no running run ${id}`)
  if (result.outcome === `off`) {
    return {
      code: 0,
      body: { success: true, output: `file reservations are off for ${result.project}` },
    }
  }
  const noun = paths.length === 1 ? `file` : `files`
  const lines = [
    `reserved ${paths.length} ${noun} on ${branch} until ${result.expiresAt.toISOString()}`,
  ]
  for (const warning of result.warnings) {
    lines.push(
      `warning: ${singleLine(warning.path)} is also reserved by ` +
        `${singleLine(warning.issue ?? warning.runId)} (branch ${singleLine(warning.branch)})`,
    )
  }
  return { code: 0, body: { success: true, output: lines.join(`\n`) } }
}

/** Runs the command `args` names and answers its outcome. */
export async function main(
  args: readonly string[],
  deps: AgentRunDeps,
): Promise<LessonCliOutcome> {
  const [command, ...rest] = args
  if (command === `check-merge`) return await checkMerge(rest, deps)
  if (command === `note`) return await note(rest, deps)
  if (command === `link`) return await link(rest, deps)
  if (command === `done`) return await done(rest, deps)
  if (command === `reserve`) return await reserve(rest, deps)
  if (command === `push`) return await push(rest, deps)
  if (command === `lesson`) return await lessonCli(rest, deps)
  return usage(`unknown command`)
}
