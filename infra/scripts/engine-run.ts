/**
 * `deno task engine:run <command>`: the new engine's runs (docs/engine-runs.md). Wires the run
 * lifecycle to this host: Postgres from the `DB_*` variables, systemd user units, and the runs
 * folder `ENGINE_RUNS_DIR` (`~/.local/state/issuemill/runs` by default). Prints one JSON line
 * and exits with the command's code.
 *
 * The only module that touches `node:fs` and the Deno binary's path: the lifecycle takes ports.
 *
 * @module
 */
import { statSync } from "node:fs"
import {
  chmod,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { fromFileUrl } from "@std/path"
import { delay } from "@std/async"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
  processStdin,
} from "@spy4x/platform/server/process"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import type postgres from "postgres"
import { CryptoService, isHexKey } from "@spy4x/server/crypto"
import { UserRole } from "@domain/identity"
import { issueScope } from "../../libs/server/engine-overview/project-scope.ts"
import { readProjectNames } from "../../libs/server/engine-overview/projects.ts"
import {
  gitleaksScan,
  type Pusher,
  pusher,
  type SecretScan,
} from "../../libs/server/engine-pushes/+lib.ts"
import {
  ghCli,
  type RescueDeps,
  rescueRun,
  scrubbedRun,
  type SettleDeps,
  settleRun,
} from "../../libs/server/engine-queue/+lib.ts"
import { RUNS_DIR } from "../../libs/domain/engine/machine-names.ts"
import {
  type AccountFilesPort,
  agentFor,
  agyPath,
  type CliDeps,
  DOCKER_TIMEOUT_MS,
  type EngineDeps,
  harnessDir,
  readBounded,
  readHarness,
  runCli,
  runFiles,
  type RunFilesPort,
  systemdRunner,
} from "../../libs/server/engine-runs/+lib.ts"
import {
  inScope,
  install,
  projectDirections,
  readGroupScope,
  readProjectGroups,
} from "../../libs/server/engine-settings/+lib.ts"
import { createHostSql } from "../../apps/api/services/db-direct.ts"

/** The checkout this script runs from. */
const ROOT = fromFileUrl(new URL(`../..`, import.meta.url)).replace(/\/$/, ``)
const SELF = fromFileUrl(import.meta.url)

/**
 * The permissions of every engine command, the `engine:run` task's and the units' alike:
 * `tests` in this folder hold the task to them. `--allow-run` is whole, because the supervisor
 * runs `sh`, which runs `claude`.
 */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-N`, `-R`, `-W`, `--allow-run`] as const

/** The retro may remove real folders only under the canonical root it can write. */
export async function listRunFolders(root: string): Promise<string[]> {
  try {
    if (await realpath(root) !== root) throw new Error(`redirected runs folder`)
    const entries = await readdir(root, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error) {
    if ((error as { code?: string }).code === `ENOENT`) return []
    throw error
  }
}

/** The old instance's state; the runs folder may never be inside it. */
const OLD_STATE = `/.local/state/agent-run`

/** Where run folders go: `ENGINE_RUNS_DIR`, or `~/.local/state/issuemill/runs`. */
export function runsDir(env: EnvReader): string {
  const home = env.get(`HOME`)
  const dir = env.get(`ENGINE_RUNS_DIR`) ?? (home && `${home}/${RUNS_DIR}`)
  if (!dir || !dir.startsWith(`/`)) throw new Error(`ENGINE_RUNS_DIR (or HOME) must be absolute`)
  if (home && (dir + `/`).startsWith(`${home}${OLD_STATE}/`)) {
    throw new Error(`ENGINE_RUNS_DIR is inside the old instance's ${OLD_STATE}`)
  }
  return dir.replace(/\/+$/, ``)
}

