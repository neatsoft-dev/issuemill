/**
 * `deno task engine:lesson`, the old `agent-run lesson` (docs/engine-lessons.md):
 *
 * - `--kind <k> [--minutes n] [--tokens n] <detail...>` adds a lesson;
 * - `--close <id> <reason...>` closes one;
 * - `close --kind <k> --reason <text>` closes every open lesson of a kind.
 *
 * Every check and refusal text is the old command's. Prints nothing itself; the entry script prints
 * the outcome as one JSON line.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { addLesson, closeKind, closeLesson } from "./lessons.ts"

/** What the command needs. */
export interface LessonCliDeps {
  sql: postgres.Sql
  env: EnvReader
  now(): Date
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface LessonCliOutcome {
  code: number
  body: { success: true; output: string } | { success: false; error: string }
}

/** What the arguments ask for, or why they are refused. */
export type LessonAction =
  | {
    add: { kind: string; minutes: number | null; tokens: number | null; detail: string }
  }
  | { close: { id: string; reason: string } }
  | { closeKind: { kind: string; reason: string } }
  | { refused: string }

/** Flags that take a value; each keeps its last value. */
const FLAGS = new Set([`kind`, `minutes`, `tokens`, `close`, `reason`])

/** A run id `ENGINE_RUN_ID` may hold, or a lesson id `--close` names. */
const Uuid = type(`string.uuid`)

/** A decimal number, such as `12.5` or `.5`: no exponent, plus sign, spaces or `05`. */
const amount = type(`string.numeric.parse`)

/**
 * `--minutes` and `--tokens`, each optional; other flags are ignored here. Minutes are finite.
 * Tokens are rounded to a whole number, and must not pass the largest safe integer, which the
 * database's integer column would not hold.
 */
const Amounts = type({
  "minutes?": amount.to(type(`number >= 0`).atMost(Number.MAX_VALUE)),
  "tokens?": amount.to(`0 <= number <= ${Number.MAX_SAFE_INTEGER}`).pipe((n) => Math.round(n)),
})

const refused = (reason: string): LessonAction => ({ refused: `refused: ${reason}` })

/**
 * Splits and checks the arguments, as the old `lesson` and `closeKind` did, in their order. A flag
 * takes the next argument unless that starts with `--`. The words left over are the detail or the
 * reason. Only a first argument `close` closes a kind, so a detail may start with the word "close";
 * `close --reason Filed #9` leaves `#9` behind `close`, and it belongs to the reason.
 */
export function lessonAction(args: readonly string[]): LessonAction {
  const flags = new Map<string, string>()
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith(`--`)) {
      words.push(arg)
      continue
    }
    const name = arg.slice(2)
    if (!FLAGS.has(name)) return refused(`unknown flag ${arg.slice(0, 40)}`)
    const value = args[i + 1]
    if (value === undefined || value.startsWith(`--`)) return refused(`${arg} needs a value`)
    flags.set(name, value)
    i++
  }
  if (args[0] === `close`) {
    if (!flags.has(`reason`)) return refused(`lesson close needs --kind <kind> --reason <text>`)
    const kind = flags.get(`kind`) ?? ``
    const reason = [flags.get(`reason`), ...words.slice(1)].join(` `).trim()
    if (!kind || !reason) return refused(`lesson close needs --kind and --reason`)
    return { closeKind: { kind, reason } }
  }
  const text = words.join(` `).trim()
  if (!text) return refused(`a lesson needs a detail or a reason`)
  const close = flags.get(`close`)
  if (close !== undefined) return { close: { id: close, reason: text } }
  const kind = flags.get(`kind`) ?? ``
  if (!/^[a-z0-9][a-z0-9-]*$/.test(kind)) return refused(`--kind must be a short slug`)
  const amounts = Amounts(Object.fromEntries(flags))
  if (amounts instanceof type.errors) {
    return refused(`--minutes and --tokens must be numbers of 0 or more`)
  }
  const { minutes = null, tokens = null } = amounts
  return { add: { kind, minutes, tokens, detail: text } }
}

/**
 * Runs the action the arguments ask for. Inside a run (`ENGINE_RUN_ID` holds a run id) a new
 * lesson names the run. A refusal answers exit code 2 and writes nothing, as the old command's.
 */
export async function main(
  args: readonly string[],
  deps: LessonCliDeps,
): Promise<LessonCliOutcome> {
  const ok = (output: string): LessonCliOutcome => ({ code: 0, body: { success: true, output } })
  const refuse = (error: string): LessonCliOutcome => ({ code: 2, body: { success: false, error } })
  const action = lessonAction(args)
  if (`refused` in action) return refuse(action.refused)
  if (`closeKind` in action) {
    const { kind, reason } = action.closeKind
    const closed = await closeKind(deps.sql, kind, reason)
    if (closed === 0) return refuse(`refused: no open lesson of kind ${kind}`)
    return ok(`closed ${closed} ${kind} lessons`)
  }
  if (`close` in action) {
    const { id, reason } = action.close
    const valid = !(Uuid(id) instanceof type.errors)
    if (!valid || !await closeLesson(deps.sql, id, reason)) {
      return refuse(`refused: no open lesson ${id.slice(0, 40)}`)
    }
    return ok(`closed ${id}`)
  }
  const runId = Uuid(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  const id = await addLesson(deps.sql, deps.now(), {
    ...action.add,
    runId: runId instanceof type.errors ? null : runId,
  })
  return ok(id)
}
