/**
 * `deno task engine:push --title <t> <--urgent|--notice|--good> <body>|-`: one push from any session
 * (docs/engine-pushes.md). Checks its arguments with arktype before anything is sent. Prints
 * nothing itself; the entry script prints the outcome as one JSON line.
 *
 * @module
 */
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { NTFY_MAX_BYTES, PushKind } from "./push.ts"
import type { Pusher } from "./send.ts"

/** What the command needs. */
export interface PushCliDeps {
  push: Pusher
  env: EnvReader
  /** Standard input, at most `max` bytes; throws when there are more. */
  readStdin(max: number): Promise<Uint8Array>
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface PushCliOutcome {
  code: number
  body: { success: true; output: unknown } | { success: false; error: string }
}

/** How the command is called. */
export const USAGE =
  `engine:push --title <title> <--urgent|--notice|--good> [--] <body>|-   (- reads the body from stdin)`

/** The kinds accepted by both push commands. */
export const PUSH_KINDS: Record<string, PushKind> = {
  [`--urgent`]: PushKind.Urgent,
  [`--notice`]: PushKind.Notice,
  [`--good`]: PushKind.Good,
}

/** The arguments, as typed. A title is one line of visible text. */
const PushArgs = type({
  title: /^(?=.*\S)[^\p{Cc}]{1,200}$/u,
  kind: `${PushKind.Urgent} | ${PushKind.Good} | ${PushKind.Notice}`,
  body: `string`,
})

/** The checked arguments; `body` is the text, or `-` for standard input. */
type PushArgs = typeof PushArgs.infer

/** A run id `ENGINE_RUN_ID` may hold; any other value is ignored. */
const RunId = type(`string.uuid`)

/** Splits and checks the arguments; throws on a bad one. Every argument after `--` is a word. */
export function pushArgs(args: readonly string[]): PushArgs {
  let title: string | undefined
  let kind: PushKind | undefined
  const words: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--`) {
      words.push(...args.slice(i + 1))
      break
    }
    if (Object.hasOwn(PUSH_KINDS, arg)) {
      if (kind !== undefined) throw new Error(`give only one push kind`)
      kind = PUSH_KINDS[arg]
    } else if (arg === `--title`) {
      title = args[++i]
      if (title === undefined) throw new Error(`--title needs a value`)
    } else if (arg.startsWith(`--`)) throw new Error(`unknown flag ${arg.slice(0, 40)}`)
    else words.push(arg)
  }
  if (kind === undefined) throw new Error(`push needs --urgent, --notice or --good`)
  if (words.length !== 1) throw new Error(`give one body, or - to read it from stdin`)
  const checked = PushArgs({ title, kind, body: words[0] })
  if (checked instanceof type.errors) throw new Error(checked.summary.slice(0, 300))
  return checked
}

/** The body's text: checked to be non-blank and at most {@link NTFY_MAX_BYTES}. */
async function bodyText(source: string, deps: PushCliDeps): Promise<string> {
  const bytes = source === `-`
    ? await deps.readStdin(NTFY_MAX_BYTES)
    : new TextEncoder().encode(source)
  if (bytes.length > NTFY_MAX_BYTES) throw new Error(`the body is over ${NTFY_MAX_BYTES} bytes`)
  const text = new TextDecoder().decode(bytes)
  if (!text.trim()) throw new Error(`the body is empty`)
  return text
}

/**
 * Sends one push of the requested kind about the run in `ENGINE_RUN_ID`
 * when that holds a run id. A bad argument answers exit code 2 and sends nothing; a push that was
 * not sent answers exit code 1 with the reason.
 */
export async function main(args: readonly string[], deps: PushCliDeps): Promise<PushCliOutcome> {
  let push
  try {
    const parsed = pushArgs(args)
    const body = await bodyText(parsed.body, deps)
    push = { ...parsed, body }
  } catch (error) {
    return { code: 2, body: { success: false, error: `${(error as Error).message}\n${USAGE}` } }
  }
  const id = RunId(deps.env.get(`ENGINE_RUN_ID`) ?? ``)
  const outcome = await deps.push(push, id instanceof type.errors ? null : id.toLowerCase())
  return outcome.sent
    ? { code: 0, body: { success: true, output: outcome.detail } }
    : { code: 1, body: { success: false, error: outcome.detail } }
}
