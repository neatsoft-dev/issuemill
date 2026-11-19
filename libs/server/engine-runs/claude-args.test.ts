/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import {
  claudeArgs,
  deadlineWrapText,
  handoffText,
  stopHookSettings,
  WRITE_TOOLS,
} from "./claude-args.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { RunMode } from "@domain/engine"
import { RUN } from "./testing/sample.ts"

const FLAG = `/state/runs/id/stop`
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

Deno.test(`a read run cannot write: dontAsk, no prompts, the write tools refused`, () => {
  const args = claudeArgs(RUN, FLAG)
  expect(after(args, `--permission-mode`)).toBe(`dontAsk`)
  expect(after(args, `--permission-prompts`)).toBe(`none`)
  expect(args.slice(args.indexOf(`--disallowedTools`) + 1)).toEqual([...WRITE_TOOLS])
  expect(args.slice(args.indexOf(`--allowedTools`) + 1, args.indexOf(`--disallowedTools`)))
    .toEqual(RUN.allow)
  expect(args).not.toContain(`bypassPermissions`)
})

Deno.test(`a read run with nothing allowed passes no allowed tools`, () => {
  expect(claudeArgs({ ...RUN, allow: [] }, FLAG)).not.toContain(`--allowedTools`)
})

Deno.test(`a write run bypasses permissions and refuses no tool`, () => {
  const args = claudeArgs({ ...RUN, mode: RunMode.Write }, FLAG)
  expect(after(args, `--permission-mode`)).toBe(`bypassPermissions`)
  expect(args).not.toContain(`--disallowedTools`)
  expect(args).not.toContain(`dontAsk`)
})

Deno.test(`the run's limits, model and id reach claude`, () => {
  const args = claudeArgs(RUN, FLAG)
  expect(args.slice(0, 5)).toEqual([`claude`, `-p`, `--output-format`, `stream-json`, `--verbose`])
  expect(after(args, `--model`)).toBe(`haiku`)
  expect(after(args, `--effort`)).toBe(`low`)
  expect(after(args, `--max-turns`)).toBe(`3`)
  expect(after(args, `--max-budget-usd`)).toBe(`0.5`)
  expect(after(args, `--session-id`)).toBe(RUN.id)
  expect(JSON.parse(after(args, `--json-schema`))).toEqual(RESULT_JSON_SCHEMA)
})

Deno.test(`every run gets a PostToolUse hook that reads its own stop flag`, () => {
  const args = claudeArgs(RUN, `/state/it's/stop`)
  const settings = JSON.parse(after(args, `--settings`))
  expect(settings).toEqual(stopHookSettings(`/state/it's/stop`))
  const [entry] = settings.hooks.PostToolUse
  expect(entry.matcher).toBe(`*`)
  expect(entry.hooks).toEqual([{
    type: `command`,
    command: `f='/state/it'\\''s/stop'; [ -e "$f" ] || exit 0; cat "$f" >&2; exit 2`,
  }])
})

Deno.test(`the wrap-up text names when it was asked and when the run is cut, and asks to park`, () => {
  const text = deadlineWrapText(
    new Date(`2026-11-12T11:45:00.000Z`),
    new Date(`2026-11-12T12:00:00.000Z`),
  )
  expect(text).toContain(`asked to wrap up at 2026-11-12T11:45:00.000Z.`)
  expect(text).toContain(`Start no new work.`)
  expect(text).toContain(`Commit and push the work in progress`)
  expect(text).toContain(`comment on the issue`)
  expect(text).toContain(`end with status parked and a full handoff`)
  expect(text).toContain(`The run is cut at 2026-11-12T12:00:00.000Z.`)
})

Deno.test(`the handoff text names the time and tells a lead to park and a subagent to go on`, () => {
  const text = handoffText(new Date(`2026-11-12T11:30:00.000Z`))
  expect(text).toContain(`This run passed 90 minutes at 2026-11-12T11:30:00.000Z.`)
  expect(text).toContain(`A subagent: ignore this and finish your task.`)
  expect(text).toContain(`start no new subagent or review round`)
  expect(text).toContain(`end\nwith status parked and a full handoff`)
})
