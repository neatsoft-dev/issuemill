/**
 * `deno task engine:checkout-move`: moves this repository's main checkout and its worktrees folder
 * in the code root from `ringmaster` to `issuemill`, with a link left at each old path, while the
 * engine's starters are stopped (docs/homelab-engine-jobs.md, "Move the checkout"). In order:
 *
 * 1. plans both folder pairs and refuses the run, before anything changes, when a pair is not a
 *    real old folder, a moved one or a moved one without its link;
 * 2. records the active starters (the dispatcher, the chat starter and the timers) in the state
 *    folder, then stops them one by one;
 * 3. waits until no process works in an old folder and the engine update is not running, or gives
 *    up at the deadline and starts the recorded units again;
 * 4. moves each folder, links its old path, repairs the moved worktrees and points origin at the
 *    repository;
 * 5. starts the recorded units, deletes the record and sends a push.
 *
 * Each step is skipped when its result is there already, so a rerun after a kill finishes the job
 * and a rerun after success only checks the worktrees and origin. Every file change and command
 * goes through the injected spawner, as in `engine-cutover.ts`.
 *
 * Exit codes: 0 done or nothing to do, 1 refused or failed.
 *
 * @module
 */
import { delay } from "@std/async/delay"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { exitProcess, processEnv } from "@spy4x/platform/server/process"
import { type CommandSpawner, runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import {
  APP_DIR,
  engineUnit,
  OLD_CHECKOUT_DIR,
  REPO,
  STATE_DIR,
  UNIT_PREFIX,
} from "../../libs/domain/engine/machine-names.ts"
import { Kind, Move, moveStep } from "./engine-cutover.ts"

/** The `engine:checkout-move` task's permissions; the test holds the task to them. */
export const PERMISSIONS = [
  `--no-prompt`,
  `-E=HOME,ENGINE_CODE_ROOT`,
  `-R=$HOME/${STATE_DIR}`,
  `-W=$HOME/${STATE_DIR}`,
  `--allow-run=systemctl,stat,find,mv,ln,git,deno`,
] as const

/** `systemctl`'s exit code for a unit that is not loaded. */
const NOT_LOADED = 5

const POLL_MS = 30_000
const MIN = 60_000

/** What a run works on. */
export interface Options {
  home: string
  /** The folder that holds the main checkouts (`ENGINE_CODE_ROOT`). */
  codeRoot: string
  runsDeadlineMs: number
}

/** What the script needs from the host; tests pass fakes. */
export interface CheckoutMovePorts {
  spawn?: CommandSpawner
  fs: Pick<FileSystemPort, `readText` | `writeText` | `remove`>
  now: () => number
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

/** A failure that ends the run with exit 1. */
class Stop extends Error {}

/** Moves the checkout and the worktrees folder, and answers the exit code. */
export async function checkoutMove(options: Options, ports: CheckoutMovePorts): Promise<number> {
  const { home, codeRoot } = options
  const { log } = ports
  // The project registry derives a checkout's folder from its repository's name.
  const name = REPO.split(`/`)[1]
  const checkout = { old: `${codeRoot}/${OLD_CHECKOUT_DIR}`, now: `${codeRoot}/${name}` }
  const trees = {
    old: `${codeRoot}/worktrees/${OLD_CHECKOUT_DIR}`,
    now: `${codeRoot}/worktrees/${name}`,
  }
  const recordPath = `${home}/${STATE_DIR}/checkout-move.json`

  const run = (argv: string[]) => runCommand(argv, { spawn: ports.spawn })
  const must = async (argv: string[]) => {
    const result = await run(argv)
    if (!result.success) throw new Stop(`${argv.join(` `)} failed: ${result.stderr.trim()}`)
    return result.stdout
  }
  const kind = async (path: string): Promise<Kind> => {
    const result = await run([`stat`, `-c`, `%F`, `--`, path])
    if (!result.success) return Kind.None
    const type = result.stdout.trim()
    return type === `directory` ? Kind.Dir : type === `symbolic link` ? Kind.Link : Kind.File
  }
  const push = async (title: string, body: string, kind: `--notice` | `--urgent`) => {
    const result = await run([
      `deno`,
      `task`,
      `--config=${home}/apps/${APP_DIR}/deno.jsonc`,
      `engine:push`,
      kind,
      `--title`,
      title,
      body,
    ])
    if (!result.success) log(`push failed: ${result.stderr.trim()}`)
  }

  // 1: plan both pairs; anything but a move, a missing link or a finished move refuses the run.
  const plans = await Promise.all([checkout, trees].map(async (pair) => ({
    ...pair,
    step: moveStep(await kind(pair.old), await kind(pair.now), false),
  })))
  const refused = plans.filter(({ step }) => step === Move.Absent || step === Move.Conflict)
  if (refused.length) {
    for (const { old, now } of refused) {
      log(`refused: ${old} and ${now} do not fit a move; nothing changed`)
    }
    return 1
  }

  const stored = await ports.fs.readText(recordPath)
  let units: string[] = stored === null ? [] : JSON.parse(stored)
  let recorded = stored !== null
  let moving = false
  try {
    if (plans.some(({ step }) => step === Move.Move)) {
      // 2: record the active starters, unless a killed run did, then stop them one by one.
      if (!recorded) {
        const out = await must([
          `systemctl`,
          `--user`,
          `list-units`,
          `--no-legend`,
          `--plain`,
          `--state=active`,
          `${UNIT_PREFIX}-engine-*.timer`,
          engineUnit(`dispatcher`),
          engineUnit(`chat`),
        ])
        units = out.split(`\n`).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean)
        await ports.fs.writeText(recordPath, JSON.stringify(units) + `\n`)
        recorded = true
      }
      for (const unit of units) {
        const result = await run([`systemctl`, `--user`, `stop`, unit])
        if (!result.success && result.code !== NOT_LOADED) {
          throw new Stop(`systemctl --user stop ${unit} failed: ${result.stderr.trim()}`)
        }
      }
      log(`stopped: ${units.join(` `) || `nothing was active`}`)

      // 3: wait until nothing works in an old folder and no update deploys.
      const started = ports.now()
      while (true) {
        const busy: string[] = []
        for (const { old } of plans) {
          // Exact path and children only, so `ringmaster-prototype` never matches. find exits 1
          // on the processes it may not read, so only its output counts.
          const found = await run([
            `find`,
            `/proc`,
            `-mindepth`,
            `2`,
            `-maxdepth`,
            `2`,
            `-name`,
            `cwd`,
            `(`,
            `-lname`,
            old,
            `-o`,
            `-lname`,
            `${old}/*`,
            `)`,
          ])
          busy.push(...found.stdout.split(`\n`).filter(Boolean))
        }
        const update = engineUnit(`update`)
        const state = (await run([`systemctl`, `--user`, `is-active`, update])).stdout.trim()
        if (state === `active` || state === `activating`) busy.push(update)
        if (!busy.length) break
        if (ports.now() - started >= options.runsDeadlineMs) {
          throw new Stop(`still busy after the deadline: ${busy.join(`, `)}`)
        }
        await ports.sleep(POLL_MS)
      }
    }

    // 4: move and link, then repair the worktrees and point origin at the repository.
    moving = true
    for (const { old, now, step } of plans) {
      if (step === Move.Done) continue
      if (step === Move.Move) {
        await must([`mv`, `-T`, `-n`, `--`, old, now])
        if (await kind(now) !== Kind.Dir || await kind(old) !== Kind.None) {
          throw new Stop(`the move of ${old} to ${now} did not land`)
        }
      }
      await must([`ln`, `-sT`, `--`, now, old])
      log(`moved: ${old} is a link to ${now}`)
    }
    const list = await must([`git`, `-C`, checkout.now, `worktree`, `list`, `--porcelain`])
    const prefix = `worktree ${trees.old}/`
    // A worktree whose folder is gone is `prunable`: `repair` fails on it, so it is left out.
    const paths = list.split(`\n\n`).map((block) => block.split(`\n`))
      .filter((lines) =>
        lines[0].startsWith(prefix) && !lines.some((l) => l.startsWith(`prunable`))
      )
      .map(([line]) => `${trees.now}/${line.slice(prefix.length)}`)
    if (paths.length) {
      await must([`git`, `-C`, checkout.now, `worktree`, `repair`, ...paths])
      log(`repaired: ${paths.join(` `)}`)
    }
    const url = `git@github.com:${REPO}.git`
    const origin = (await must([`git`, `-C`, checkout.now, `remote`, `get-url`, `origin`])).trim()
    if (origin !== url) {
      await must([`git`, `-C`, checkout.now, `remote`, `set-url`, `origin`, url])
      log(`origin: ${url}`)
    }

    // 5: start what was stopped.
    if (!recorded) {
      log(`done: nothing was stopped`)
      return 0
    }
    if (units.length) await must([`systemctl`, `--user`, `start`, ...units])
    await ports.fs.remove(recordPath)
    log(`done: started ${units.join(` `) || `nothing`}`)
    await push(
      `issuemill: checkout moved`,
      `The checkout is in ${checkout.now} and its worktrees in ${trees.now}, with links at the ` +
        `old paths. The engine runs again.`,
      `--notice`,
    )
    return 0
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    log(`failed: ${error.message}`)
    if (!moving) {
      if (units.length) await run([`systemctl`, `--user`, `start`, ...units])
      if (recorded) await ports.fs.remove(recordPath)
      await push(
        `issuemill: checkout move stopped`,
        `The checkout move stopped before it moved anything: ${error.message}. The engine runs ` +
          `again. Rerun the move when it is fixed.`,
        `--urgent`,
      )
    } else {
      await push(
        `issuemill: checkout move failed`,
        `The checkout move failed: ${error.message}. The engine stays stopped. Read the journal ` +
          `of ${UNIT_PREFIX}-checkout-move, fix it and rerun the move: it finishes the job.`,
        `--urgent`,
      )
    }
    return 1
  }
}

/** Runs the script on this host; answers the exit code. */
export async function main(): Promise<number> {
  const home = processEnv.get(`HOME`)
  const codeRoot = processEnv.get(`ENGINE_CODE_ROOT`)
  if (!home || !codeRoot) {
    console.error(`Missing environment variable: ${home ? `ENGINE_CODE_ROOT` : `HOME`}`)
    return 1
  }
  return await checkoutMove({
    home,
    codeRoot,
    runsDeadlineMs: 240 * MIN,
  }, {
    fs: runtimeFileSystem,
    now: Date.now,
    sleep: (ms) => delay(ms),
    log: (line) => console.log(line),
  })
}

if (import.meta.main) exitProcess(await main())
