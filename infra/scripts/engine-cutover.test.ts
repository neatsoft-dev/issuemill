/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { FileSystemPort } from "@spy4x/platform/server/ports"
import { type FakeReply, fakeSpawner } from "../../libs/server/engine-runs/testing/fake-spawner.ts"
import {
  cutover,
  type CutoverPorts,
  Kind,
  Move,
  moveStep,
  type Options,
  parseOptions,
  PERMISSIONS,
} from "./engine-cutover.ts"
import { OLD_REPO, REPO } from "../../libs/domain/engine/machine-names.ts"

const H = `/h`
const OLD = `ringmaster-next`
const NEW = `issuemill`
const MIN = 60_000

/** The unit files the deployed folder holds, without the prefix. */
const FILES = [
  `engine-chat.service`,
  `engine-dispatcher.service`,
  `engine-dispatcher-failed.service`,
  `engine-import.service`,
  `engine-import.timer`,
  `engine-review.service`,
  `engine-review.timer`,
  `engine-update.service`,
  `engine-update-failed.service`,
  `engine-update.timer`,
]

/** The units enabled before the cutover, without the prefix; review stays unlinked. */
const ENABLED = [
  `engine-chat.service`,
  `engine-dispatcher.service`,
  `engine-import.timer`,
  `engine-update.timer`,
]

/** Linked, not enabled, before the cutover. */
const LINKED = [
  `engine-dispatcher-failed.service`,
  `engine-import.service`,
  `engine-update.service`,
  `engine-update-failed.service`,
]

type Entry = { dir: true } | { link: string } | { text: string }

interface Unit {
  state: `enabled` | `linked`
  active: boolean
  /** The unit file the link points at; once a deploy removes it, the unit lists as `bad`. */
  path: string
}

/** Where `systemctl --user link` puts its links. */
const UNIT_DIR = `${H}/.config/systemd/user`

/** A fake host: files, the user's systemd units, GitHub and the clone's origin. */
class World {
  now = 0
  entries = new Map<string, Entry>()
  units = new Map<string, Unit>()
  /** Run units and when each stops. */
  runs = new Map<string, number>()
  renamed = false
  origin = `git@github.com:spy4x/ringmaster.git`
  /** The side whose unit files main holds: the update service deploys them. */
  main: string = NEW
  /** Whether a deploy lands at all. */
  deployable = true
  /** Whether a started dispatcher starts a run. */
  startsRun = true
  /** Whether `disable` leaves the link of a `bad` unit behind, as well as exiting 1. */
  disableKeepsBad = false
  calls: string[] = []
  comments: string[] = []
  pushes: string[] = []
  /** When the first folder moved. */
  movedAt: number | null = null

  /** `path` with every symlink among its parents followed, and the last one too when `last`. */
  resolve(path: string, last = false): string {
    const parts = path.split(`/`).filter(Boolean)
    let at = ``
    for (const [i, part] of parts.entries()) {
      at = `${at}/${part}`
      const entry = this.entries.get(at)
      if (entry && `link` in entry && (last || i < parts.length - 1)) {
        return this.resolve(
          `${entry.link}/${parts.slice(i + 1).join(`/`)}`.replace(/\/$/, ``),
          last,
        )
      }
    }
    return at
  }

  kind(path: string): Kind {
    const entry = this.entries.get(this.resolve(path))
    if (!entry) return Kind.None
    return `dir` in entry ? Kind.Dir : `link` in entry ? Kind.Link : Kind.File
  }

  dir(path: string) {
    this.entries.set(path, { dir: true })
  }

  children(dir: string): string[] {
    const real = this.resolve(dir, true)
    return [...this.entries.keys()]
      .filter((key) => key.startsWith(`${real}/`) && !key.slice(real.length + 1).includes(`/`))
      .map((key) => key.slice(real.length + 1))
      .sort()
  }

  /** The deployed folder's unit files: the `side`'s, every other side's gone, as a deploy does. */
  deploy(side: string) {
    const real = this.resolve(`${H}/apps/${OLD}/infra/systemd`, true)
    for (const name of this.children(real)) this.entries.delete(`${real}/${name}`)
    for (const name of FILES) this.entries.set(`${real}/${side}-${name}`, { text: `` })
  }

