import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { type FakeReply, fakeSpawner } from "../../libs/server/engine-runs/testing/fake-spawner.ts"
import {
  checkoutMove,
  type CheckoutMovePorts,
  type Options,
  PERMISSIONS,
} from "./engine-checkout-move.ts"

const H = `/h`
const ROOT = `${H}/sync/code`
const OLD_MAIN = `${ROOT}/ringmaster`
const NEW_MAIN = `${ROOT}/issuemill`
const OLD_TREES = `${ROOT}/worktrees/ringmaster`
const NEW_TREES = `${ROOT}/worktrees/issuemill`
const RECORD = `${H}/.local/state/issuemill/checkout-move.json`
const MIN = 60_000
const OPTIONS: Options = { home: H, codeRoot: ROOT, runsDeadlineMs: 240 * MIN }

/** The starters active on the live host: the dispatcher, the chat starter and six timers. */
const STARTERS = [
  `issuemill-engine-chat.service`,
  `issuemill-engine-direction-review.timer`,
  `issuemill-engine-dispatcher.service`,
  `issuemill-engine-import.timer`,
  `issuemill-engine-mirror.timer`,
  `issuemill-engine-report.timer`,
  `issuemill-engine-retro.timer`,
  `issuemill-engine-update.timer`,
]

/** `stat -c %F`'s word for each kind of path. */
type Kind = `directory` | `symbolic link` | `regular file`

/** A fake host: the two folder pairs, the user's units, processes, git and the pushes. */
class World {
  now = 0
  paths = new Map<string, Kind>()
  /** Every unit by name, and whether it is active. */
  units = new Map<string, boolean>()
  /** Processes by working folder, and when each ends. */
  procs: { cwd: string; until: number }[] = []
  /** When the engine update ends; it is `activating` until then. */
  updateUntil = 0
  worktrees = [
    OLD_MAIN,
    `${OLD_TREES}/feat/a`,
    `${OLD_TREES}/fix/b`,
    `${ROOT}/worktrees/ringmaster-prototype/feat/c`,
  ]
  /** Worktrees whose folder is gone, listed with a `prunable` line. */
  prunable: string[] = []
  repaired: string[][] = []
  origin = `git@github.com:spy4x/ringmaster.git`
  files = new Map<string, string>()
  calls: string[] = []
  pushes: string[] = []
  /** When the first folder moved. */
  movedAt: number | null = null

  constructor() {
    this.paths.set(OLD_MAIN, `directory`)
    this.paths.set(OLD_TREES, `directory`)
    for (const name of STARTERS) this.units.set(name, true)
    this.units.set(`issuemill-engine-review.timer`, false)
    this.units.set(`issuemill-engine-import.service`, true)
    this.units.set(`issuemill-engine-update.service`, false)
  }

  reply(argv: string[]): FakeReply {
    this.calls.push(argv.join(` `))
    const [program, ...args] = argv
    if (program === `stat`) {
      const kind = this.paths.get(args.at(-1)!)
      return kind ? { stdout: `${kind}\n` } : { code: 1, stderr: `stat: No such file` }
    }
    if (program === `mv`) {
      const [from, to] = args.slice(-2)
      if (this.paths.has(to)) return {}
      this.paths.set(to, this.paths.get(from)!)
      this.paths.delete(from)
      this.movedAt ??= this.now
      return {}
    }
    if (program === `ln`) {
      this.paths.set(args.at(-1)!, `symbolic link`)
      return {}
    }
    if (program === `find`) return this.find(args)
    if (program === `git`) return this.git(args.slice(2))
    if (program === `deno`) {
      const title = args[args.indexOf(`--title`) + 1]
      this.pushes.push(`${args[args.indexOf(`engine:push`) + 1]} ${title}`)
      return {}
    }
    return this.systemctl(args.slice(1))
  }

