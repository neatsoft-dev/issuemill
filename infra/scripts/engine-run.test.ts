import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import {
  bootTime,
  engineEnv,
  EVENTS_MAX_BYTES,
  hostBootTime,
  hostEngineDeps,
  hostRescue,
  PERMISSIONS,
  readEvents,
  runsDir,
  systemdStopping,
} from "./engine-run.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

Deno.test(`the engine:run task has the permissions the units' commands get`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:run`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
})

Deno.test(`runs live under issuemill, never in the old instance's state`, () => {
  expect(runsDir(env({ HOME: `/home/me` }))).toBe(`/home/me/.local/state/issuemill/runs`)
  expect(runsDir(env({ HOME: `/home/me`, ENGINE_RUNS_DIR: `/tmp/runs/` }))).toBe(`/tmp/runs`)
  for (const dir of [`/home/me/.local/state/agent-run`, `/home/me/.local/state/agent-run/x`]) {
    expect(() => runsDir(env({ HOME: `/home/me`, ENGINE_RUNS_DIR: dir }))).toThrow(`old instance`)
  }
  expect(() => runsDir(env({ ENGINE_RUNS_DIR: `runs` }))).toThrow(`absolute`)
  expect(() => runsDir(env({}))).toThrow(`absolute`)
})

Deno.test(`a wrong ENGINE_HARNESS stops the engine's ports from being built, before any run`, () => {
  // Building the ports never reaches Postgres, so a stand-in that throws on any use proves it.
  const untouched = new Proxy({}, {
    get: () => {
      throw new Error(`Postgres was reached`)
    },
  }) as Parameters<typeof hostEngineDeps>[0]
  expect(() => hostEngineDeps(untouched, env({ HOME: `/home/me`, ENGINE_HARNESS: `relative/dir` })))
    .toThrow(`ENGINE_HARNESS must be shipped, machine or an absolute path`)
})

Deno.test(`a unit gets where Postgres is, never its login`, () => {
  const passed = engineEnv(
    env({ HOME: `/h`, DB_HOST: `127.0.0.1`, DB_PORT: `5442`, DB_PASS: `p`, DB_USER: `u` }),
  )
  expect(Object.keys(passed).sort()).toEqual(
    [`DB_HOST`, `DB_PORT`, `ENGINE_ENV_FILE`, `ENGINE_RUNS_DIR`],
  )
})

Deno.test(`a run's event log is read capped; a missing or too long one is null`, async () => {
  const asked: [string, number][] = []
  const files = (text: string | null) => ({
    readText: (path: string, max: number) => {
      asked.push([path, max])
      if (text === null) return Promise.reject(new Error(`no file ${path}`))
      const bytes = new TextEncoder().encode(text)
      return bytes.length > max
        ? Promise.reject(new Error(`${path} is over ${max} bytes`))
        : Promise.resolve(bytes)
    },
  })
  expect(await readEvents(files(`{}\n`), `/runs`, `r1`)).toBe(`{}\n`)
  expect(asked).toEqual([[`/runs/r1/events.jsonl`, 64 * 1024 * 1024]])
  expect(EVENTS_MAX_BYTES).toBe(64 * 1024 * 1024)
  expect(await readEvents(files(null), `/runs`, `r1`)).toBeNull()
  expect(await readEvents(files(`12345`), `/runs`, `r1`, 4)).toBeNull()
})

Deno.test(`systemd stopping, of the machine or of the user, is a shutdown`, async () => {
  const says = (system: string, user: string) => (argv: string[]) =>
    Promise.resolve({ stdout: `${argv.includes(`--user`) ? user : system}\n` })
  expect(await systemdStopping(says(`stopping`, `running`))).toBe(true)
  expect(await systemdStopping(says(`degraded`, `stopping`))).toBe(true)
  expect(await systemdStopping(says(`degraded`, `running`))).toBe(false)
})

Deno.test(`a systemctl that cannot run is no shutdown`, async () => {
  expect(await systemdStopping(() => Promise.reject(new Error(`no systemctl`)))).toBe(false)
})

/**
 * A run's rescue on a faked machine with one worktree, `/w/a`, whose commit an earlier run left: the
 * commands it ran, and what it reported.
 */
async function rescueOnHost(stopping: boolean) {
  const ran: string[][] = []
  const porcelain = [`/w/main`, `/w/a`].map((path, n) =>
    `worktree ${path}\nHEAD ${`0`.repeat(40)}\nbranch refs/heads/${n ? `fix/a` : `main`}\n`
  ).join(`\n`)
  const exec = (argv: string[]) => {
    ran.push(argv)
    const stdout = argv[0] === `gh`
      ? `[]`
      : argv.includes(`worktree`)
      ? porcelain
      : argv.includes(`rev-list`)
      ? `1\n`
      : argv.includes(`log`)
      ? `2000000000\n`
      : ``
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  }
  // No other run is running, and a note is saved nowhere.
  const sql = (() => Promise.resolve([])) as never
  const rescue = hostRescue({
    sql,
    exec,
    home: `/h`,
    now: () => new Date(0),
    readEvents: () => Promise.resolve(``),
  }, () => Promise.resolve(stopping))
  const run = { id: `r1`, cwd: `/elsewhere`, startedAt: new Date(0) }
  const rescued = await rescue(run, `acme/shop#1`, [], [`/w/a`])
  const asked = ran.filter((argv) => argv[0] === `gh`).length
  const pushed = ran.filter((argv) => argv.includes(`push`)).length
  return { ...rescued, asked, pushed }
}

Deno.test(`while systemd stops, the rescue asks gh nothing, pushes nothing and says so`, async () => {
  const { lines, unpushed, asked, pushed } = await rescueOnHost(true)
  expect([asked, pushed]).toEqual([0, 0])
  expect(unpushed).toEqual([`/w/a`])
  expect(lines[1]).toContain(`the deadline passed before the push of 1 commit started`)
})

Deno.test(`while systemd runs, the rescue pushes the worktree's commits`, async () => {
  const { unpushed, pushed } = await rescueOnHost(false)
  expect(pushed).toBe(1)
  expect(unpushed).toEqual([])
})

Deno.test(`the boot time is /proc/stat's btime, or null without one`, () => {
  expect(bootTime(`cpu  1 2 3\nbtime 1794830010\nprocesses 9\n`)).toEqual(
    new Date(1794830010 * 1000),
  )
  expect(bootTime(`cpu  1 2 3\n`)).toBeNull()
})

Deno.test(`the boot time is read through cat, and is null when cat fails or cannot start`, async () => {
  const ran: string[][] = []
  const cat = (success: boolean) => (argv: readonly string[]) => {
    ran.push([...argv])
    return Promise.resolve({ success, code: success ? 0 : 1, stdout: `btime 5\n`, stderr: `` })
  }
  expect(await hostBootTime(cat(true))).toEqual(new Date(5000))
  expect(ran).toEqual([[`/usr/bin/cat`, `/proc/stat`]])
  expect(await hostBootTime(cat(false))).toBeNull()
  expect(await hostBootTime(() => Promise.reject(new Error(`no cat`)))).toBeNull()
})