/** The env file the units' commands read the database login from. */
export function envFile(env: EnvReader, root = ROOT): string {
  const override = env.get(`ENGINE_ENV_FILE`)
  if (override !== undefined) return override
  // The dispatcher cannot stat the env file with its restricted read permission.
  const selected = env.get(`ENGINE_TASK_ENV_FILE`)
  if (selected === `infra/envs/.env` || selected === `infra/envs/.env.prod`) {
    return `${root}/${selected}`
  }
  const file = `${root}/infra/envs/.env`
  return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : `${file}.prod`
}

/** What the engine's own commands in a unit need from this one's environment. */
export function engineEnv(env: EnvReader): Record<string, string> {
  const pass: Record<string, string> = {
    ENGINE_RUNS_DIR: runsDir(env),
    ENGINE_ENV_FILE: envFile(env),
  }
  for (const name of [`DB_HOST`, `DB_PORT`, `ENGINE_ACCOUNTS_FILE`]) {
    const value = env.get(name)
    if (value) pass[name] = value
  }
  return pass
}

/** {@link RunFilesPort} over `node:fs`, which Deno, Node and Bun all have. */
export const hostFiles: RunFilesPort & {
  readText(path: string, max: number): Promise<Uint8Array>
} = {
  async makePrivateDir(path) {
    await mkdir(path, { recursive: true })
    await chmod(path, 0o700)
  },
  async writePrivate(path, text) {
    await writeFile(path, text, { mode: 0o600 })
    await chmod(path, 0o600)
  },
  async writePrivateAtomic(path, text) {
    const temporary = `${path}.tmp`
    await writeFile(temporary, text, { mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, path)
  },
  async readFrom(path, offset, length) {
    let file
    try {
      file = await open(path, `r`)
    } catch (error) {
      if ((error as { code?: string }).code === `ENOENT`) return null
      throw error
    }
    try {
      const size = (await file.stat()).size
      const buffer = new Uint8Array(Math.max(0, Math.min(length, size - offset)))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      return buffer.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  },
  size: (path) => hostAccountFiles.size(path),
  async remove(path) {
    await rm(path, { force: true })
  },
  async removeDir(path) {
    await rm(path, { recursive: true, force: true })
  },
  list: (dir) => hostAccountFiles.list(dir),
  async readText(path, max) {
    const bytes = await this.readFrom(path, 0, max + 1)
    if (bytes === null) throw new Error(`no file ${path}`)
    if (bytes.length > max) throw new Error(`${path} is over ${max} bytes`)
    return bytes
  },
}

/**
 * Look for an executable without starting agy or resolving a relative path in a project's cwd.
 * This checkout's `infra/bin` is left out: its `agy` only guards a real one.
 */
export async function agyOnPath(path: string): Promise<boolean> {
  const absolute = agyPath(path).split(`:`)
    .filter((dir) => dir.replace(/\/+$/, ``) !== `${ROOT}/infra/bin`)
    .join(`:`)
  if (!absolute) return false
  const result = await runCommand([`/usr/bin/which`, `agy`], {
    env: { PATH: absolute },
    clearEnv: true,
    signal: AbortSignal.timeout(5000),
  })
  return result.success
}

/**
 * {@link AccountFilesPort} over `node:fs`: the Claude accounts' sign-in files, and the Codex
 * accounts' folders, whose `auth.json` is only ever listed, never read.
 */
export const hostAccountFiles: AccountFilesPort = {
  agyOnPath: () => agyOnPath(processEnv.get(`PATH`) ?? ``),
  warn: (message) => console.warn(message),
  readFrom: (path, offset, length) => hostFiles.readFrom(path, offset, length),
  async list(path) {
    try {
      return await readdir(path)
    } catch (error) {
      if ((error as { code?: string }).code === `ENOENT`) return []
      throw error
    }
  },
  async size(path) {
    try {
      return (await stat(path)).size
    } catch (error) {
      if ((error as { code?: string }).code === `ENOENT`) return null
      throw error
    }
  },
}

/** The longest account tokens file read. */
const ACCOUNTS_MAX_BYTES = 64 * 1024

/**
 * The account tokens file the ntfy server, the owner's real topic and the Woodpecker token come
 * from: `ENGINE_ACCOUNTS_FILE`, or `infra/envs/.env.accounts` in this installation.
 */
export function accountsFile(env: EnvReader): string {
  return env.get(`ENGINE_ACCOUNTS_FILE`)?.trim() || `${ROOT}/infra/envs/.env.accounts`
}

/** The engine's {@link SecretScan} on this host: `gitleaks`, with its text in the runs folder. */
export function hostScan(env: EnvReader): SecretScan {
  const dir = runsDir(env)
  return gitleaksScan({
    dir,
    async writePrivate(path, text) {
      await hostFiles.makePrivateDir(dir)
      await hostFiles.writePrivate(path, text)
    },
    remove: (path) => hostFiles.remove(path),
    exec: (argv, signal) => runCommand(argv, { signal }),
  })
}

/**
 * The engine's {@link Pusher} on this host: the account tokens file, {@link hostScan}, and the
 * platform `fetch` (docs/engine-pushes.md).
 */
export function hostPusher(
  sql: postgres.Sql,
  env: EnvReader,
  io = { fetch: globalThis.fetch, readAccounts: hostReadAccounts(env), scan: hostScan(env) },
): Pusher {
  return pusher({
    sql,
    env,
    now: () => new Date(),
    ...io,
    slack: (connection) => ({
      recordFailure(reason) {
        console.error(reason)
        return Promise.resolve()
      },
      async destinations(message, askId) {
        const key = env.get(`SLACK_TOKEN_KEY`)?.trim()
        if (!key) return []
        if (!isHexKey(key)) throw new Error(`Slack lookup failed`)
        const cipher = CryptoService.fromHexKey(key)
        // Inside a notice this is a savepoint. A failed lookup must not abort its push record.
        async function lookup(tx: postgres.TransactionSql) {
          await tx`SET LOCAL statement_timeout = '2s'`
          const rows = await tx<
            { team: string; channel: string; sealed: string; installer: number; linked: boolean }[]
          >`
            SELECT team_id AS team, channel_id AS channel, bot_token_encrypted AS sealed,
              user_id AS installer, installer_slack_id IS NOT NULL AS linked
            FROM slack_installs JOIN users ON users.id = slack_installs.user_id
            WHERE channel_id IS NOT NULL AND role = ${UserRole.ADMIN}
              AND deleted_at IS NULL AND blocked_at IS NULL AND guest_since IS NULL`
          const visible = new Map<
            number,
            { message: string; choices: { labels: string[]; original: string[] } }
          >()
          if (askId && rows.length) {
            const [ask] = await tx<{ project: string; labels: string[] }[]>`
              SELECT project, CASE WHEN closed_at IS NULL AND answered_at IS NULL
                AND NOT EXISTS (SELECT FROM ask_answers WHERE ask_id = asks.id AND undone_at IS NULL)
                THEN jsonb_path_query_array(options, '$[*].label') ELSE '[]' END AS labels
              FROM asks WHERE id = ${askId} AND kind = 'decision'`
            if (ask) {
              const groups = await readProjectGroups(tx)
              const names = await readProjectNames(tx)
              const group = groups.get(ask.project)?.group.id ?? null
              for (const installer of new Set(rows.map((row) => row.installer))) {
                const scope = await readGroupScope(
                  tx as unknown as postgres.Sql,
                  installer,
                  UserRole.ADMIN,
                )
                if (!inScope(scope, group)) continue
                const view = issueScope(scope, groups, names, ask.project)
                visible.set(installer, {
                  message: view.cutText(message),
                  choices: { labels: view.cutLabels(ask.labels), original: ask.labels },
                })
              }
            }
          }
          // Restore the caller's statement timeout before recording ntfy.
          await tx.rollback()
          return { rows, visible }
        }
        const { rows, visible } = `savepoint` in connection
          ? await connection.savepoint(lookup)
          : await connection.begin(lookup)
        const destinations = []
        for (const { team, channel, sealed, installer, linked } of rows) {
          const destination = askId ? visible.get(installer) : { message, choices: undefined }
          if (!destination) continue
          try {
            const token = await cipher.decrypt(sealed, `slack_installs:${team}`)
            destinations.push({
              channel,
              token,
              message: destination.message,
              ...linked && destination.choices,
            })
          } catch {
            await this.recordFailure(`Slack lookup failed`)
          }
        }
        return destinations
      },
    }),
  })
}

/** Reads the account tokens file ({@link accountsFile}) on this host; throws when it cannot. */
export function hostReadAccounts(env: EnvReader): () => Promise<string> {
  return async () =>
    new TextDecoder().decode(await hostFiles.readText(accountsFile(env), ACCOUNTS_MAX_BYTES))
}

/** The longest event log the rescue of a run's unpushed work reads. */
export const EVENTS_MAX_BYTES = 64 * 1024 * 1024

/**
 * Run `id`'s event log in the runs folder `dir`, read through `files`, or `null` when it is
 * missing, unreadable or longer than `max` bytes.
 */
export async function readEvents(
  files: Pick<typeof hostFiles, `readText`>,
  dir: string,
  id: string,
  max = EVENTS_MAX_BYTES,
): Promise<string | null> {
  try {
    return new TextDecoder().decode(await files.readText(runFiles(dir, id).events, max))
  } catch {
    return null
  }
}

/**
 * Whether systemd, of the machine or of this user, is stopping (`is-system-running` prints
 * `stopping`): a reboot, shutdown or logout. A command that cannot run answers `false`.
 */
export async function systemdStopping(
  exec: (argv: string[]) => Promise<{ stdout: string }>,
): Promise<boolean> {
  for (const scope of [[], [`--user`]]) {
    const state = await exec([`systemctl`, ...scope, `is-system-running`]).catch(() => null)
    if (state?.stdout.trim() === `stopping`) return true
  }
  return false
}

/** The boot time in `/proc/stat`'s text (its `btime` line, in seconds), or `null` without one. */
export function bootTime(stat: string): Date | null {
  const seconds = /^btime (\d+)$/m.exec(stat)?.[1]
  return seconds ? new Date(Number(seconds) * 1000) : null
}

/** How long the boot time read may take: `activeRuns` waits on it. */
const BOOT_READ_TIMEOUT_MS = 2_000

/**
 * The machine's boot time, or `null` when the read fails, fails to start or hangs. Read through
 * `cat`, since Deno opens `/proc/stat` itself only with `--allow-all`.
 */
export async function hostBootTime(run: typeof runCommand = runCommand): Promise<Date | null> {
  try {
    const result = await run([`/usr/bin/cat`, `/proc/stat`], {
      signal: AbortSignal.timeout(BOOT_READ_TIMEOUT_MS),
    })
    return result.success ? bootTime(result.stdout) : null
  } catch {
    return null
  }
}

/**
 * {@link rescueRun} as settling calls it. Nothing is pushed while systemd stops, so a push never
 * holds up a reboot. Its commands run through {@link scrubbedRun}: the push runs the branch's
 * unreviewed pre-push hook, which never sees the database login or a token of `env`. Only a test
 * hands a `spawn`.
 */
export function hostRescue(
  deps: Omit<RescueDeps, `exec`>,
  env: EnvReader,
  shuttingDown: () => Promise<boolean>,
  spawn?: CommandSpawner,
): NonNullable<SettleDeps[`rescue`]> {
  const exec = scrubbedRun(env, spawn)
  return async (ended, issue, mergeHeads, leftBefore) => {
    const pushMs = await shuttingDown() ? 0 : undefined
    return rescueRun({ ...deps, exec }, ended, issue, mergeHeads, leftBefore, pushMs)
  }
}

/** The run lifecycle's ports on this host, for this script and the dispatcher. */
export function hostEngineDeps(sql: postgres.Sql, env: EnvReader): EngineDeps {
  const dir = runsDir(env)
  const home = env.get(`HOME`)
  const exec = (argv: string[], { signal }: { signal: AbortSignal }) => runCommand(argv, { signal })
  const now = () => new Date()
  const rescue = { sql, now, readEvents: (id: string) => readEvents(hostFiles, dir, id) }
  const push = hostPusher(sql, env)
  // Read now, so a wrong ENGINE_HARNESS or installation setting stops every engine command at its
  // start.
  const harness = harnessDir(env)
  install()
  const unitEnv = engineEnv(env)
  // `is-system-running` exits non-zero while stopping, so its output is read whatever the code.
  const shuttingDown = () => systemdStopping((argv) => runCommand(argv))
  return {
    sql,
    runner: systemdRunner(),
    files: hostFiles,
    harness: () =>
      harness === null ? Promise.resolve(null) : readHarness(harness, runtimeFileSystem),
    accountFiles: hostAccountFiles,
    exec: (argv, childEnv, signal) => runCommand(argv, { env: childEnv, clearEnv: true, signal }),
    // Without a home there is no sign-in, so no run starts.
    signIn: (provider, account) =>
      home
        ? agentFor(provider).readSignIn(hostAccountFiles, home, account)
        : Promise.resolve({ signIn: null }),
    now: () => new Date(),
    sleep: (ms, signal) => delay(ms, { signal }).catch(() => {}),
    env,
    runsDir: dir,
    self: [Deno.execPath(), `run`, `--env-file=${unitEnv.ENGINE_ENV_FILE}`, ...PERMISSIONS, SELF],
    engineEnv: unitEnv,
    projectDirections: (repo) => {
      const { memoryDir } = install()
      if (!env.get(`ENGINE_MEMORY_DIR`) && !statSync(memoryDir, { throwIfNoEntry: false })) {
        return Promise.resolve(``)
      }
      return projectDirections(
        repo,
        (args) => exec([`git`, `-C`, memoryDir, ...args], { signal: AbortSignal.timeout(20_000) }),
      )
    },
    push,
    // Standard error, so the one JSON line on standard output stays the outcome.
    log: (line) => console.error(line),
    settle: (run) =>
      settleRun(
        {
          sql,
          github: ghCli(exec),
          now: () => new Date(),
          // Without a home there is no main checkout to find the worktrees from.
          ...(home ? { rescue: hostRescue({ ...rescue, home }, env, shuttingDown) } : {}),
        },
        run,
      ),
    shuttingDown,
    bootedAt: () => hostBootTime(),
    binDir: `${ROOT}/infra/bin`,
    docker: (args) =>
      runCommand([`docker`, ...args], { signal: AbortSignal.timeout(DOCKER_TIMEOUT_MS) }),
  }
}

/** Runs one command and answers its exit code. */
export async function main(args: string[], env: EnvReader = processEnv): Promise<number> {
  // One connection: every running run has a supervisor, and each connects to Postgres directly
  // (docs/stack.md, "Database connections").
  const sql = createHostSql(env)
  if (!sql) {
    console.log(JSON.stringify({ success: false, error: `Missing environment variable: DB_HOST` }))
    return 1
  }
  try {
    const deps: CliDeps = {
      ...hostEngineDeps(sql, env),
      readBrief: (source, max) =>
        source === `-`
          ? readBounded((buffer) => processStdin.read(buffer), max)
          : hostFiles.readText(source, max),
    }
    const outcome = await runCli(args, deps)
    console.log(JSON.stringify(outcome.body))
    return outcome.code
  } catch (error) {
    console.log(JSON.stringify({ success: false, error: (error as Error).message }))
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main(processArgs()))
