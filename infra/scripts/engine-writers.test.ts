import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fakeSpawner } from "../../libs/server/engine-runs/testing/fake-spawner.ts"
import {
  engineWriters,
  type HeldWritersFile,
  releaseHeldWritersFromFile,
} from "./engine-writers.ts"

const DISPATCHER = `issuemill-engine-dispatcher.service`
const CHAT = `issuemill-engine-chat.service`
const UPDATE_UNIT = `issuemill-engine-update.service`
const MIRROR_TIMER = `issuemill-engine-mirror.timer`
const UPDATE_TIMER = `issuemill-engine-update.timer`
const MIRROR = `issuemill-engine-mirror.service`
const RUN_A = `issuemill-run-a.service`
const RUN_B = `issuemill-run-b.service`
const LINKED = `/app/infra/systemd/${DISPATCHER}`

/** A live engine: two timers, one of them off, the dispatcher, the chat starter and two runs. */
const LIVE = {
  [MIRROR_TIMER]: `active`,
  [UPDATE_TIMER]: `inactive`,
  [DISPATCHER]: `active`,
  [CHAT]: `active`,
  [RUN_A]: `active`,
  [RUN_B]: `active`,
}

interface World {
  units?: Record<string, string>
  /** The units that are frozen, shared by worlds that play one systemd. */
  frozen?: Set<string>
  /** What the unit link resolves to; `null` when there is no link to resolve. */
  link?: string | null
  /** The state systemd gives the dispatcher when asked; not loaded unless set. */
  loadState?: string
  /** The unit `whoami` prints; `null` when it fails. */
  whoami?: string | null
  env?: Record<string, string>
  /** `<verb> <unit>` commands that fail. */
  broken?: string[]
  /** Changes the units or interrupts, on each poll. */
  onSleep?: (units: Record<string, string>, poll: number) => void
  /** Changes the units just before a freeze. */
  onFreeze?: (units: Record<string, string>, unit: string) => void
  interrupted?: () => boolean
  heldFile?: HeldWritersFile
}

/** A user systemd that knows the units given, and what was asked of it. */
function world(options: World = {}) {
  const units: Record<string, string> = { ...(options.units ?? LIVE) }
  const frozen = options.frozen ?? new Set<string>()
  const done: string[] = []
  const logs: string[] = []
  const read: string[] = []
  let clock = 0
  let polls = 0
  const { spawn } = fakeSpawner(([program, ...args]) => {
    if (program === `readlink`) {
      const path = args.at(-1)!
      read.push(path)
      if (!path.startsWith(`/`)) return { stdout: `/app/${path}\n` }
      if (options.link === null) return { code: 1 }
      return { stdout: `${options.link ?? LINKED}\n` }
    }
    const [, verb, ...rest] = args
    const line = `${verb} ${rest.at(-1)}`
    if (verb === `whoami`) {
      return options.whoami === null ? { code: 1 } : { stdout: `${options.whoami ?? `a.scope`}\n` }
    }
    if (options.broken?.includes(verb) || options.broken?.includes(line)) {
      if (verb !== `list-units`) done.push(line)
      return { code: 1, stderr: `no bus` }
    }
    if (verb === `show`) {
      const freezer = frozen.has(rest.at(-1)!) ? `frozen` : `running`
      const asked = rest.includes(`--property=FreezerState`)
      return { stdout: `${asked ? freezer : options.loadState ?? `not-found`}\n` }
    }
    if (verb === `list-units`) {
      const states = rest.find((arg) => arg.startsWith(`--state=`))!.slice(8).split(`,`)
      const patterns = rest.filter((arg) => !arg.startsWith(`--`))
        .map((arg) => new RegExp(`^${arg.replaceAll(`.`, `\\.`).replaceAll(`*`, `.*`)}$`))
      const lines = Object.entries(units)
        .filter(([name, state]) => states.includes(state) && patterns.some((p) => p.test(name)))
        .map(([name, state]) => `${name} loaded ${state} running Some unit`)
      return { stdout: lines.join(`\n`) }
    }
    const unit = rest.at(-1)!
    if (verb === `freeze`) options.onFreeze?.(units, unit)
    done.push(line)
    if (verb === `stop`) units[unit] = `inactive`
    if (verb === `start`) units[unit] = `active`
    // systemd 262 freezes an active unit only.
    if (verb === `freeze` && units[unit] !== `active`) {
      return { code: 1, stderr: `Unit is not active` }
    }
    if (verb === `freeze`) frozen.add(unit)
    if (verb === `thaw`) frozen.delete(unit)
    return {}
  })
  const writers = engineWriters({
    env: (name) => (options.env ?? { HOME: `/home/o` })[name],
    sleep: (ms) => {
      clock += ms
      options.onSleep?.(units, ++polls)
      return Promise.resolve()
    },
    interrupted: options.interrupted ?? (() => false),
    now: () => clock,
    log: (message) => logs.push(message),
    spawn,
    heldFile: options.heldFile,
  })
  return { writers, units, done, logs, read, polls: () => polls, clock: () => clock }
}

