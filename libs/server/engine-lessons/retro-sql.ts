/**
 * `deno task engine:retro-sql "<query>"`, the retro run's only way into the database
 * (docs/engine-lessons.md, "engine:retro"): one query, run by psql as the read-only
 * {@link RETRO_ROLE} in the engine's database container. The command is fixed and takes the query
 * as its one argument, so the run cannot add psql options such as another `-U`, `-d` or `-c`.
 *
 * @module
 */
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { RETRO_ROLE } from "./retro-role.ts"

/** These names become one word each of the command: the container's name and psql's database. */
const DatabaseName = type(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,62}$/)

/** The longest query, in UTF-8 bytes. */
export const MAX_QUERY_BYTES = 64 * 1024

/** What the command needs from the machine. */
export interface RetroSqlDeps {
  env: EnvReader
  /** Runs `argv` with no shell; answers its exit code and what it printed. */
  run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** Prints `text` and a line break on standard output. */
  print(text: string): void
  /** Writes `text` to standard error as it is. */
  stderr(text: string): void
}

/** Why `args` and `env` make no query to run, or null. */
function refusal(args: readonly string[], env: EnvReader): string | null {
  if (args.length !== 1) return `usage: engine:retro-sql "<query>" (exactly one argument)`
  const [query] = args
  if (!query.trim()) return `the query is empty`
  // psql reads a backslash as its own command: `\!` runs a shell, `\c` connects as another role.
  if (query.includes(`\\`)) return `the query has a backslash, which psql reads as a command`
  if (new TextEncoder().encode(query).length > MAX_QUERY_BYTES) {
    return `the query is longer than ${MAX_QUERY_BYTES} bytes`
  }
  for (const name of [`PROJECT`, `DB_NAME`]) {
    if (!DatabaseName.allows(env.get(name))) return `Missing or unsafe ${name}`
  }
  return null
}

/**
 * Runs the one query in `args` and answers psql's exit code, passing its output through: rows on
 * standard output, errors on standard error. A refused call runs nothing, writes one line on
 * standard error and answers 2.
 */
export async function main(args: readonly string[], deps: RetroSqlDeps): Promise<number> {
  const refused = refusal(args, deps.env)
  if (refused) {
    deps.stderr(`${refused}\n`)
    return 2
  }
  const { code, stdout, stderr } = await deps.run([
    `docker`,
    `exec`,
    `-e`,
    `PGOPTIONS=-c default_transaction_read_only=on`,
    `${deps.env.get(`PROJECT`)}-db`,
    `psql`,
    `-X`,
    `-v`,
    `ON_ERROR_STOP=1`,
    `-U`,
    RETRO_ROLE,
    `-d`,
    `${deps.env.get(`DB_NAME`)}`,
    `-Atc`,
    args[0],
  ])
  // `print` ends the line itself.
  if (stdout) deps.print(stdout.replace(/\n$/, ``))
  deps.stderr(stderr)
  return code
}