  /** Whether the unit's file is gone, so systemd lists it as `bad`. */
  bad(name: string): boolean {
    const unit = this.units.get(name)
    return !!unit && this.kind(unit.path) !== Kind.File
  }

  reply(argv: string[]): FakeReply {
    this.calls.push(argv.join(` `))
    const [program, ...args] = argv
    if (program === `stat`) {
      const path = args.at(-1)!
      if (path.startsWith(`${UNIT_DIR}/`)) {
        return this.units.has(path.slice(UNIT_DIR.length + 1))
          ? { stdout: `symbolic link\n` }
          : { code: 1, stderr: `stat: No such file or directory` }
      }
      const kind = this.kind(path)
      if (kind === Kind.None) return { code: 1, stderr: `stat: No such file or directory` }
      const names = { [Kind.Dir]: `directory`, [Kind.Link]: `symbolic link`, [Kind.File]: `file` }
      return { stdout: `${names[kind]}\n` }
    }
    if (program === `mv`) {
      const [from, to] = args.slice(-2).map((p) => this.resolve(p))
      if (this.entries.has(to)) return { code: 1, stderr: `exists` }
      for (const [key, entry] of [...this.entries]) {
        if (key === from || key.startsWith(`${from}/`)) {
          this.entries.delete(key)
          this.entries.set(to + key.slice(from.length), entry)
        }
      }
      this.movedAt ??= this.now
      return {}
    }
    if (program === `ln`) {
      const [target, path] = args.slice(-2)
      this.entries.set(this.resolve(path), { link: target })
      return {}
    }
    if (program === `unlink`) {
      const path = args.at(-1)!
      if (path.startsWith(`${UNIT_DIR}/`)) this.units.delete(path.slice(UNIT_DIR.length + 1))
      else this.entries.delete(this.resolve(path))
      return {}
    }
    if (program === `gh`) return this.gh(args)
    if (program === `git`) {
      if (args.includes(`get-url`)) return { stdout: `${this.origin}\n` }
      this.origin = args.at(-1)!
      return {}
    }
    if (program === `deno`) {
      this.pushes.push(args[args.indexOf(`--title`) + 1])
      return {}
    }
    return this.systemctl(args.slice(1))
  }

  gh(args: string[]): FakeReply {
    // GitHub redirects the old name, so the old slug answers the current name.
    if (args[0] === `repo`) return { stdout: `${this.renamed ? REPO : OLD_REPO}\n` }
    if (args[0] === `api`) {
      this.renamed = args.at(-1) === `name=${NEW}`
      return {}
    }
    this.comments.push(args[args.indexOf(`--body`) + 1])
    return {}
  }