/** Everything done by a hold and a release. */
async function roundTrip(options: World) {
  const w = world(options)
  await w.writers.holdWriters()
  await w.writers.releaseWriters()
  return w
}

Deno.test(`a hold stops timers, then dispatcher and chat, then freezes runs; release undoes it`, async () => {
  const w = world()
  await w.writers.holdWriters()
  expect(w.done).toEqual([
    `stop ${MIRROR_TIMER}`,
    `stop ${DISPATCHER}`,
    `stop ${CHAT}`,
    `freeze ${RUN_A}`,
    `freeze ${RUN_B}`,
  ])
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toEqual([
    `thaw ${RUN_A}`,
    `thaw ${RUN_B}`,
    `start ${DISPATCHER}`,
    `start ${CHAT}`,
    `start ${MIRROR_TIMER}`,
  ])
})

Deno.test(`a timer and a service that were off stay off after the release`, async () => {
  const w = await roundTrip({ units: { ...LIVE, [CHAT]: `inactive` } })
  expect(w.done).toContain(`start ${MIRROR_TIMER}`)
  expect(w.done.filter((line) => line.endsWith(UPDATE_TIMER) || line.endsWith(CHAT))).toEqual([])
})

Deno.test(`a dispatcher waiting to restart is stopped and started again`, async () => {
  const w = await roundTrip({ units: { [DISPATCHER]: `activating` } })
  expect(w.done).toEqual([`stop ${DISPATCHER}`, `start ${DISPATCHER}`])
})

Deno.test(`an engine with nothing active is left as it is`, async () => {
  const w = await roundTrip({ units: { [UPDATE_TIMER]: `inactive` } })
  expect(w.read).toHaveLength(2)
  expect(w.done).toEqual([])
})

Deno.test(`a folder the engine is not linked from touches no unit`, async () => {
  for (const link of [`/other/infra/systemd/${DISPATCHER}`, null]) {
    const w = world({ link, whoami: RUN_A })
    expect(await w.writers.writersRefusal()).toBeUndefined()
    await w.writers.holdWriters()
    await w.writers.releaseWriters()
    expect({ link, done: w.done }).toEqual({ link, done: [] })
  }
})

Deno.test(`a link that cannot be read while systemd knows the dispatcher is an error`, async () => {
  const { writers, done } = world({ link: null, loadState: `loaded` })
  await expect(writers.writersRefusal()).rejects.toThrow(DISPATCHER)
  await expect(writers.holdWriters()).rejects.toThrow(DISPATCHER)
  expect(done).toEqual([])
})

Deno.test(`the unit link is read from XDG_CONFIG_HOME, else from HOME's .config`, async () => {
  for (
    const [env, dir] of [
      [{ HOME: `/home/o` }, `/home/o/.config`],
      [{ HOME: `/home/o`, XDG_CONFIG_HOME: `/cfg` }, `/cfg`],
    ] as const
  ) {
    const w = world({ env })
    await w.writers.writersRefusal()
    expect(w.read).toContain(`${dir}/systemd/user/${DISPATCHER}`)
  }
})

Deno.test(`a shell inside one of the engine's units is refused`, async () => {
  const refusal = await world({ whoami: RUN_A }).writers.writersRefusal()
  expect(refusal).toContain(RUN_A)
  expect(refusal).toContain(`Nothing was changed`)
  expect(refusal).toContain(`freeze itself`)
})

Deno.test(`a shell in another unit, or in none, is not refused`, async () => {
  for (const whoami of [`session-3.scope`, `app-kitty.scope`, null]) {
    expect(await world({ whoami }).writers.writersRefusal()).toBeUndefined()
  }
})

Deno.test(`a job that ends during the wait is waited for, then the runs are frozen`, async () => {
  const w = world({
    units: { ...LIVE, [MIRROR]: `activating` },
    onSleep: (units, poll) => {
      if (poll === 2) units[MIRROR] = `inactive`
    },
  })
  await w.writers.holdWriters()
  expect(w.polls()).toBe(2)
  expect(w.done).toContain(`freeze ${RUN_A}`)
  expect(w.done.filter((line) => line.endsWith(MIRROR))).toEqual([])
})

Deno.test(`a job that outlasts 15 minutes fails the hold by name, with no run frozen`, async () => {
  const w = world({ units: { ...LIVE, [MIRROR]: `activating` } })
  await expect(w.writers.holdWriters()).rejects.toThrow(MIRROR)
  expect(w.clock()).toBe(15 * 60_000)
  expect(w.done.filter((line) => line.startsWith(`freeze`))).toEqual([])
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toEqual([`start ${DISPATCHER}`, `start ${CHAT}`, `start ${MIRROR_TIMER}`])
})

