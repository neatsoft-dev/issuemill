/**
 * How the supervisor runs Claude Code for a run: the `claude -p` arguments, the hook that carries
 * a graceful stop to the model, and the text that hook shows.
 *
 * @module
 */
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { RunMode } from "@domain/engine"
import { GRACEFUL_STOP_SEC, HANDOFF_AT_SEC, type Run } from "./run.ts"

/** Tools a read-only run is refused, whatever `--allow` says. */
export const WRITE_TOOLS = [`Edit`, `Write`, `NotebookEdit`] as const

/**
 * Claude Code settings with one `PostToolUse` hook: a plain `sh` test of the flag file, so a tool
 * call costs no extra process start. Exit code 2 hands the flag's text, on stderr, to the model.
 */
export function stopHookSettings(stopFlag: string) {
  const path = `'${stopFlag.replaceAll(`'`, `'\\''`)}'`
  const command = `f=${path}; [ -e "$f" ] || exit 0; cat "$f" >&2; exit 2`
  return { hooks: { PostToolUse: [{ matcher: `*`, hooks: [{ type: `command`, command }] }] } }
}

/**
 * The `claude` command line of a run; the brief comes on standard input. The run id is the
 * session id, so the transcript is found by the run's id.
 */
export function claudeArgs(run: Run, stopFlag: string): string[] {
  const args = [
    `claude`,
    `-p`,
    `--output-format`,
    `stream-json`,
    `--verbose`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    run.model,
    `--effort`,
    run.effort,
    `--max-turns`,
    String(run.maxTurns),
    `--max-budget-usd`,
    String(run.budgetMicros / 1_000_000),
    `--name`,
    run.name,
    `--session-id`,
    run.id,
    `--settings`,
    JSON.stringify(stopHookSettings(stopFlag)),
  ]
  if (run.mode === RunMode.Read) {
    args.push(`--permission-mode`, `dontAsk`, `--permission-prompts`, `none`)
    if (run.allow.length > 0) args.push(`--allowedTools`, ...run.allow)
    args.push(`--disallowedTools`, ...WRITE_TOOLS)
  } else {
    args.push(`--permission-mode`, `bypassPermissions`)
  }
  return args
}

/** What a graceful stop's flag file tells the run, shown after each of its tool calls. */
export function wrapUpText(at: Date): string {
  return [
    `A graceful stop of this run was asked at ${at.toISOString()}. Start no new work.`,
    `Commit and push the work in progress, if any, then end with status parked and a full handoff.`,
    `After ${GRACEFUL_STOP_SEC / 60} minutes the run is stopped at once.`,
  ].join(`\n`)
}

/**
 * What the wrap-up request's flag file tells the run, shown after each of its tool calls: it was
 * sent at `at`, and systemd cuts the run at `deadline`.
 */
export function deadlineWrapText(at: Date, deadline: Date): string {
  return [
    `This run's deadline is near: it was asked to wrap up at ${at.toISOString()}.`,
    `Start no new work.`,
    `Commit and push the work in progress, if any, comment on the issue (starting <!-- agent -->)`,
    `with what is done and left, and end with status parked and a full handoff.`,
    `The run is cut at ${deadline.toISOString()}.`,
  ].join(`\n`)
}

/** What the handoff nudge's flag file tells the run, shown after each of its tool calls. */
export function handoffText(at: Date): string {
  return [
    `This run passed ${HANDOFF_AT_SEC / 60} minutes at ${at.toISOString()}.`,
    `A subagent: ignore this and finish your task.`,
    `A lead: let the step in hand finish (a running subagent, a merge whose gate passed with green`,
    `checks), but start no new subagent or review round. Then commit and push the work in`,
    `progress, comment on the issue (starting <!-- agent -->) with what is done and left, and end`,
    `with status parked and a full handoff. If the issue needs more than one run, the handoff`,
    `names its split into steps.`,
  ].join(`\n`)
}