  systemctl([verb, ...rest]: string[]): FakeReply {
    const names = rest.filter((word) => !word.startsWith(`-`))
    const prefix = (pattern: string) => pattern.replace(/\*.*$/, ``)
    if (verb === `list-unit-files`) {
      const start = prefix(names[0])
      const lines = [...this.units].filter(([name]) => name.startsWith(start))
        .map(([name, unit]) => `${name} ${this.bad(name) ? `bad` : unit.state} disabled`)
      for (const name of this.runs.keys()) {
        if (name.startsWith(start)) lines.push(`${name} transient -`)
      }
      return lines.length ? { stdout: lines.join(`\n`) + `\n` } : { code: 1 }
    }
    if (verb === `list-units`) {
      const start = prefix(names[0])
      const active = [...this.units].filter(([, unit]) => unit.active).map(([name]) => name)
      const running = [...this.runs].filter(([, until]) => until > this.now).map(([name]) => name)
      const lines = [...active, ...running].filter((name) => name.startsWith(start))
        .filter((name) => name.endsWith(`.service`))
      return { stdout: lines.map((name) => `${name} loaded active running x\n`).join(``) }
    }
    if (verb === `stop`) {
      for (const name of names) {
        const unit = this.units.get(name)
        // A unit whose file is gone and that runs nothing is not loaded.
        if (!unit || (this.bad(name) && !unit.active)) {
          return { code: 5, stderr: `Failed to stop ${name}: Unit ${name} not loaded.` }
        }
        unit.active = false
      }
      return {}
    }
    if (verb === `start`) {
      for (const name of names) {
        const unit = this.units.get(name)
        if (!unit || this.bad(name)) return { code: 5, stderr: `Unit ${name} not found.` }
        if (name.endsWith(`-engine-update.service`)) {
          if (this.deployable) this.deploy(this.main)
        } else unit.active = true
      }
      return {}
    }
    if (verb === `disable`) {
      // systemd removes the links of a unit whose file is gone, then fails on it.
      const gone = names.filter((name) => !this.units.has(name) || this.bad(name))
      for (const name of names) {
        if (!(this.disableKeepsBad && gone.includes(name))) this.units.delete(name)
      }
      return gone.length ? { code: 1, stderr: `Unit ${gone[0]} does not exist.` } : {}
    }
    if (verb === `link`) {
      for (const path of names) {
        if (this.kind(path) !== Kind.File) return { code: 1, stderr: `no such file` }
        this.units.set(path.split(`/`).at(-1)!, { state: `linked`, active: false, path })
      }
      return {}
    }
    if (verb === `enable`) {
      for (const name of names) {
        const unit = this.units.get(name)
        if (!unit) return { code: 1, stderr: `Unit ${name} not found.` }
        unit.state = `enabled`
        unit.active = true
        if (name.endsWith(`-engine-dispatcher.service`) && this.startsRun) {
          this.runs.set(
            `${name.replace(/-engine-dispatcher\.service$/, ``)}-run-r1.service`,
            this.now + MIN,
          )
        }
      }
      return {}
    }
    if (verb === `is-active`) {
      return {
        stdout: names.map((name) => this.units.get(name)?.active ? `active` : `inactive`)
          .join(`\n`) + `\n`,
      }
    }
    return {}
  }

