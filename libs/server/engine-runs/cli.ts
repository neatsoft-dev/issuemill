/**
 * `deno task engine:run <command>`: picks the command, checks its arguments and runs it. Prints
 * nothing itself; the entry script prints the {@link Outcome} as one JSON line.
 *
 * @module
 */
import { OTHER, WORKSPACE } from "@domain/engine"
import { runProject } from "./harness.ts"
import { parseDuration } from "./duration.ts"
import { BRIEF_MAX_BYTES, type Parsed, parseFlags, runId, startFlags, startInput } from "./flags.ts"
import {
  type EngineDeps,
  finish,
  type Outcome,
  start,
  status,
  stop,
  supervise,
  wait,
} from "./lifecycle.ts"

/** The CLI's dependencies: the engine's, plus where a brief is read from. */
export interface CliDeps extends EngineDeps {
  /** The brief's bytes from a file, or from standard input for `-`; at most `max` bytes. */
  readBrief(source: string, max: number): Promise<Uint8Array>
}

/** The commands, as `help` lists them. */
export const USAGE = [
  `start --mode read|write --model <m> --cwd <dir> --brief <file>|- [--name <n>] [--effort <e>]`,
  `      [--account <name>] [--deadline 2h] [--budget-usd 20] [--max-turns 300] [--allow <tool>]...`,
  `      [--no-tools]`,
  `supervise <id> [--no-tools] | finish <id>   (the unit runs these)`,
  `wait <id> [--timeout 1h] | stop <id> [--now] | status [<id>]`,
].join(`\n`)

const usage = (error: string): Outcome => ({
  code: 2,
  body: { success: false, error: `${error}\n${USAGE}` },
})

/** The command to run once its arguments are checked; throws on a bad argument. */
async function plan(
  command: string | undefined,
  parsed: Parsed,
  deps: CliDeps,
): Promise<() => Promise<Outcome>> {
  switch (command) {
    case `start`: {
      const flags = startFlags(parsed)
      if (!flags.account && [OTHER, WORKSPACE].includes(runProject(null, flags.cwd))) {
        throw new Error(`a start outside a project needs --account <name>`)
      }
      const bytes = await deps.readBrief(flags.brief, BRIEF_MAX_BYTES)
      const input = startInput(flags, new TextDecoder().decode(bytes))
      return () => start(deps, input)
    }
    case `supervise`: {
      const id = runId(parsed, [`no-tools`])
      return () => supervise(deps, id, { noTools: parsed.flags.has(`no-tools`) })
    }
    case `finish`: {
      const id = runId(parsed)
      return () => finish(deps, id)
    }
    case `wait`: {
      const id = runId(parsed, [`timeout`])
      const timeout = parseDuration(parsed.flags.get(`timeout`)?.at(-1) ?? `1h`)
      return () => wait(deps, id, timeout)
    }
    case `stop`: {
      const id = runId(parsed, [`now`])
      return () => stop(deps, id, parsed.flags.has(`now`))
    }
    case `status`: {
      const id = parsed.rest.length === 0 && parsed.flags.size === 0 ? undefined : runId(parsed)
      return () => status(deps, id)
    }
    default:
      throw new Error(`unknown command: ${String(command).slice(0, 40)}`)
  }
}

/**
 * Runs one command. A bad argument answers exit code 2 and runs nothing; a failure while it runs
 * (Postgres away, say) answers exit code 1 with the reason.
 */
export async function main(args: readonly string[], deps: CliDeps): Promise<Outcome> {
  const [command, ...more] = args
  let run: () => Promise<Outcome>
  try {
    run = await plan(command, parseFlags(more), deps)
  } catch (error) {
    return usage((error as Error).message)
  }
  try {
    return await run()
  } catch (error) {
    return { code: 1, body: { success: false, error: (error as Error).message } }
  }
}
