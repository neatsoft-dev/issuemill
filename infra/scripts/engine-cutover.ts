/**
 * `deno task engine:cutover`: moves the live engine on this host from its old name
 * (`ringmaster-next`) to Issuemill, or back with `--rollback` (docs/homelab-engine-jobs.md,
 * "Cutover to Issuemill"). In order:
 *
 * - **a** stops the old timers, then the dispatcher and the chat starter;
 * - **b** waits until no run or engine job of the old name is active, or gives up at the deadline
 *   and starts the old engine again, its update timer left stopped;
 * - **c** renames the GitHub repository (the rollback renames it back only when asked);
 * - **e** has the old update service deploy `main`, until the deployed folder holds the new unit
 *   files;
 * - **d** moves the four folders to the new name and leaves a link at each old path, then points
 *   the update clone's origin at the repository's name;
 * - **f** unlinks the old unit files, links the new ones and enables the units that were enabled;
 * - **g** waits for a run to start and comments the outcome on spy4x/issuemill#850.
 *
 * The deploy runs before the moves so every path is where the deployed code expects it. Each step
 * is skipped when its result is there already, so a rerun after a kill finishes the job and a
 * rerun after success changes nothing. A folder that exists under both names refuses the whole
 * run before anything changes. Every file change and command goes through the injected spawner,
 * because `Deno.symlink` needs unscoped read and write grants.
 *
 * Exit codes: 0 done or nothing to do, 1 refused or failed, 2 bad arguments.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { exitProcess, processArgs, processEnv } from "@spy4x/platform/server/process"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  APP_DIR,
  isRepoOrigin,
  OLD_APP_DIR,
  OLD_REPO,
  OLD_UNIT_PREFIX,
  REPO,
  UNIT_PREFIX,
} from "../../libs/domain/engine/machine-names.ts"

/** The folders under `$HOME` that carry the app's name. */
const ROOTS = [`apps`, `.local/state`, `.local/share`, `.config`] as const

/** The `engine:cutover` task's permissions; the test holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E`,
  `-R=${
    [`apps`, `.local/state`].flatMap((root) =>
      [OLD_APP_DIR, APP_DIR].map((app) => `$HOME/${root}/${app}`)
    ).join(`,`)
  }`,
  `-W=$HOME/.local/state/${OLD_APP_DIR},$HOME/.local/state/${APP_DIR}`,
  `--allow-run=systemctl,gh,git,deno,stat,mv,ln,unlink`,
] as const

/** The unit files linked and enabled before the cutover, without their prefix. */
interface UnitRecord {
  linked: string[]
  enabled: string[]
}

/**
 * The units enabled on the live host before the cutover, without their prefix: the record when
 * a deploy removed the old unit files before any run could read their states.
 */
const DEFAULT_ENABLED = [
  `engine-chat.service`,
  `engine-dispatcher.service`,
  `engine-import.timer`,
  `engine-mirror.timer`,
  `engine-report.timer`,
  `engine-retro.timer`,
  `engine-update.timer`,
]

/** `systemctl`'s exit code for a unit that is not loaded. */
const NOT_LOADED = 5

const POLL_MS = 30_000
const DEPLOY_POLL_MS = 2 * 60_000
const MIN = 60_000

/** What a path is, without following a link at its end. */
export enum Kind {
  None = 1,
  Dir,
  Link,
  File,
}

/** What one folder pair needs. */
export enum Move {
  /** Move the real folder to the other name (and link the old path on the way forward). */
  Move = 1,
  /** Moved already; only the link at the old path is missing. */
  Link,
  /** Nothing to do. */
  Done,
  /** Neither name exists on this host. */
  Absent,
  /** Both names hold something the script cannot judge: refuse. */
  Conflict,
}

/** What a run was asked to do. */
export interface Options {
  home: string
  rollback: boolean
  renameRepoBack: boolean
  runsDeadlineMs: number
  deployDeadlineMs: number
  startDeadlineMs: number
}