  ports(): CutoverPorts {
    const { spawn } = fakeSpawner((argv) => this.reply(argv))
    const fs: Pick<FileSystemPort, `readText` | `writeText` | `readDir`> = {
      readText: (path) => {
        const entry = this.entries.get(this.resolve(path, true))
        return Promise.resolve(entry && `text` in entry ? entry.text : null)
      },
      writeText: (path, text) => {
        this.entries.set(this.resolve(path, true), { text })
        return Promise.resolve()
      },
      readDir: (dir) =>
        Promise.resolve(
          this.children(dir).map((name) => ({ name, isDirectory: false, isFile: true })),
        ),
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

  /** Units of `side`, by name without the prefix: `enabled`, `linked`, and which run. */
  unitsOf(side: string) {
    const of = (state: string) =>
      [...this.units].filter(([name, unit]) => name.startsWith(`${side}-`) && unit.state === state)
        .map(([name]) => name.slice(side.length + 1)).sort()
    return { enabled: of(`enabled`), linked: of(`linked`) }
  }

  /** The kind of each folder, old then new. */
  folders(): string[] {
    const names = {
      [Kind.None]: `none`,
      [Kind.Dir]: `dir`,
      [Kind.Link]: `link`,
      [Kind.File]: `file`,
    }
    return [`apps`, `.local/state`, `.local/share`, `.config`].map((root) =>
      `${root}: ${names[this.kind(`${H}/${root}/${OLD}`)]} ${
        names[this.kind(`${H}/${root}/${NEW}`)]
      }`
    )
  }

  /** The calls that change something, without the queries. */
  changes(): string[] {
    return this.calls.filter((call) =>
      !/^stat |^systemctl --user (list-unit-files|list-units|is-active) |^gh repo view |get-url/
        .test(call)
    )
  }
}

/** A host before the cutover: old folders, old units linked and enabled, the old repository. */
function fresh(): World {
  const w = new World()
  for (const root of [`apps`, `.local/state`, `.local/share`, `.config`]) {
    w.dir(`${H}/${root}/${OLD}`)
  }
  w.dir(`${H}/apps/${OLD}/infra/systemd`)
  w.dir(`${H}/.local/share/${OLD}/checkout`)
  w.dir(`${H}/.local/share/${OLD}/checkout/.git`)
  w.entries.set(`${H}/.config/${OLD}/github.env`, { text: `GH_TOKEN=x` })
  w.deploy(OLD)
  const path = (name: string) => `${H}/apps/${OLD}/infra/systemd/${OLD}-${name}`
  for (const name of ENABLED) {
    w.units.set(`${OLD}-${name}`, { state: `enabled`, active: true, path: path(name) })
  }
  for (const name of LINKED) {
    w.units.set(`${OLD}-${name}`, { state: `linked`, active: false, path: path(name) })
  }
  return w
}

const OPTIONS: Options = {
  home: H,
  rollback: false,
  renameRepoBack: false,
  runsDeadlineMs: 240 * MIN,
  deployDeadlineMs: 60 * MIN,
  startDeadlineMs: 30 * MIN,
}
const ROLLBACK: Options = { ...OPTIONS, rollback: true }

/** What a host looks like after a full cutover. */
function expectCutOver(w: World) {
  expect(w.folders()).toEqual([
    `apps: link dir`,
    `.local/state: link dir`,
    `.local/share: link dir`,
    `.config: link dir`,
  ])
  expect(w.unitsOf(OLD)).toEqual({ enabled: [], linked: [] })
  expect(w.unitsOf(NEW).enabled).toEqual(ENABLED)
  // The same files are linked as before; review, never linked, stays unlinked.
  expect(w.unitsOf(NEW).linked).toEqual([...LINKED].sort())
  expect(w.renamed).toBe(true)
  expect(w.origin).toBe(`git@github.com:spy4x/issuemill.git`)
}

Deno.test(`a fresh host is cut over in order: stop, wait for runs, rename, deploy, move, relink, check`, async () => {
  const w = fresh()
  w.runs.set(`${OLD}-run-a.service`, 10 * MIN)
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expectCutOver(w)
  // No folder moved before the last run ended.
  expect(w.movedAt).toBeGreaterThanOrEqual(10 * MIN)
  const at = (pattern: RegExp) => w.calls.findIndex((call) => pattern.test(call))
  const order = [
    /^systemctl --user stop .*ringmaster-next-engine-update\.timer/,
    /^systemctl --user stop .*ringmaster-next-engine-dispatcher\.service/,
    /^gh api -X PATCH repos\/spy4x\/ringmaster -f name=issuemill$/,
    /^systemctl --user start ringmaster-next-engine-update\.service$/,
    /^mv /,
    /^systemctl --user disable /,
    /^systemctl --user link /,
    /^systemctl --user daemon-reload$/,
    /^systemctl --user enable --now /,
    /^gh issue comment 850 -R spy4x\/issuemill /,
  ].map(at)
  expect(order.every((index) => index >= 0)).toBe(true)
  expect(order).toEqual([...order].sort((a, b) => a - b))
  expect(w.comments).toHaveLength(1)
  expect(w.comments[0]).toMatch(/^<!-- agent -->/)
  expect(w.comments[0]).toContain(`issuemill-run-r1`)
  expect(w.comments[0]).not.toContain(`GH_TOKEN`)
  expect(w.pushes).toEqual([])
})

Deno.test(`a second run after a full cutover changes nothing and comments nothing`, async () => {
  const w = fresh()
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  w.calls = []
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expect(w.changes()).toEqual([])
  expect(w.comments).toHaveLength(1)
  expectCutOver(w)
})

Deno.test(`a run killed after the folders moved skips the moves and the rename, then relinks`, async () => {
  // The first run stopped the old engine, renamed, deployed and moved, and was killed then.
  const after = fresh()
  after.renamed = true
  after.origin = `git@github.com:spy4x/issuemill.git`
  for (const name of ENABLED) after.units.get(`${OLD}-${name}`)!.active = false
  after.deploy(NEW)
  for (const root of [`apps`, `.local/state`, `.local/share`, `.config`]) {
    after.calls = []
    after.reply([`mv`, `-T`, `-n`, `--`, `${H}/${root}/${OLD}`, `${H}/${root}/${NEW}`])
    after.reply([`ln`, `-sT`, `--`, `${H}/${root}/${NEW}`, `${H}/${root}/${OLD}`])
  }
  await after.ports().fs.writeText(
    `${H}/.local/state/${OLD}/cutover.json`,
    JSON.stringify({ linked: [...ENABLED, ...LINKED].sort(), enabled: ENABLED }),
  )
  after.calls = []
  after.movedAt = null
  expect(await cutover(OPTIONS, after.ports())).toBe(0)
  expect(after.movedAt).toBeNull()
  expect(after.changes().filter((call) => /^(mv|ln|unlink|gh api) /.test(call))).toEqual([])
  expectCutOver(after)
  expect(after.comments).toHaveLength(1)
})

Deno.test(`a rerun after a kill between the deploy and the relink enables the stored set and keeps it`, async () => {
  // The first run recorded the units, stopped them and deployed, so the old files are gone and
  // every old unit lists as `bad`. The stored set leaves the import timer out, unlike the default.
  const w = fresh()
  const stored = {
    linked: [...ENABLED, ...LINKED].sort(),
    enabled: ENABLED.filter((name) => name !== `engine-import.timer`),
  }
  const path = `${H}/.local/state/${OLD}/cutover.json`
  await w.ports().fs.writeText(path, JSON.stringify(stored) + `\n`)
  for (const name of ENABLED) w.units.get(`${OLD}-${name}`)!.active = false
  w.deploy(NEW)
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expect(w.unitsOf(NEW).enabled).toEqual(stored.enabled)
  expect(JSON.parse((await w.ports().fs.readText(`${H}/.local/state/${NEW}/cutover.json`))!))
    .toEqual(stored)
})

Deno.test(`the old timer deployed main before the cutover: the live host's set is enabled under issuemill`, async () => {
  // The old units still run, but their files are gone, so systemd lists them as `bad`.
  const w = fresh()
  w.deploy(NEW)
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expectCutOver(w)
  expect(w.units.get(`${NEW}-engine-dispatcher.service`)!.active).toBe(true)
  const record = await w.ports().fs.readText(`${H}/.local/state/${NEW}/cutover.json`)
  expect(JSON.parse(record!).enabled).toEqual(ENABLED)
  expect(w.pushes).toEqual([])
})

Deno.test(`a link that disable leaves behind is unlinked by its exact name`, async () => {
  const w = fresh()
  w.disableKeepsBad = true
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expectCutOver(w)
  expect(w.calls).toContain(`unlink -- ${UNIT_DIR}/${OLD}-engine-dispatcher.service`)
})

Deno.test(`runs still active at the deadline: the old dispatcher and chat restart, the update timer stays stopped, a push goes out`, async () => {
  const w = fresh()
  w.runs.set(`${OLD}-run-a.service`, 1e15)
  expect(await cutover(OPTIONS, w.ports())).toBe(1)
  expect(w.now).toBeGreaterThanOrEqual(240 * MIN)
  const active = [...w.units].filter(([, unit]) => unit.active).map(([name]) => name).sort()
  expect(active).toEqual([
    `${OLD}-engine-chat.service`,
    `${OLD}-engine-dispatcher.service`,
    `${OLD}-engine-import.timer`,
  ])
  expect(w.pushes).toEqual([`issuemill: cutover stopped`])
  expect(w.changes().filter((call) => /^(mv|ln|gh api) /.test(call))).toEqual([])
  expect(w.folders()[0]).toBe(`apps: dir none`)
})

Deno.test(`a deploy that never brings the new unit files restarts the old engine and fails`, async () => {
  const w = fresh()
  w.deployable = false
  expect(await cutover(OPTIONS, w.ports())).toBe(1)
  expect(w.unitsOf(OLD).enabled).toEqual(ENABLED)
  expect(w.units.get(`${OLD}-engine-dispatcher.service`)!.active).toBe(true)
  expect(w.units.get(`${OLD}-engine-update.timer`)!.active).toBe(false)
  expect(w.pushes).toEqual([`issuemill: cutover stopped`])
  expect(w.folders()[0]).toBe(`apps: dir none`)
})

Deno.test(`a target folder that exists beside a real old one refuses and changes nothing`, async () => {
  const w = fresh()
  w.dir(`${H}/.local/state/${NEW}`)
  expect(await cutover(OPTIONS, w.ports())).toBe(1)
  expect(w.changes()).toEqual([])
  expect(w.unitsOf(OLD).enabled).toEqual(ENABLED)
  expect(w.folders()[1]).toBe(`.local/state: dir dir`)
})

Deno.test(`a repository renamed already is not renamed again; the rest of the cutover runs`, async () => {
  const w = fresh()
  w.renamed = true
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  expect(w.calls.filter((call) => call.startsWith(`gh api`))).toEqual([])
  expectCutOver(w)
})

Deno.test(`the rollback after a cutover brings back the old units, folders and enabled set`, async () => {
  const w = fresh()
  expect(await cutover(OPTIONS, w.ports())).toBe(0)
  // Main reverted: a deploy brings the old unit files back.
  w.main = OLD
  w.comments = []
  expect(await cutover(ROLLBACK, w.ports())).toBe(0)
  expect(w.folders()).toEqual([
    `apps: dir none`,
    `.local/state: dir none`,
    `.local/share: dir none`,
    `.config: dir none`,
  ])
  expect(w.unitsOf(NEW)).toEqual({ enabled: [], linked: [] })
  expect(w.unitsOf(OLD).enabled).toEqual(ENABLED)
  expect(w.units.get(`${OLD}-engine-dispatcher.service`)!.active).toBe(true)
  expect(w.entries.get(`${H}/.config/${OLD}/github.env`)).toEqual({ text: `GH_TOKEN=x` })
  // The repository keeps its new name unless asked, and the clone's origin follows it.
  expect(w.renamed).toBe(true)
  expect(w.origin).toBe(`git@github.com:spy4x/issuemill.git`)
  expect(w.comments).toHaveLength(1)
})

Deno.test(`the rollback renames the repository back only when asked`, async () => {
  const w = fresh()
  await cutover(OPTIONS, w.ports())
  w.main = OLD
  expect(await cutover({ ...ROLLBACK, renameRepoBack: true }, w.ports())).toBe(0)
  expect(w.renamed).toBe(false)
  expect(w.calls).toContain(`gh api -X PATCH repos/spy4x/issuemill -f name=ringmaster`)
  expect(w.origin).toBe(`git@github.com:spy4x/ringmaster.git`)
})

Deno.test(`the rollback on a host never cut over changes nothing`, async () => {
  const w = fresh()
  expect(await cutover(ROLLBACK, w.ports())).toBe(0)
  expect(w.changes()).toEqual([])
  expect(w.comments).toEqual([])
})

Deno.test(`a move goes forward only from a real old folder to none, and back only onto a link or none`, () => {
  const { Dir, Link, None, File } = Kind
  const cases: [Kind, Kind, boolean, Move][] = [
    [Dir, None, false, Move.Move],
    [None, Dir, false, Move.Link],
    [Link, Dir, false, Move.Done],
    [None, None, false, Move.Absent],
    [Dir, Dir, false, Move.Conflict],
    [Link, None, false, Move.Conflict],
    [File, None, false, Move.Conflict],
    [Link, Dir, true, Move.Move],
    [None, Dir, true, Move.Move],
    [Dir, None, true, Move.Done],
    [None, None, true, Move.Absent],
    [Dir, Dir, true, Move.Conflict],
    [Dir, Link, true, Move.Conflict],
  ]
  for (const [old, now, rollback, want] of cases) {
    expect({ old, now, rollback, step: moveStep(old, now, rollback) })
      .toEqual({ old, now, rollback, step: want })
  }
})

Deno.test(`the options take the rollback, the repository flag and deadlines in minutes`, () => {
  expect(parseOptions([], H)).toEqual(OPTIONS)
  expect(parseOptions([`--rollback`, `--rename-repo-back`, `--runs-deadline-min`, `5`], H))
    .toEqual({ ...ROLLBACK, renameRepoBack: true, runsDeadlineMs: 5 * MIN })
  expect(parseOptions([`--rename-repo-back`], H)).toMatch(/only with --rollback/)
  expect(parseOptions([`--runs-deadline-min`, `x`], H)).toMatch(/minutes/)
  expect(parseOptions([`--what`], H)).toMatch(/unknown/)
  expect(parseOptions([], undefined)).toMatch(/HOME/)
})

Deno.test(`the engine:cutover task reads and writes only the folders it moves`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:cutover`].command.split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([...PERMISSIONS])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-cutover.ts`)
})