Deno.test(`an interruption during the wait ends it at once, with no run frozen`, async () => {
  let interrupted = false
  const w = world({
    units: { ...LIVE, [MIRROR]: `activating` },
    onSleep: () => interrupted = true,
    interrupted: () => interrupted,
  })
  await expect(w.writers.holdWriters()).rejects.toThrow(`Interrupted`)
  expect(w.polls()).toBe(1)
  expect(w.done.filter((line) => line.startsWith(`freeze`))).toEqual([])
})

Deno.test(`a run that ends before its freeze is no error and is not thawed`, async () => {
  const w = await roundTrip({
    onFreeze: (units, unit) => {
      if (unit === RUN_A) units[unit] = `inactive`
    },
  })
  expect(w.done).toContain(`thaw ${RUN_B}`)
  expect(w.done).not.toContain(`thaw ${RUN_A}`)
})

Deno.test(`a run that starts while the others are frozen is frozen too`, async () => {
  const w = world({
    units: { [RUN_A]: `active` },
    onFreeze: (units) => units[RUN_B] = `active`,
  })
  await w.writers.holdWriters()
  expect(w.done).toEqual([`freeze ${RUN_A}`, `freeze ${RUN_B}`])
})

Deno.test(`a run frozen by another hold stays frozen after the release`, async () => {
  const frozen = new Set<string>()
  const units = { [RUN_A]: `active` }
  const first = world({ units, frozen })
  await first.writers.holdWriters()
  const second = await roundTrip({ units: { ...units, [RUN_B]: `active` }, frozen })
  expect(second.done).toEqual([`freeze ${RUN_B}`, `thaw ${RUN_B}`])
  expect([...frozen]).toEqual([RUN_A])
  await first.writers.releaseWriters()
  expect([...frozen]).toEqual([])
})

Deno.test(`a run started by one that ends before its freeze is frozen too`, async () => {
  const w = world({
    units: { [RUN_A]: `active` },
    onFreeze: (units, unit) => {
      if (unit !== RUN_A) return
      units[RUN_A] = `inactive`
      units[RUN_B] = `active`
    },
  })
  await w.writers.holdWriters()
  expect(w.done).toEqual([`freeze ${RUN_A}`, `freeze ${RUN_B}`])
})

Deno.test(`a run that is ending is waited for, one that is starting is frozen once it runs`, async () => {
  const w = world({
    units: { [RUN_A]: `deactivating`, [RUN_B]: `activating` },
    onSleep: (units) => {
      units[RUN_A] = `inactive`
      units[RUN_B] = `active`
    },
  })
  await w.writers.holdWriters()
  expect(w.polls()).toBe(1)
  expect(w.done).toEqual([`freeze ${RUN_A}`, `freeze ${RUN_B}`, `freeze ${RUN_B}`])
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toEqual([`thaw ${RUN_B}`])
})

Deno.test(`a freeze that fails for a live run fails the hold, and the release thaws the others`, async () => {
  const w = world({ broken: [`freeze ${RUN_B}`] })
  await expect(w.writers.holdWriters()).rejects.toThrow(`freeze ${RUN_B} failed: no bus`)
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toContain(`thaw ${RUN_A}`)
  expect(w.done).toContain(`start ${MIRROR_TIMER}`)
})

Deno.test(`a systemctl that fails on the engine host is an error, never "no writers"`, async () => {
  for (const broken of [`list-units`, `stop`]) {
    const w = world({ broken: [broken] })
    await expect(w.writers.holdWriters()).rejects.toThrow(`no bus`)
  }
})

Deno.test(`a timer whose stop failed is started again`, async () => {
  const w = world({ broken: [`stop ${MIRROR_TIMER}`] })
  await expect(w.writers.holdWriters()).rejects.toThrow(`no bus`)
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toEqual([`start ${MIRROR_TIMER}`])
})

Deno.test(`a release goes on past each failure, logs the command to run and does not throw`, async () => {
  const w = world({ broken: [`thaw ${RUN_A}`, `start ${DISPATCHER}`] })
  await w.writers.holdWriters()
  w.done.length = 0
  await w.writers.releaseWriters()
  expect(w.done).toEqual([
    `thaw ${RUN_A}`,
    `thaw ${RUN_B}`,
    `start ${DISPATCHER}`,
    `start ${CHAT}`,
    `start ${MIRROR_TIMER}`,
  ])
  const logged = w.logs.join(`\n`)
  expect(logged).toContain(`systemctl --user thaw ${RUN_A}`)
  expect(logged).toContain(`systemctl --user start ${DISPATCHER}`)
})

