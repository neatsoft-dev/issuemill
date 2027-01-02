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
import { dirname, fromFileUrl } from "@std/path"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { gitleaksScan } from "../../libs/server/engine-pushes/+lib.ts"
import { factsCli } from "../../libs/server/engine-queue/+lib.ts"
import type { FactExec, FactsDeps } from "../../libs/server/engine-queue/facts.ts"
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
  `AGENT_RUN_NOTES`,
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

// killGroup makes this shell the session leader. Nested GNU timeouts start their own groups,
// so on expiry also stop the rest of this session. Field six follows the parenthesized name
// (which can itself contain spaces or parentheses), state, parent and group in Linux /proc.
const supervise = `
cleanup() {
  trap '' TERM
  for file in /proc/[0-9]*/stat; do
    stat=$(<"$file") || continue
    read -r _ _ _ session _ <<< "\${stat##*) }"
    pid=\${stat%% *}
    if [[ $session == "$$" && $pid != "$$" ]]; then kill -KILL "$pid"; fi
  done
}
trap 'cleanup 2>/dev/null; exit 143' TERM
"$@" &
wait "$!" 2>/dev/null
code=$?
if (( code == 124 || code > 128 )); then cleanup 2>/dev/null; fi
exit "$code"
`

/** Runs one command with a private session and, for a clean fact, only {@link factEnv}. */
export const factExec: FactExec = async (argv, { signal, cwd, clean, slot, slow }) => {
  const env = clean ? factEnv(processEnv.get) : undefined
  const isolated = env &&
    ((argv[0] === `deno` && argv[1] === `task`) || (argv[0] === `bun` && argv[1] === `run`)) &&
    argv[2] === `test:integration`
  if (isolated) {
    argv = [argv[0], argv[1], `test:integration:throwaway`, ...argv.slice(3)]
    env.FACT_INTEGRATION_ID = uuidV7()
    if (slot) env.SUITE_IN_SLOT = `1`
  }
  // Use our own limiter for named tasks in other checkouts. It execs timeout only after admission.
  if (slot) {
    const prefix = slot.prefix ?? [`bash`, fromFileUrl(new URL(`./heavy.sh`, import.meta.url))]
    argv = [...prefix, `timeout`, `-s`, `KILL`, String(slot.seconds), ...argv]
  }
  if (slow || slot) argv = [`bash`, `-c`, supervise, `facts`, ...argv]
  const out = await runCommand(argv, {
    signal,
    cwd,
    killGroup: true,
    ...(env ? { clearEnv: true, env } : {}),
  })
  if (!isolated) return out
  const id = env.FACT_INTEGRATION_ID
  // A forced kill bypasses the throwaway script's EXIT trap. Stop only this fact's pair.
  if (signal.aborted || out.signal || out.code === 124 || (out.code > 128 && out.code <= 192)) {
    await runCommand([`docker`, `stop`, `--time`, `2`, `seed-it-${id}-pg`, `seed-it-${id}-kv`], {
      clearEnv: true,
      env,
      signal: AbortSignal.timeout(60_000),
      killGroup: true,
    })
    return out
  }
  // Missing tasks and failed setup must never prove an expected failure (`!`).
  const ready = `ready ${id}\n`
  if (out.stderr.includes(ready)) return { ...out, stderr: out.stderr.replace(ready, ``) }
  if (out.code === 0 || out.error || (slot && out.code === 75)) return out
  const reason = `engine:facts set exit 125: throwaway integration task exited ${out.code} ` +
    `without printing "ready ${id}" on stderr.`
  const stderr = out.stderr
    ? `${out.stderr}${out.stderr.endsWith(`\n`) ? `` : `\n`}${reason}\n`
    : `${reason}\n`
  return { ...out, success: false, code: 125, stderr }
}