/** What the script needs from the host; tests pass fakes. */
export interface CutoverPorts {
  spawn?: CommandSpawner
  fs: Pick<FileSystemPort, `readText` | `writeText` | `readDir`>
  now: () => number
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

/** One name of the engine: its unit prefix and its folder name. */
interface Side {
  prefix: string
  app: string
}

const OLD: Side = { prefix: OLD_UNIT_PREFIX, app: OLD_APP_DIR }
const NEW: Side = { prefix: UNIT_PREFIX, app: APP_DIR }

/** The step one folder pair needs; `old` and `now` are the kinds at the old and new name. */
export function moveStep(old: Kind, now: Kind, rollback: boolean): Move {
  if (old === Kind.None && now === Kind.None) return Move.Absent
  if (!rollback) {
    if (old === Kind.Dir && now === Kind.None) return Move.Move
    if (old === Kind.None && now === Kind.Dir) return Move.Link
    if (old === Kind.Link && now === Kind.Dir) return Move.Done
    return Move.Conflict
  }
  if (now === Kind.Dir && (old === Kind.Link || old === Kind.None)) return Move.Move
  if (old === Kind.Dir && now === Kind.None) return Move.Done
  return Move.Conflict
}

const USAGE = `usage: engine:cutover [--rollback [--rename-repo-back]] ` +
  `[--runs-deadline-min N] [--deploy-deadline-min N] [--start-deadline-min N]`

/** The options from the command line, or the reason they are wrong. */
export function parseOptions(args: string[], home: string | undefined): Options | string {
  if (!home) return `Missing environment variable: HOME`
  const options: Options = {
    home,
    rollback: false,
    renameRepoBack: false,
    runsDeadlineMs: 240 * MIN,
    deployDeadlineMs: 60 * MIN,
    startDeadlineMs: 30 * MIN,
  }
  const deadlines = {
    "--runs-deadline-min": `runsDeadlineMs`,
    "--deploy-deadline-min": `deployDeadlineMs`,
    "--start-deadline-min": `startDeadlineMs`,
  } as const
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === `--rollback`) options.rollback = true
    else if (arg === `--rename-repo-back`) options.renameRepoBack = true
    else if (arg in deadlines) {
      const minutes = Number(args[++i])
      if (!Number.isInteger(minutes) || minutes < 1) return `${arg} takes a number of minutes`
      options[deadlines[arg as keyof typeof deadlines]] = minutes * MIN
    } else return `unknown option ${arg}\n${USAGE}`
  }
  if (options.renameRepoBack && !options.rollback) {
    return `--rename-repo-back works only with --rollback`
  }
  return options
}

/** A failure that ends the run with exit 1. */
class Stop extends Error {}

