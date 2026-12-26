/**
 * `deno task engine:ask --kind <k> [--issue <owner/repo#n>] [--option <label>]... [--context <t>]
 * <question...>`: one ask from any session (docs/engine-asks.md). Checks its arguments with arktype
 * before anything is written. Prints nothing itself; the entry script prints the outcome as one
 * JSON line.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { codeProject } from "@server/engine-settings/install.ts"
import type { Pusher } from "@server/engine-pushes/+lib.ts"
import { answerLink, type AskInput, AskInputType, pushAsk, recordAsk } from "./ask.ts"

/** What the command needs. */
export interface AskCliDeps {
  sql: postgres.Sql
  push: Pusher
  env: EnvReader
  now(): Date
  /** The folder the command runs in; it names the project when `--issue` does not. */
  cwd: string
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface AskCliOutcome {
  code: number
  body: { success: true; output: unknown } | { success: false; error: string }
}

/** How the command is called. */
export const USAGE = [
  `engine:ask --kind <decision|action|injection|outside|info> [--issue <owner/repo#n>]`,
  `           [--option <label>]... [--context <text>] <question...>`,
  `           (a decision needs an --option, the first recommended; no other kind takes one)`,
].join(`\n`)

/** A run id `ENGINE_RUN_ID` may hold; any other value is ignored. */
const RunId = type(`string.uuid`)

/**
 * Flags that take a value, never one that starts with `--`; `--option` may repeat, every other
 * flag keeps its last value.
 */
const FLAGS = new Set([`kind`, `issue`, `option`, `context`])

/**
 * Splits the arguments and checks the ask they make; throws on a bad one. Its project comes from
 * `--issue`, else `cwd`. With `runId` it is sourced `ask:<run id>`, otherwise `ask:session`, which
 * {@link recordAsk} stores with the new ask's id appended.
 */
export function askArgs(args: readonly string[], runId: string | null, cwd: string): AskInput {
  const flags = new Map<string, string[]>()
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith(`--`)) {
      words.push(arg)
      continue
    }
    const name = arg.slice(2)
    if (!FLAGS.has(name)) throw new Error(`unknown flag ${arg.slice(0, 40)}`)
    const value = args[++i]
    if (value === undefined || value.startsWith(`--`)) throw new Error(`${arg} needs a value`)
    flags.set(name, [...(flags.get(name) ?? []), value])
  }
  const issue = flags.get(`issue`)?.at(-1) ?? null
  const ask = AskInputType({
    project: codeProject(issue, cwd),
    source: `ask:${runId ?? `session`}`,
    kind: flags.get(`kind`)?.at(-1) ?? ``,
    question: words.join(` `).trim(),
    issue,
    runId,
    options: (flags.get(`option`) ?? []).map((label) => ({ label, detail: `` })),
    context: flags.get(`context`)?.at(-1) ?? ``,
  })
  if (ask instanceof type.errors) throw new Error(ask.summary.slice(0, 300))
  return ask
}

/**
 * Records one ask (see {@link askArgs}); inside a run (`ENGINE_RUN_ID` holds a run id) it names
 * the run. A repeat ({@link recordAsk}) adds nothing; a new decision sends one push, and one that
 * does not go out stays owed to the dispatcher. A bad argument answers exit code 2 and records
 * nothing.
 */
export async function main(args: readonly string[], deps: AskCliDeps): Promise<AskCliOutcome> {
  const checkedId = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  const runId = checkedId instanceof type.errors ? null : checkedId.toLowerCase()
  let ask
  try {
    ask = askArgs(args, runId, deps.cwd)
  } catch (error) {
    return { code: 2, body: { success: false, error: `${(error as Error).message}\n${USAGE}` } }
  }
  const id = await recordAsk(deps.sql, deps.now(), ask)
  if (!id) return { code: 0, body: { success: true, output: `already asked` } }
  if (ask.kind !== `decision`) return { code: 0, body: { success: true, output: { id } } }
  const link = answerLink(deps.env)
  const push = await pushAsk(deps.sql, deps.push, { id, ...ask }, link, runId)
  return { code: 0, body: { success: true, output: { id, push } } }
}