/** One of sixteen retry slots in the operator's home. No worktree or shared temp path is trusted. */
export function retryStore(home: string | undefined, pr: number): ReturnType<FactsDeps[`retry`]> {
  const path = `${home}/.issuemill-facts-${pr % 16}`
  const limit = 256 * 1024
  return {
    async take() {
      if (!home?.startsWith(`/`)) return null
      // Claim by rename before inspecting it. A second reader misses, and the destination
      // file prevents moving a directory. Never open a link, device or shared file.
      const dir = await fs.makeTempDir!(home)
      const temp = `${dir}/retry`
      try {
        await fs.writeText(temp, ``, { mode: 0o600 })
        await fs.rename(path, temp)
        const check = await runCommand([
          `bash`,
          `-c`,
          `[[ ! -L "$1" && -f "$1" && -O "$1" && $(stat -c %a:%h "$1") == 600:1 ]] && ` +
          `find "$1" -maxdepth 0 -mmin -60 -size -${limit + 1}c -print`,
          `facts`,
          temp,
        ], { signal: AbortSignal.timeout(5000) })
        if (!check.success || !check.stdout) return null
        return await fs.readText(temp)
      } catch {
        return null
      } finally {
        await fs.removeTree!(dir)
      }
    },
    async write(text) {
      if (!home?.startsWith(`/`) || new TextEncoder().encode(text).length > limit) return
      const dir = await fs.makeTempDir!(home)
      try {
        const temp = `${dir}/retry`
        await fs.writeText(temp, text, { mode: 0o600 })
        await fs.rename(temp, path)
      } finally {
        await fs.removeTree!(dir)
      }
    },
  }
}

/**
 * Saves full fact output under `${notesDir}/facts-output/` with private permissions when
 * `AGENT_RUN_NOTES` is an absolute path. Refuses unsafe file names, symlinked or non-directory
 * targets, wrong-owner directories, and symlinked or non-file destinations.
 */
export function outputStore(notesDir: string | undefined): FactsDeps[`saveOutput`] {
  if (!notesDir?.startsWith(`/`)) return undefined
  const dir = `${notesDir}/facts-output`
  const isSafeFile = async (path: string): Promise<boolean> => {
    try {
      const stat = await Deno.lstat(path)
      return !stat.isSymlink && stat.isFile
    } catch (error) {
      return error instanceof Deno.errors.NotFound
    }
  }
  return async (fileName, text) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(fileName) || fileName.includes(`..`)) return null
    try {
      try {
        const stat = await Deno.lstat(dir)
        if (stat.isSymlink || !stat.isDirectory) return null
        // `Deno.uid()` needs `--allow-sys`, which `engine:facts` does not grant; match retryStore.
        const owner = await runCommand([`bash`, `-c`, `[[ -O "$1" ]]`, `facts`, dir], {
          signal: AbortSignal.timeout(5000),
        })
        if (!owner.success) return null
        if (((stat.mode ?? 0) & 0o777) !== 0o700) await Deno.chmod(dir, 0o700)
      } catch (error) {
        if (!(error instanceof Deno.errors.NotFound)) return null
        await Deno.mkdir(dir, { recursive: true, mode: 0o700 })
        await Deno.chmod(dir, 0o700)
      }
      const path = `${dir}/${fileName}`
      if (!await isSafeFile(path)) return null
      const tempDir = await fs.makeTempDir!(dir)
      try {
        const temp = `${tempDir}/out`
        await fs.writeText(temp, text, { mode: 0o600 })
        await Deno.chmod(temp, 0o600)
        if (!await isSafeFile(path)) return null
        await fs.rename(temp, path)
        return path
      } finally {
        await fs.removeTree!(tempDir).catch(() => {})
      }
    } catch {
      return null
    }
  }
}

/** Runs the facts and answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const cwd = processEnv.get(`INIT_CWD`) || processEnv.get(`PWD`)
  if (!cwd) {
    console.log(`facts not written: neither INIT_CWD nor PWD is set`)
    return 1
  }
  const controller = new AbortController()
  const onSignal = () => controller.abort()
  Deno.addSignalListener(`SIGTERM`, onSignal)
  Deno.addSignalListener(`SIGINT`, onSignal)
  const scanDir = await fs.makeTempDir!(tmpParent(processEnv))
  try {
    const outcome = await factsCli(args, {
      retry: (pr) => retryStore(processEnv.get(`HOME`), pr),
      exec: factExec,
      log: (line) => console.error(line),
      saveOutput: outputStore(processEnv.get(`AGENT_RUN_NOTES`)),
      signal: controller.signal,
      async readText(path) {
        const text = await fs.readText(path)
        if (text === null) throw new Error(`cannot read ${path}`)
        return text
      },
      readOptionalText: (path) => fs.readText(path),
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
    Deno.removeSignalListener(`SIGTERM`, onSignal)
    Deno.removeSignalListener(`SIGINT`, onSignal)
    await fs.removeTree!(scanDir)
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