  /** The processes alive now whose folder matches a `-lname` pattern, as find matches them. */
  find(args: string[]): FakeReply {
    const patterns = args.flatMap((word, i) => args[i - 1] === `-lname` ? [word] : [])
    // find's `*` matches any text, `/` included.
    const match = (cwd: string, pattern: string) =>
      new RegExp(`^${pattern.split(`*`).map(RegExp.escape).join(`.*`)}$`).test(cwd)
    const lines = this.procs.flatMap(({ cwd, until }, i) =>
      until > this.now && patterns.some((pattern) => match(cwd, pattern)) ? [`/proc/${i}/cwd`] : []
    )
    // find exits 1 on the processes of other users it may not read.
    return {
      code: 1,
      stdout: lines.map((line) => `${line}\n`).join(``),
      stderr: `Permission denied`,
    }
  }

  git(args: string[]): FakeReply {
    if (args[0] === `worktree` && args[1] === `list`) {
      return {
        stdout: this.worktrees.map((path) =>
          `worktree ${path}\nHEAD 0\n${
            this.prunable.includes(path)
              ? `prunable gitdir file points to non-existent location\n`
              : ``
          }\n`
        ).join(``),
      }
    }
    if (args[0] === `worktree`) {
      const paths = args.slice(2)
      this.repaired.push(paths)
      this.worktrees = this.worktrees.map((path) =>
        paths.includes(path.replace(OLD_TREES, NEW_TREES))
          ? path.replace(OLD_TREES, NEW_TREES)
          : path
      )
      return {}
    }
    if (args[1] === `get-url`) return { stdout: `${this.origin}\n` }
    this.origin = args.at(-1)!
    return {}
  }

  systemctl([verb, ...rest]: string[]): FakeReply {
    const names = rest.filter((word) => !word.startsWith(`-`))
    if (verb === `list-units`) {
      const globs = names.map((glob) =>
        new RegExp(`^${glob.replaceAll(`.`, `\\.`).replace(`*`, `.*`)}$`)
      )
      const lines = [...this.units].filter(([name, active]) =>
        active && globs.some((glob) => glob.test(name))
      ).map(([name]) => `${name} loaded active running x\n`)
      return { stdout: lines.join(``) }
    }
    if (verb === `is-active`) {
      return this.now < this.updateUntil
        ? { stdout: `activating\n` }
        : { code: 3, stdout: `inactive\n` }
    }
    for (const name of names) this.units.set(name, verb === `start`)
    return {}
  }

  ports(): CheckoutMovePorts {
    const { spawn } = fakeSpawner((argv) => this.reply(argv))
    const fs: Pick<FileSystemPort, `readText` | `writeText` | `remove`> = {
      readText: (path) => Promise.resolve(this.files.get(path) ?? null),
      writeText: (path, text) => {
        this.files.set(path, text)
        return Promise.resolve()
      },
      remove: (path) => {
        this.files.delete(path)
        return Promise.resolve()
      },
    }
    return {
      spawn,
      fs,
      now: () => this.now,
      sleep: (ms) => {
        this.now += ms
        return Promise.resolve()
      },
      log: () => {},
    }
  }

  /** The active units. */
  active(): string[] {
    return [...this.units].filter(([, active]) => active).map(([name]) => name).sort()
  }

  /** The calls that change something, without the queries. */
  changes(): string[] {
    return this.calls.filter((call) =>
      !/^(stat|find|deno) |^systemctl --user (list-units|is-active) |worktree list|get-url/
        .test(call)
    )
  }
}

/** A host after the move: both old paths are links to the new folders. */
function moved(w: World) {
  for (const [old, now] of [[OLD_MAIN, NEW_MAIN], [OLD_TREES, NEW_TREES]]) {
    w.paths.set(now, `directory`)
    w.paths.set(old, `symbolic link`)
  }
}

/** Refuses with exit 1, changes nothing and stops no unit. */
async function expectRefused(w: World) {
  const before = new Map(w.paths)
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(1)
  expect(w.changes()).toEqual([])
  expect(w.paths).toEqual(before)
  expect(w.files.size).toBe(0)
}

