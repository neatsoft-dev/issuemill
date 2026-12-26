/**
 * `deno task engine:facts <pr> <facts-file> [--worktree <dir>]`: runs a PR's Facts commands at its
 * head and rewrites the Facts block of its body (docs/engine-runs.md, "Facts"). Wires the command
 * to `git`, `gh`, `gitleaks` and the files of this host. The worktree defaults to the folder the
 * task was called from (`INIT_CWD`), and a relative facts file is read from there too. Temporary
 * files go in a private folder in `TMPDIR` or `/tmp`, removed at the end. Prints one line (a claims
 * or unproven-facts refusal adds one per problem) and exits with the command's code. A command
 * that times out loses its whole process group, so a pipe inside `bash -c` leaves nothing
 * running.
 *
 * It runs whatever the lead's facts file names, so `--allow-run` is whole.
 *
 * @module
 */
import { dirname } from "@std/path"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { gitleaksScan } from "../../libs/server/engine-pushes/+lib.ts"
import { factsCli } from "../../libs/server/engine-queue/+lib.ts"
import type { FactExec } from "../../libs/server/engine-queue/facts.ts"
import { tmpParent } from "./engine-experiment.ts"

/** The `engine:facts` task's permissions; its test holds the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-R`, `-W`, `--allow-run`] as const

const fs = runtimeFileSystem

/** The only variables a fact command inherits: the engine's own (`.env`) never reach it. */
export const FACT_ENV_NAMES = [
  `HOME`,
  `PATH`,
  `LANG`,
  `LC_ALL`,
  `USER`,
  `TMPDIR`,
  `XDG_RUNTIME_DIR`,
  `DENO_DIR`,
] as const

/** The {@link FACT_ENV_NAMES} that `get` finds set; an unset one is left out, not empty. */
export function factEnv(get: (name: string) => string | undefined): Record<string, string> {
  const env: Record<string, string> = {}
  for (const name of FACT_ENV_NAMES) {
    const value = get(name)
    if (value !== undefined) env[name] = value
  }
  return env
}

/**
 * Runs one command of the task, a `clean` one with {@link factEnv} as its whole env. One that times
 * out loses its whole process group.
 */
export const factExec: FactExec = (argv, { signal, cwd, clean }) =>
  runCommand(argv, {
    signal,
    cwd,
    killGroup: true,
    ...(clean ? { clearEnv: true, env: factEnv(processEnv.get) } : {}),
  })

/** Runs the facts and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const cwd = processEnv.get(`INIT_CWD`) || processEnv.get(`PWD`)
  if (!cwd) {
    console.log(`facts not written: neither INIT_CWD nor PWD is set`)
    return 1
  }
  const scanDir = await fs.makeTempDir!(tmpParent(processEnv))
  try {
    const outcome = await factsCli(args, {
      exec: factExec,
      async readText(path) {
        const text = await fs.readText(path)
        if (text === null) throw new Error(`cannot read ${path}`)
        return text
      },
      async writeTemp(text) {
        const path = `${await fs.makeTempDir!(tmpParent(processEnv))}/body.md`
        await fs.writeText(path, text, { mode: 0o600 })
        return path
      },
      remove: (path) => fs.removeTree!(dirname(path)),
      scan: gitleaksScan({
        dir: scanDir,
        writePrivate: (path, text) => fs.writeText(path, text, { mode: 0o600 }),
        remove: (path) => fs.removeTree!(path),
        exec: (argv, signal) => runCommand(argv, { signal }),
      }),
      cwd,
    })
    console.log(outcome.text)
    return outcome.code
  } finally {
    await fs.removeTree!(scanDir)
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
