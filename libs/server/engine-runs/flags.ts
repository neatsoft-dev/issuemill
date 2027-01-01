/**
 * The CLI's words and flags, checked with arktype before anything runs (docs/engine-runs.md,
 * "Commands"). A bad flag answers an error and starts nothing.
 *
 * @module
 */
import { type } from "arktype"
import { parseDuration } from "./duration.ts"
import type { StartInput } from "./lifecycle.ts"
import { AccountName, RunMode } from "@domain/engine"

/** Flags that never take a value. */
const BARE = new Set([`now`, `no-tools`])

/** Flags that may repeat; every other flag keeps its last value. */
const REPEATED = new Set([`allow`])

/** The longest brief: 1 MiB. */
export const BRIEF_MAX_BYTES = 1024 * 1024

/** The longest stored prompt: a brief of {@link BRIEF_MAX_BYTES} and the sections `start` adds. */
export const PROMPT_MAX_BYTES = BRIEF_MAX_BYTES + 64 * 1024

/** The words after the command, and its `--flag value` pairs. */
export interface Parsed {
  rest: string[]
  flags: Map<string, string[]>
}

/** Splits arguments into words and flags: `--name value`, a bare `--now`, `--allow` repeated. */
export function parseFlags(args: readonly string[]): Parsed {
  const flags = new Map<string, string[]>()
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith(`--`)) {
      rest.push(arg)
      continue
    }
    const name = arg.slice(2)
    const value = BARE.has(name) ? `true` : args[++i]
    if (value === undefined) throw new Error(`--${name} needs a value`)
    flags.set(name, [...(flags.get(name) ?? []), value])
  }
  return { rest, flags }
}

/** The flags as one object: the last value of each, every value of a repeated one. */
function flagObject(flags: Map<string, string[]>): Record<string, string | string[]> {
  return Object.fromEntries(
    [...flags].map(([name, values]) => [name, REPEATED.has(name) ? values : values.at(-1)!]),
  )
}

/** `start`'s flags, as typed. Text that reaches systemd or a path holds no control character. */
export const StartFlags = type({
  "account?": AccountName,
  "name?": /^[\w][\w .:#/-]{0,99}$/,
  model: /^[a-z0-9][a-z0-9.\[\]-]{0,63}$/,
  "effort?": `'low' | 'medium' | 'high' | 'xhigh' | 'max'`,
  mode: `'read' | 'write'`,
  // An absolute folder, with none of the characters systemd would rewrite (systemd-runner.ts).
  cwd: /^\/[^\p{Cc}"\\%$]{0,1000}$/u,
  "deadline?": /^\d{1,7}[smhd]?$/,
  // Dollars to the micro-dollar, over 0 and at most 1000.
  "budget-usd?": type(/^\d{1,4}(\.\d{1,6})?$/).pipe(Number)
    .to(type(`0 < number <= 1000`).describe(`over 0 and at most 1000`)),
  "max-turns?": type(/^[1-9]\d{0,4}$/).pipe(Number),
  "allow?": type(/^[^\p{Cc}]{1,200}$/u).array().atMostLength(100),
  "no-tools?": `'true'`,
  brief: `0 < string <= 1000`,
}).onUndeclaredKey(`reject`)

/** `start`'s checked flags; `brief` is where the brief comes from: a file, or `-` for stdin. */
export type StartFlags = typeof StartFlags.infer

/** The arguments of `start`, checked, or an error. */
export function startFlags(parsed: Parsed): StartFlags {
  if (parsed.rest.length > 0) throw new Error(`start takes no words: ${parsed.rest[0]}`)
  if ((parsed.flags.get(`account`)?.length ?? 0) > 1) throw new Error(`give --account once`)
  const flags = StartFlags(flagObject(parsed.flags))
  if (flags instanceof type.errors) throw new Error(flags.summary)
  if (flags[`no-tools`] && flags.mode !== `read`) {
    throw new Error(`--no-tools needs --mode read`)
  }
  if (flags[`no-tools`] && (flags.allow?.length ?? 0) > 0) {
    throw new Error(`--no-tools takes no --allow`)
  }
  return flags
}

/** `start`'s input from its flags and the brief's text. */
export function startInput(flags: StartFlags, brief: string): StartInput {
  if (!brief.trim()) throw new Error(`the brief is empty`)
  const budget = flags[`budget-usd`] ?? 20
  return {
    ...(flags.account ? { account: flags.account } : {}),
    ...(flags[`no-tools`] ? { noTools: true } : {}),
    name: flags.name ?? `run`,
    mode: flags.mode === `read` ? RunMode.Read : RunMode.Write,
    model: flags.model,
    effort: flags.effort ?? `medium`,
    cwd: flags.cwd,
    deadlineSec: parseDuration(flags.deadline ?? `2h`),
    budgetMicros: Math.round(budget * 1_000_000),
    maxTurns: flags[`max-turns`] ?? 300,
    allow: flags.allow ?? [],
    brief,
  }
}

const RunId = type(`string.uuid`)

/** The one run id a command takes, with no other words and only the flags it allows. */
export function runId(parsed: Parsed, allowed: readonly string[] = []): string {
  const extra = [...parsed.flags.keys()].find((name) => !allowed.includes(name))
  if (extra) throw new Error(`unknown flag --${extra}`)
  if (parsed.rest.length !== 1) throw new Error(`give one run id`)
  const id = RunId(parsed.rest[0])
  if (id instanceof type.errors) throw new Error(`not a run id: ${parsed.rest[0].slice(0, 40)}`)
  return id.toLowerCase()
}