Deno.test(`a fresh host stops the starters, waits, moves both folders, links, repairs and restarts`, async () => {
  const w = new World()
  w.procs.push({ cwd: `${OLD_TREES}/feat/a/apps`, until: 10 * MIN })
  w.updateUntil = 20 * MIN
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.movedAt).toBeGreaterThanOrEqual(20 * MIN)
  expect(Object.fromEntries(w.paths)).toEqual({
    [OLD_MAIN]: `symbolic link`,
    [NEW_MAIN]: `directory`,
    [OLD_TREES]: `symbolic link`,
    [NEW_TREES]: `directory`,
  })
  expect(w.calls).toContain(`mv -T -n -- ${OLD_MAIN} ${NEW_MAIN}`)
  expect(w.calls).toContain(`ln -sT -- ${NEW_TREES} ${OLD_TREES}`)
  expect(w.origin).toBe(`git@github.com:spy4x/issuemill.git`)
  expect(w.active()).toEqual([...STARTERS, `issuemill-engine-import.service`].sort())
  expect(w.files.has(RECORD)).toBe(false)
  expect(w.pushes).toEqual([`--notice issuemill: checkout moved`])
  // Every starter was stopped, one by one, before the first move.
  const firstMove = w.calls.findIndex((call) => call.startsWith(`mv `))
  for (const name of STARTERS) {
    const stop = w.calls.indexOf(`systemctl --user stop ${name}`)
    expect(stop).toBeGreaterThanOrEqual(0)
    expect(stop).toBeLessThan(firstMove)
  }
  // The running engine job is not a starter: it is waited on by its folder, never stopped.
  expect(w.calls).not.toContain(`systemctl --user stop issuemill-engine-import.service`)
})

Deno.test(`old directory and new absent: the folder moves and its old path becomes a link`, async () => {
  const w = new World()
  moved(w)
  w.paths.delete(NEW_TREES)
  w.paths.set(OLD_TREES, `directory`)
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.calls.filter((call) => call.startsWith(`mv `))).toEqual([
    `mv -T -n -- ${OLD_TREES} ${NEW_TREES}`,
  ])
  expect(w.paths.get(OLD_TREES)).toBe(`symbolic link`)
  expect(w.paths.get(NEW_TREES)).toBe(`directory`)
})

Deno.test(`old link and new directory on both pairs: nothing stops, only repair and origin run`, async () => {
  const w = new World()
  moved(w)
  w.origin = `git@github.com:spy4x/issuemill.git`
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.changes()).toEqual([
    `git -C ${NEW_MAIN} worktree repair ${NEW_TREES}/feat/a ${NEW_TREES}/fix/b`,
  ])
  w.calls = []
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.changes()).toEqual([])
  expect(w.pushes).toEqual([])
})

Deno.test(`old absent and new directory: only the link is made, nothing stops`, async () => {
  const w = new World()
  moved(w)
  w.paths.delete(OLD_MAIN)
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.paths.get(OLD_MAIN)).toBe(`symbolic link`)
  expect(w.calls).toContain(`ln -sT -- ${NEW_MAIN} ${OLD_MAIN}`)
  expect(w.calls.filter((call) => / stop |^mv /.test(call))).toEqual([])
})

Deno.test(`old directory and new directory or file: refused before any unit stops`, async () => {
  for (const kind of [`directory`, `regular file`] as const) {
    const w = new World()
    w.paths.set(NEW_MAIN, kind)
    await expectRefused(w)
  }
})

Deno.test(`old and new both absent: refused before any unit stops`, async () => {
  const w = new World()
  w.paths.delete(OLD_MAIN)
  await expectRefused(w)
})

Deno.test(`old link and new absent: refused before any unit stops`, async () => {
  const w = new World()
  w.paths.set(OLD_MAIN, `symbolic link`)
  await expectRefused(w)
})

Deno.test(`old file: refused whatever the new path is`, async () => {
  for (const kind of [undefined, `directory`, `symbolic link`, `regular file`] as const) {
    const w = new World()
    w.paths.set(OLD_TREES, `regular file`)
    if (kind) w.paths.set(NEW_TREES, kind)
    await expectRefused(w)
  }
})

