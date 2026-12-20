/**
 * `deno task engine:agent-run`, what a lead of the new engine calls `agent-run` (docs/engine-runs.md):
 *
 * - `note <text...>` records the run's progress;
 * - `link <owner/repo#n> --blocked-by <owner/repo#n>` makes one issue wait for another on GitHub;
 * - `push <--urgent|--notice|--good> <title> <body>` asks for one push about the run, which its supervisor sends;
 * - `lesson ...` is `engine:lesson` (docs/engine-lessons.md).
 *
 * Prints nothing itself; the entry script prints the outcome as one JSON line.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { type LessonCliOutcome, main as lessonCli } from "@server/engine-lessons/cli.ts"
import type { GitHub } from "@server/engine-queue/github.ts"
import { pushArgs } from "@server/engine-pushes/cli.ts"
import { NTFY_MAX_BYTES, PushKind } from "@server/engine-pushes/push.ts"
import { askPush } from "./push-request.ts"
import { saveIssueLink, saveNote } from "./store.ts"

/** What the commands need. */
export interface AgentRunDeps {
  sql: postgres.Sql
  env: EnvReader
  github: Pick<GitHub, `linkBlockedBy`>
  now(): Date
}

/** The commands, as a refusal lists them. */
export const USAGE = [
  `note <text...>`,
  `link <owner/repo#n> --blocked-by <owner/repo#n>`,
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

const PUSH_KINDS: Record<string, PushKind> = {
  [`--urgent`]: PushKind.Urgent,
  [`--notice`]: PushKind.Notice,
  [`--good`]: PushKind.Good,
}

/**
 * Asks for one push about the run in `ENGINE_RUN_ID`: `--urgent`, `--notice` or `--good` is
 * required. The title and body are checked as `engine:push` checks them; the run's supervisor
 * sends it.
 */
async function push(args: readonly string[], deps: AgentRunDeps): Promise<LessonCliOutcome> {
  let kind: PushKind | undefined
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--`) {
      words.push(...args.slice(i + 1))
      break
    }
    if (Object.hasOwn(PUSH_KINDS, arg)) {
      if (kind !== undefined) return usage(`give only one push kind`)
      kind = PUSH_KINDS[arg]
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
  if (kind === undefined) return usage(`push needs --urgent, --notice or --good`)
  if (words.length !== 2) return usage(`push needs a title and a body`)
  const [title, body] = words
  if (!body.trim() || body === `-`) return usage(`the body is empty`)
  if (new TextEncoder().encode(body).length > NTFY_MAX_BYTES) {
    return refuse(`the body is over ${NTFY_MAX_BYTES} bytes`)
  }
  try {
    pushArgs([`--title`, title, ...(kind === PushKind.Urgent ? [`--urgent`] : []), `--`, body])
  } catch (error) {
    return usage((error as Error).message)
  }
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  if (id instanceof type.errors) return refuse(`push works only inside a run (no ENGINE_RUN_ID)`)
  if (!await askPush(deps.sql, id.toLowerCase(), { kind, title, body }, deps.now())) {
    return refuse(`no running run ${id}`)
  }
  return { code: 0, body: { success: true, output: `asked: the run's supervisor sends it` } }
}

/** Runs the command `args` names and answers its outcome. */
export async function main(
  args: readonly string[],
  deps: AgentRunDeps,
): Promise<LessonCliOutcome> {
  const [command, ...rest] = args
  if (command === `note`) return await note(rest, deps)
  if (command === `link`) return await link(rest, deps)
  if (command === `push`) return await push(rest, deps)
  if (command === `lesson`) return await lessonCli(rest, deps)
  return usage(`unknown command`)
}
