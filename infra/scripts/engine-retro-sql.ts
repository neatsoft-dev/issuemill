/**
 * `deno task engine:retro-sql "<query>"`: the retro run's one database read
 * (docs/engine-lessons.md, "engine:retro"). Wires the command to `docker`, the only program it
 * runs, and to `PROJECT` and `DB_NAME`, the only variables it reads. Exits with psql's code, or 2
 * when it refuses the call.
 *
 * @module
 */
import { exitProcess, processArgs, processEnv, writeStderr } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { retroSqlCli } from "../../libs/server/engine-lessons/+lib.ts"

/** The `engine:retro-sql` task's permissions; `tests` in this folder hold the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E=PROJECT,DB_NAME`, `--allow-run=docker`] as const

if (import.meta.main) {
  exitProcess(
    await retroSqlCli(processArgs(), {
      env: processEnv,
      run: (argv) => runCommand(argv),
      print: (text) => console.log(text),
      stderr: writeStderr,
    }),
  )
}