Deno.test(`a rerun after a kill between the move and the link links, restarts the stored units and pushes`, async () => {
  const w = new World()
  moved(w)
  w.paths.delete(OLD_TREES)
  const stored = [`issuemill-engine-dispatcher.service`, `issuemill-engine-retro.timer`]
  for (const name of STARTERS) w.units.set(name, false)
  w.files.set(RECORD, JSON.stringify(stored))
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.paths.get(OLD_TREES)).toBe(`symbolic link`)
  expect(w.calls.filter((call) => call.startsWith(`mv `))).toEqual([])
  expect(w.active()).toEqual([...stored, `issuemill-engine-import.service`].sort())
  expect(w.files.has(RECORD)).toBe(false)
  expect(w.pushes).toEqual([`--notice issuemill: checkout moved`])
})

Deno.test(`a stored record is reused: its units stop and start, not the ones active now`, async () => {
  const w = new World()
  const stored = [`issuemill-engine-dispatcher.service`, `issuemill-engine-update.timer`]
  w.files.set(RECORD, JSON.stringify(stored))
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  const touched = w.changes().filter((call) => / (stop|start) /.test(call))
  expect(touched).toEqual([
    `systemctl --user stop ${stored[0]}`,
    `systemctl --user stop ${stored[1]}`,
    `systemctl --user start ${stored.join(` `)}`,
  ])
})

Deno.test(`a failure during the move sends an urgent push`, async () => {
  const w = new World()
  const reply = w.reply.bind(w)
  w.reply = (argv) => argv[0] === `mv` ? { code: 1, stderr: `move failed` } : reply(argv)
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(1)
  expect(w.pushes).toEqual([`--urgent issuemill: checkout move failed`])
})

Deno.test(`the wait deadline starts the stopped units again, moves nothing and pushes urgently`, async () => {
  const w = new World()
  w.procs.push({ cwd: OLD_MAIN, until: 300 * MIN })
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(1)
  expect(w.now).toBeGreaterThanOrEqual(240 * MIN)
  expect(w.movedAt).toBeNull()
  expect(w.paths.get(OLD_MAIN)).toBe(`directory`)
  expect(w.active()).toEqual([...STARTERS, `issuemill-engine-import.service`].sort())
  expect(w.files.has(RECORD)).toBe(false)
  expect(w.pushes).toEqual([`--urgent issuemill: checkout move stopped`])
})

Deno.test(`a process in worktrees/ringmaster-prototype does not hold the move`, async () => {
  const w = new World()
  w.procs.push({ cwd: `${ROOT}/worktrees/ringmaster-prototype/feat/c`, until: 300 * MIN })
  w.procs.push({ cwd: `${ROOT}/ringmaster-prototype`, until: 300 * MIN })
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.movedAt).toBe(0)
})

Deno.test(`repair gets only the worktrees under the old worktrees folder, mapped to the new one`, async () => {
  const w = new World()
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.repaired).toEqual([[`${NEW_TREES}/feat/a`, `${NEW_TREES}/fix/b`]])
})

Deno.test(`a worktree whose folder is gone is left out of the repair`, async () => {
  const w = new World()
  w.prunable.push(`${OLD_TREES}/fix/b`)
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.repaired).toEqual([[`${NEW_TREES}/feat/a`]])
})

Deno.test(`origin is set only when it differs from the repository's SSH URL`, async () => {
  const w = new World()
  expect(await checkoutMove(OPTIONS, w.ports())).toBe(0)
  expect(w.calls).toContain(
    `git -C ${NEW_MAIN} remote set-url origin git@github.com:spy4x/issuemill.git`,
  )
  const done = new World()
  done.origin = `git@github.com:spy4x/issuemill.git`
  expect(await checkoutMove(OPTIONS, done.ports())).toBe(0)
  expect(done.calls.filter((call) => call.includes(`set-url`))).toEqual([])
})

Deno.test(`the engine:checkout-move task gets only the state folder and the programs it runs`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:checkout-move`].command.split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([...PERMISSIONS])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-checkout-move.ts`)
})