/** Runs the cutover, or the rollback, and answers the exit code. */
export async function cutover(options: Options, ports: CutoverPorts): Promise<number> {
  const from = options.rollback ? NEW : OLD
  const to = options.rollback ? OLD : NEW
  const { home, rollback } = options
  const { log } = ports
  const verb = rollback ? `rollback` : `cutover`

  const run = async (argv: string[]) => {
    const result = await runCommand(argv, { spawn: ports.spawn })
    return result
  }
  const must = async (argv: string[]) => {
    const result = await run(argv)
    if (!result.success) throw new Stop(`${argv.join(` `)} failed: ${result.stderr.trim()}`)
    return result.stdout
  }
  const systemctl = (...args: string[]) => must([`systemctl`, `--user`, ...args])
  const kind = async (path: string): Promise<Kind> => {
    const result = await run([`stat`, `-c`, `%F`, `--`, path])
    if (!result.success) return Kind.None
    const type = result.stdout.trim()
    return type === `directory` ? Kind.Dir : type === `symbolic link` ? Kind.Link : Kind.File
  }
  const folder = (root: string, side: Side) => `${home}/${root}/${side.app}`
  /** The unit files of a side, by full name, with their state; runs are left out. */
  const unitFiles = async (side: Side): Promise<Map<string, string>> => {
    const result = await run([
      `systemctl`,
      `--user`,
      `list-unit-files`,
      `--no-legend`,
      `--plain`,
      `${side.prefix}-*`,
    ])
    const files = new Map<string, string>()
    for (const line of result.stdout.split(`\n`)) {
      const [name, state] = line.trim().split(/\s+/)
      if (!name || state === `transient` || name.startsWith(`${side.prefix}-run-`)) continue
      files.set(name, state)
    }
    return files
  }
  /** The deployed folder, wherever it is real now. */
  const deployed = async () =>
    await kind(folder(`apps`, to)) === Kind.Dir ? folder(`apps`, to) : folder(`apps`, from)
  const push = async (title: string, body: string) => {
    const result = await run([
      `deno`,
      `task`,
      `--config=${await deployed()}/deno.jsonc`,
      `engine:push`,
      `--urgent`,
      `--title`,
      title,
      body,
    ])
    if (!result.success) log(`push failed: ${result.stderr.trim()}`)
  }

  // Plan the moves first: a folder under both names refuses the run before anything changes.
  const moves = await Promise.all(ROOTS.map(async (root) => {
    const step = moveStep(await kind(folder(root, OLD)), await kind(folder(root, NEW)), rollback)
    return { root, step }
  }))
  const conflicts = moves.filter(({ step }) => step === Move.Conflict)
  if (conflicts.length) {
    for (const { root } of conflicts) {
      log(
        `refused: ${folder(root, OLD)} and ${folder(root, NEW)} do not fit a ${verb}; ` +
          `nothing changed`,
      )
    }
    return 1
  }

  // The linked and enabled units, without the prefix, recorded while the old side still has
  // them, so a rerun after its links are gone, and the rollback, restore the same set. A unit
  // whose file a deploy removed lists as `bad`: its state is lost, so it never feeds the record.
  const recordPaths = [from, to].map((side) => `${folder(`.local/state`, side)}/cutover.json`)
  const fromFiles = await unitFiles(from)
  const live = [...fromFiles].filter(([, state]) => state === `enabled` || state === `linked`)
  const bare = (names: string[]) => names.map((name) => name.slice(from.prefix.length + 1)).sort()
  let record: UnitRecord = {
    linked: bare(live.map(([name]) => name)),
    enabled: bare(live.filter(([, state]) => state === `enabled`).map(([name]) => name)),
  }
  let write = record.enabled.length > 0
  if (!write) {
    let stored: UnitRecord | null = null
    for (const path of recordPaths) {
      const text = await ports.fs.readText(path)
      if (text !== null) {
        stored = JSON.parse(text) as UnitRecord
        break
      }
    }
    const gone = bare([...fromFiles].filter(([, state]) => state === `bad`).map(([name]) => name))
    if (stored) record = stored
    else if (gone.length) {
      // The old update timer deployed this main before any record: the units that were there
      // are linked, and the set enabled on the live host before the cutover is enabled.
      record = { linked: gone, enabled: DEFAULT_ENABLED.filter((name) => gone.includes(name)) }
      write = record.enabled.length > 0
      log(`record: ${from.prefix} unit files gone, enabling ${record.enabled.join(` `)}`)
    }
  }
  if (write) {
    const real = await kind(folder(`.local/state`, from)) === Kind.Dir ? 0 : 1
    await ports.fs.writeText(recordPaths[real], JSON.stringify(record) + `\n`)
  }
  const { enabled } = record

  /** Starts the old engine again, its update timer left stopped so nothing deploys meanwhile. */
  const restore = async (reason: string) => {
    log(`stopped: ${reason}`)
    const names = enabled.filter((name) => name !== `engine-update.timer`)
      .map((name) => `${from.prefix}-${name}`).filter((name) => fromFiles.get(name) !== `bad`)
      .filter((name) => fromFiles.has(name))
    if (names.length) await run([`systemctl`, `--user`, `start`, ...names])
    await push(
      `issuemill: ${verb} stopped`,
      `The ${verb} stopped before it moved anything: ${reason}. The engine runs under ` +
        `${from.prefix} again, its update timer stopped. Rerun the ${verb} when it is fixed.`,
    )
    return 1
  }

  let repo = OLD_REPO
  try {
    // a: stop the timers, then the dispatcher and the chat starter, one by one: a unit that is
    // not loaded (its file gone and nothing running) counts as stopped.
    if (fromFiles.size) {
      const names = [...fromFiles.keys()]
      const timers = names.filter((name) => name.endsWith(`.timer`))
      const services = [`engine-dispatcher.service`, `engine-chat.service`]
        .map((name) => `${from.prefix}-${name}`).filter((name) => fromFiles.has(name))
      for (const name of [...timers, ...services]) {
        const result = await run([`systemctl`, `--user`, `stop`, name])
        if (!result.success && result.code !== NOT_LOADED) {
          throw new Stop(`systemctl --user stop ${name} failed: ${result.stderr.trim()}`)
        }
      }
      log(`a: stopped ${[...timers, ...services].join(` `)}`)
    }

    // b: wait for every run and engine job of the old name to end.
    const busy = new RegExp(`^${from.prefix}-(run|engine|website)-`)
    const started = ports.now()
    while (true) {
      const out = await systemctl(
        `list-units`,
        `--no-legend`,
        `--plain`,
        `--state=active,activating,deactivating,reloading`,
        `${from.prefix}-*.service`,
      )
      const active = out.split(`\n`).map((line) => line.trim().split(/\s+/)[0])
        .filter((name) => busy.test(name))
      if (!active.length) break
      if (ports.now() - started >= options.runsDeadlineMs) {
        return await restore(`still active after the deadline: ${active.join(`, `)}`)
      }
      await ports.sleep(POLL_MS)
    }

    // c: rename the repository. GitHub redirects the old slug, so it answers the current name.
    const view = [`gh`, `repo`, `view`, OLD_REPO, `--json`, `nameWithOwner`, `-q`, `.nameWithOwner`]
    repo = (await must(view)).trim()
    if (!rollback && repo !== REPO) {
      await must([`gh`, `api`, `-X`, `PATCH`, `repos/${OLD_REPO}`, `-f`, `name=${nameOf(REPO)}`])
      repo = REPO
      log(`c: renamed ${OLD_REPO} to ${REPO}`)
    }
    if (rollback && options.renameRepoBack && repo === REPO) {
      await must([`gh`, `api`, `-X`, `PATCH`, `repos/${REPO}`, `-f`, `name=${nameOf(OLD_REPO)}`])
      repo = OLD_REPO
      log(`c: renamed ${REPO} back to ${OLD_REPO}`)
    }

    // e: deploy main until the deployed folder holds the unit files of the target name.
    const target = `infra/systemd/${to.prefix}-engine-dispatcher.service`
    const deployStart = ports.now()
    while (await kind(`${await deployed()}/${target}`) !== Kind.File) {
      if (ports.now() - deployStart >= options.deployDeadlineMs) {
        return await restore(`no deploy brought ${target} in time`)
      }
      const update = `${from.prefix}-engine-update.service`
      const result = await run([`systemctl`, `--user`, `start`, update])
      if (!result.success) log(`e: ${update} failed: ${result.stderr.trim()}`)
      if (await kind(`${await deployed()}/${target}`) === Kind.File) break
      await ports.sleep(DEPLOY_POLL_MS)
    }
    log(`e: deployed`)
  } catch (error) {
    if (error instanceof Stop) return await restore(error.message)
    throw error
  }

  try {
    // d: move the folders, then point the update clone at the repository's current name.
    for (const { root, step } of moves) {
      const old = folder(root, OLD)
      const now = folder(root, NEW)
      if (step === Move.Move && !rollback) {
        await must([`mv`, `-T`, `-n`, `--`, old, now])
        await must([`ln`, `-sT`, `--`, now, old])
      } else if (step === Move.Link) {
        await must([`ln`, `-sT`, `--`, now, old])
      } else if (step === Move.Move) {
        if (await kind(old) === Kind.Link) await must([`unlink`, `--`, old])
        await must([`mv`, `-T`, `-n`, `--`, now, old])
      } else continue
      const [into, left] = rollback ? [old, now] : [now, old]
      if (await kind(into) !== Kind.Dir || await kind(left) === Kind.Dir) {
        throw new Stop(`the move of ${root} did not land`)
      }
      log(`d: ${rollback ? `moved back` : `moved`} ${root}`)
    }
    const clone = `${folder(`.local/share`, to)}/checkout`
    const origin = await run([`git`, `-C`, clone, `remote`, `get-url`, `origin`])
    const url = `git@github.com:${repo}.git`
    if (origin.success && isRepoOrigin(origin.stdout.trim()) && origin.stdout.trim() !== url) {
      await must([`git`, `-C`, clone, `remote`, `set-url`, `origin`, url])
      log(`d: clone origin is ${url}`)
    }

    // f: swap the unit links and enable what was enabled.
    let changed = false
    const stale = [...(await unitFiles(from)).keys()]
    if (stale.length) {
      // On a unit whose file a deploy removed, systemd drops the links but exits 1 ("Unit …
      // does not exist"), so the result is checked by listing again, not by the exit code.
      await run([`systemctl`, `--user`, `disable`, ...stale])
      for (const name of (await unitFiles(from)).keys()) {
        const link = `${home}/.config/systemd/user/${name}`
        if (await kind(link) === Kind.Link) await must([`unlink`, `--`, link])
      }
      const left = [...(await unitFiles(from)).keys()]
      if (left.length) throw new Stop(`${left.join(`, `)} still listed after the disable`)
      changed = true
    }
    const dir = `${folder(`apps`, to)}/infra/systemd`
    const linked = await unitFiles(to)
    const files = new Set((await ports.fs.readDir(dir)).map((entry) => entry.name))
    const fresh = record.linked.map((name) => `${to.prefix}-${name}`)
      .filter((name) => !linked.has(name))
    const missing = fresh.filter((name) => !files.has(name))
    if (missing.length) throw new Stop(`${dir} has no ${missing.join(`, `)}`)
    if (fresh.length) {
      await systemctl(`link`, ...fresh.map((name) => `${dir}/${name}`))
      changed = true
    }
    if (changed) await systemctl(`daemon-reload`)
    const units = enabled.map((name) => `${to.prefix}-${name}`)
    const off = units.filter((name) => linked.get(name) !== `enabled`)
    if (off.length) {
      await systemctl(`enable`, `--now`, ...off)
      changed = true
    }
    log(`f: units ${changed ? `swapped` : `in place`}`)
    if (!changed) return 0

    // g: check a run starts, and say how it went on the issue.
    const startedAt = ports.now()
    let firstRun = ``
    while (!firstRun && ports.now() - startedAt < options.startDeadlineMs) {
      const out = await systemctl(
        `list-units`,
        `--all`,
        `--no-legend`,
        `--plain`,
        `${to.prefix}-run-*`,
      )
      firstRun = out.split(`\n`).map((line) => line.trim().split(/\s+/)[0]).find(Boolean) ?? ``
      if (!firstRun) await ports.sleep(POLL_MS)
    }
    const states = (await run([`systemctl`, `--user`, `is-active`, ...units])).stdout.trim()
      .split(`\n`)
    const lines = units.map((name, i) => `- \`${name}\`: ${states[i] ?? `unknown`}`)
    const body = [
      `<!-- agent -->`,
      `The ${verb} ran on this host: the engine runs under \`${to.prefix}\`.`,
      ``,
      ...lines,
      ``,
      firstRun ? `First run: \`${firstRun}\`.` : `No run started in time yet.`,
    ].join(`\n`)
    const comment = await run([`gh`, `issue`, `comment`, `850`, `-R`, repo, `--body`, body])
    if (!comment.success) log(`g: comment failed: ${comment.stderr.trim()}`)
    const dispatcher = units.indexOf(`${to.prefix}-engine-dispatcher.service`)
    if (dispatcher >= 0 && states[dispatcher] !== `active`) {
      throw new Stop(`${units[dispatcher]} is ${states[dispatcher] ?? `unknown`}`)
    }
    log(`g: done`)
    return 0
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    log(`failed: ${error.message}`)
    await push(
      `issuemill: ${verb} failed`,
      `The ${verb} failed after the deploy: ${error.message}. Read the journal of the ` +
        `${NEW.prefix}-${verb} unit, fix it and rerun the ${verb}.`,
    )
    return 1
  }
}

/** The name part of an `owner/name` slug. */
function nameOf(repo: string): string {
  return repo.split(`/`)[1]
}

/** Runs the script on this host; answers the exit code. */
export async function main(args: string[]): Promise<number> {
  const options = parseOptions(args, processEnv.get(`HOME`))
  if (typeof options === `string`) {
    console.error(options)
    return 2
  }
  return await cutover(options, {
    fs: runtimeFileSystem,
    now: Date.now,
    sleep: (ms) => delay(ms),
    log: (line) => console.log(line),
  })
}

if (import.meta.main) exitProcess(await main(processArgs()))