Deno.test(`the db:upgrade task may run only the engine, systemctl and readlink`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`db:upgrade`].command.split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([
    `-R=./infra,./.volumes,./.db-upgrade`,
    `-W=./.db-upgrade`,
    `-E=HOME,XDG_CONFIG_HOME`,
    `--allow-run=docker,podman,systemctl,readlink`,
  ])
})

Deno.test(`the engine update unit is allowed by writersRefusal and excluded from jobs only when it is the caller`, async () => {
  // Caller is issuemill-engine-update.service: allowed by writersRefusal, and excluded from jobs().
  const fromUpdate = world({
    whoami: UPDATE_UNIT,
    units: { ...LIVE, [UPDATE_UNIT]: `activating` },
  })
  expect(await fromUpdate.writers.writersRefusal()).toBeUndefined()
  await fromUpdate.writers.holdWriters()
  expect(fromUpdate.polls()).toBe(0)
  expect(fromUpdate.done).toContain(`freeze ${RUN_A}`)

  // Caller is a person's shell: holdWriters STILL waits for issuemill-engine-update.service.
  const fromShell = world({
    whoami: `session-3.scope`,
    units: { ...LIVE, [UPDATE_UNIT]: `activating` },
    onSleep: (units, poll) => {
      if (poll === 1) units[UPDATE_UNIT] = `inactive`
    },
  })
  expect(await fromShell.writers.writersRefusal()).toBeUndefined()
  await fromShell.writers.holdWriters()
  expect(fromShell.polls()).toBe(1)
  expect(fromShell.done).toContain(`freeze ${RUN_A}`)

  // Caller is another engine unit (dispatcher or run): still refused.
  expect(await world({ whoami: DISPATCHER }).writers.writersRefusal()).toContain(DISPATCHER)
  expect(await world({ whoami: RUN_A }).writers.writersRefusal()).toContain(RUN_A)
})

function memoryHeldFile(initial: string | null = null) {
  let content: string | null = initial
  const writes: string[] = []
  let removes = 0
  const file: HeldWritersFile = {
    read: () => Promise.resolve(content),
    write: (text) => {
      content = text
      writes.push(text)
      return Promise.resolve()
    },
    remove: () => {
      content = null
      removes++
      return Promise.resolve()
    },
  }
  return { file, writes, removes: () => removes, value: () => content }
}

Deno.test(`holdWriters persists held units as it goes, and releaseWriters removes the file`, async () => {
  const held = memoryHeldFile()
  const w = world({ heldFile: held.file })
  await w.writers.holdWriters()
  expect(held.writes.length).toBeGreaterThanOrEqual(5)
  expect(JSON.parse(held.value()!)).toEqual({
    frozen: [RUN_A, RUN_B],
    services: [DISPATCHER, CHAT],
    timers: [MIRROR_TIMER],
  })
  await w.writers.releaseWriters()
  expect(held.value()).toBeNull()
  expect(held.removes()).toBe(1)
})

Deno.test(`releaseHeldWritersFromFile thaws and starts valid held units and removes the file`, async () => {
  const held = memoryHeldFile(JSON.stringify({
    frozen: [RUN_A],
    services: [DISPATCHER],
    timers: [MIRROR_TIMER],
  }))
  const done: string[] = []
  const logs: string[] = []
  const { spawn } = fakeSpawner(([, ...args]) => {
    done.push(args.slice(1).join(` `))
    return {}
  })
  await releaseHeldWritersFromFile({
    env: () => `/home/o`,
    sleep: () => Promise.resolve(),
    interrupted: () => false,
    now: () => 0,
    log: (m) => logs.push(m),
    spawn,
    heldFile: held.file,
  })
  expect(done).toEqual([`thaw ${RUN_A}`, `start ${DISPATCHER}`, `start ${MIRROR_TIMER}`])
  expect(held.value()).toBeNull()
  expect(held.removes()).toBe(1)
})

Deno.test(`releaseHeldWritersFromFile rejects invalid JSON or bad unit names, logs, removes the file, and calls no systemctl`, async () => {
  for (
    const bad of [
      `not json`,
      JSON.stringify({ frozen: [`evil.service`], services: [], timers: [] }),
      JSON.stringify({ frozen: [], services: [`${DISPATCHER};rm`], timers: [] }),
    ]
  ) {
    const held = memoryHeldFile(bad)
    const done: string[] = []
    const logs: string[] = []
    const { spawn } = fakeSpawner((argv) => {
      done.push(argv.join(` `))
      return {}
    })
    await releaseHeldWritersFromFile({
      env: () => `/home/o`,
      sleep: () => Promise.resolve(),
      interrupted: () => false,
      now: () => 0,
      log: (m) => logs.push(m),
      spawn,
      heldFile: held.file,
    })
    expect(done).toEqual([])
    expect(logs.length).toBeGreaterThan(0)
    expect(held.value()).toBeNull()
    expect(held.removes()).toBe(1)
  }
})
