/**
 * `deno task engine:agent-run`, what a lead of the new engine calls `agent-run` (docs/engine-runs.md):
 *
 * - `note <text...>` records the run's progress;
 * - `link <owner/repo#n> --blocked-by <owner/repo#n>` makes one issue wait for another on GitHub;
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
import { saveNote } from "./store.ts"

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
  await deps.sql`
    INSERT INTO issue_links (from_issue, to_issue, kind, open, title, at)
    VALUES (${from}, ${to}, ${`blocked_by`}, ${blocker.open}, ${blocker.title}, ${deps.now()})
    ON CONFLICT (lower(from_issue), lower(to_issue), kind) DO UPDATE
    SET open = EXCLUDED.open, title = EXCLUDED.title, at = EXCLUDED.at`
  return { code: 0, body: { success: true, output: `${from} is blocked by ${to}` } }
}

/** Runs the command `args` names and answers its outcome. */
export async function main(
  args: readonly string[],
  deps: AgentRunDeps,
): Promise<LessonCliOutcome> {
  const [command, ...rest] = args
  if (command === `note`) return await note(rest, deps)
  if (command === `link`) return await link(rest, deps)
  if (command === `lesson`) return await lessonCli(rest, deps)
  return usage(`unknown command`)
}
