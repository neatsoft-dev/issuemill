import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { dirname, fromFileUrl, join } from "@std/path"
import type { RunCommandResult } from "@spy4x/platform/server"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { type LabelDeps, plan, rewrite, shellQuote } from "./docker-label.ts"
// The shim runs this entry with no network: importing it here caches its modules for that run.
import "../../../infra/scripts/docker-label.ts"

const ID = `0190a000-0000-7000-8000-000000000001`
const LABEL = [`--label`, `agent-run=${ID}`]
const ROOT = fromFileUrl(new URL(`../../..`, import.meta.url)).replace(/\/$/, ``)
const SHIM = join(ROOT, `infra`, `bin`, `docker`)

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

/** Arguments a run could pass that a careless quoting would run or split. */
const HOSTILE = [
  `it's`,
  `a b`,
  `*`,
  `$HOME`,
  ``,
  `$(touch pwned)`,
  "`touch pwned`",
  `x\ntouch pwned`,
  `"; touch pwned; "`,
  `\\'`,
  `'`,
]

/**
 * A fake machine for {@link rewrite}: a temp folder as the working folder and the run's folder,
 * and a docker whose `compose config` names project `p` with services `a` and `b`, and whose `ps`
 * lists the containers in `containers` (id → its `agent-run` label).
 */
async function fake(env: Record<string, string> = {}) {
  const dir = await Deno.makeTempDir()
  const commands: string[][] = []
  const containers: Record<string, string> = {}
  const state = {
    config: ok(JSON.stringify({ name: `p`, services: { a: {}, b: {} } })),
    /** What `docker volume ls` and `docker network ls` print. */
    volumes: ``,
    networks: ``,
  }
  const runDir = join(dir, `runs`, ID)
  const deps: LabelDeps = {
    docker: `/usr/bin/docker`,
    run: (command) => {
      commands.push(command)
      if (command.includes(`config`)) return Promise.resolve(state.config)
      if (command.includes(`ps`)) return Promise.resolve(ok(Object.keys(containers).join(`\n`)))
      if (command.includes(`inspect`)) {
        const ids = command.slice(command.indexOf(`inspect`) + 3)
        return Promise.resolve(ok(ids.map((id) => containers[id]).join(`\n`) + `\n`))
      }
      if (command.includes(`volume`)) return Promise.resolve(ok(state.volumes))
      if (command.includes(`network`)) return Promise.resolve(ok(state.networks))
      return Promise.resolve(ok())
    },
    fs: runtimeFileSystem,
    env: (name) => ({ AGENT_RUN_ID: ID, ...env } as Record<string, string>)[name],
    cwd: dir,
    runDir,
  }
  const override = join(runDir, `compose`, `p.json`)
  const cleanup = () => Deno.remove(dir, { recursive: true })
  return { dir, deps, commands, containers, state, override, cleanup }
}

Deno.test(`run, create and container run|create get the run's label after the command`, () => {
  expect(plan([`run`, `--rm`, `busybox`], ID)).toEqual({
    kind: `label`,
    args: [`run`, ...LABEL, `--rm`, `busybox`],
  })
  expect(plan([`create`, `pg`], ID)).toEqual({ kind: `label`, args: [`create`, ...LABEL, `pg`] })
  expect(plan([`container`, `run`, `pg`], ID)).toEqual({
    kind: `label`,
    args: [`container`, `run`, ...LABEL, `pg`],
  })
  expect(plan([`container`, `create`, `pg`], ID)).toEqual({
    kind: `label`,
    args: [`container`, `create`, ...LABEL, `pg`],
  })
})

Deno.test(`docker's global options before the command are skipped, with or without a value`, () => {
  expect(plan([`-H`, `unix:///x.sock`, `--debug`, `--context=ci`, `--tls`, `run`, `x`], ID))
    .toEqual({
      kind: `label`,
      args: [`-H`, `unix:///x.sock`, `--debug`, `--context=ci`, `--tls`, `run`, ...LABEL, `x`],
    })
  expect(plan([`-l`, `debug`, `container`, `run`, `x`], ID)).toEqual({
    kind: `label`,
    args: [`-l`, `debug`, `container`, `run`, ...LABEL, `x`],
  })
})

Deno.test(`commands that start no container, and unknown options, go as they are`, () => {
  for (
    const args of [
      [`ps`, `-a`],
      [`container`, `ls`],
      [`compose`, `down`],
      [`compose`, `-f`, `-`, `up`],
      [`compose`, `--weird`, `up`],
      [`--weird`, `run`, `x`],
      // A valued option with no value left.
      [`-H`],
      // `run` here is an image name, not the command.
      [`image`, `pull`, `run`],
      [],
    ]
  ) {
    expect(plan(args, ID), args.join(` `)).toEqual({ kind: `as-is` })
  }
})

Deno.test(`without AGENT_RUN_ID every argument passes through`, async () => {
  const m = await fake()
  try {
    const deps = { ...m.deps, env: (name: string) => name === `AGENT_RUN_ID` ? undefined : `x` }
    expect(await rewrite([`run`, `x`], deps)).toEqual([`run`, `x`])
    expect(await rewrite([`compose`, `up`], deps)).toEqual([`compose`, `up`])
    expect(m.commands).toEqual([])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`compose up with -f files adds an override in the run's folder that labels every service`, async () => {
  const m = await fake()
  try {
    const args = [
      `--context`,
      `ci`,
      `compose`,
      `-f`,
      `a.yml`,
      `-p`,
      `p`,
      `--file=b.yml`,
      `up`,
      `-d`,
    ]
    expect(await rewrite(args, m.deps)).toEqual([
      `--context`,
      `ci`,
      `compose`,
      `-p`,
      `p`,
      `-f`,
      `a.yml`,
      `-f`,
      `b.yml`,
      `-f`,
      m.override,
      `up`,
      `-d`,
    ])
    const base = [`/usr/bin/docker`, `--context`, `ci`, `compose`, `-p`, `p`, `-f`, `a.yml`]
    expect(m.commands[0]).toEqual([
      ...base,
      `-f`,
      `b.yml`,
      `--profile`,
      `*`,
      `config`,
      `--format`,
      `json`,
    ])
    expect(m.commands[1]).toEqual([
      `/usr/bin/docker`,
      `--context`,
      `ci`,
      `ps`,
      `-a`,
      `-q`,
      `--filter`,
      `label=com.docker.compose.project=p`,
    ])
    const labels = { labels: { "agent-run": ID } }
    expect(JSON.parse(await Deno.readTextFile(m.override))).toEqual({
      services: { a: labels, b: labels },
    })
    // A rerun overwrites the same file.
    await rewrite(args, m.deps)
    expect([...Deno.readDirSync(dirname(m.override))].map((e) => e.name)).toEqual([`p.json`])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`compose create and run read the files in COMPOSE_FILE`, async () => {
  const m = await fake({ COMPOSE_FILE: `one.yml;two.yml`, COMPOSE_PATH_SEPARATOR: `;` })
  try {
    expect(await rewrite([`compose`, `create`], m.deps)).toEqual([
      `compose`,
      `-f`,
      `one.yml`,
      `-f`,
      `two.yml`,
      `-f`,
      m.override,
      `create`,
    ])
    expect((await rewrite([`compose`, `run`, `a`], m.deps)).slice(-3)).toEqual([
      m.override,
      `run`,
      `a`,
    ])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`compose finds the default file and its override upward from the folder`, async () => {
  const m = await fake()
  try {
    await Deno.writeTextFile(join(m.dir, `docker-compose.yml`), `services: {}\n`)
    await Deno.writeTextFile(join(m.dir, `docker-compose.override.yaml`), `services: {}\n`)
    await Deno.writeTextFile(join(m.dir, `compose.override.yaml`), `services: {}\n`)
    const sub = join(m.dir, `sub`, `deeper`)
    await Deno.mkdir(sub, { recursive: true })
    expect(await rewrite([`compose`, `up`], { ...m.deps, cwd: sub })).toEqual([
      `compose`,
      `-f`,
      join(m.dir, `docker-compose.yml`),
      `-f`,
      join(m.dir, `docker-compose.override.yaml`),
      `-f`,
      m.override,
      `up`,
    ])
    // compose.yaml wins over docker-compose.yml, found from --project-directory.
    await Deno.writeTextFile(join(m.dir, `compose.yaml`), `services: {}\n`)
    // The working folder is elsewhere: an absolute --project-directory replaces it.
    const args = [`compose`, `--project-directory`, m.dir, `up`]
    expect(await rewrite(args, { ...m.deps, cwd: dirname(m.dir) })).toEqual([
      `compose`,
      `--project-directory`,
      m.dir,
      `-f`,
      join(m.dir, `compose.yaml`),
      `-f`,
      join(m.dir, `compose.override.yaml`),
      `-f`,
      m.override,
      `up`,
    ])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a compose project with a container the run did not make passes through unlabelled`, async () => {
  const m = await fake()
  try {
    const args = [`compose`, `-f`, `x.yml`, `up`, `-d`]
    m.containers.c1 = ID
    expect((await rewrite(args, m.deps)).at(-3)).toBe(m.override)
    // A live service: its container has no label, or another run's.
    m.containers.c2 = ``
    expect(await rewrite(args, m.deps)).toEqual(args)
    m.containers.c2 = `0190a000-0000-7000-8000-00000000000f`
    expect(await rewrite(args, m.deps)).toEqual(args)
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a compose project inside a main git checkout passes through, a worktree's is labelled`, async () => {
  const m = await fake()
  try {
    const project = join(m.dir, `repo`, `deploy`)
    await Deno.mkdir(project, { recursive: true })
    const args = [`compose`, `-f`, `deploy/compose.yaml`, `up`, `-d`]
    const deps = { ...m.deps, cwd: join(m.dir, `repo`) }
    // A worktree: `.git` is a file.
    await Deno.writeTextFile(join(m.dir, `repo`, `.git`), `gitdir: /elsewhere\n`)
    expect((await rewrite(args, deps)).at(-3)).toBe(m.override)
    // A main checkout: `.git` is a folder; even with no containers yet it stays unlabelled.
    await Deno.remove(join(m.dir, `repo`, `.git`))
    await Deno.mkdir(join(m.dir, `repo`, `.git`))
    await Deno.writeTextFile(join(m.dir, `repo`, `.git`, `HEAD`), `ref: refs/heads/main\n`)
    m.commands.length = 0
    expect(await rewrite(args, deps)).toEqual(args)
    expect(m.commands).toEqual([])
    // --project-directory decides where the project is, not the files.
    const elsewhere = [`compose`, `--project-directory`, m.dir, ...args.slice(1)]
    expect((await rewrite(elsewhere, deps)).at(-3)).toBe(m.override)
  } finally {
    await m.cleanup()
  }
})

Deno.test(`inspect output shorter than the container list passes through`, async () => {
  const m = await fake()
  try {
    const args = [`compose`, `-f`, `x.yml`, `up`]
    m.containers.c1 = ID
    m.containers.c2 = ID
    const run = m.deps.run
    const deps: LabelDeps = {
      ...m.deps,
      run: (command) => command.includes(`inspect`) ? Promise.resolve(ok(ID)) : run(command),
    }
    expect(await rewrite(args, deps)).toEqual(args)
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a failing ps or inspect passes compose through and writes nothing`, async () => {
  const m = await fake()
  try {
    const args = [`compose`, `-f`, `x.yml`, `up`]
    m.containers.c1 = ID
    const run = m.deps.run
    const failing = (word: string): LabelDeps => ({
      ...m.deps,
      run: (command) =>
        command.includes(word)
          ? Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `no daemon` })
          : run(command),
    })
    expect(await rewrite(args, failing(`ps`))).toEqual(args)
    expect(await rewrite(args, failing(`inspect`))).toEqual(args)
    expect(await Deno.stat(m.override).catch(() => null)).toBeNull()
  } finally {
    await m.cleanup()
  }
})

Deno.test(`an override that cannot be written keeps the original arguments`, async () => {
  const m = await fake()
  try {
    const args = [`compose`, `-f`, `x.yml`, `up`]
    const deps: LabelDeps = {
      ...m.deps,
      fs: { ...runtimeFileSystem, mkdirp: () => Promise.reject(new Error(`read-only`)) },
    }
    expect(await rewrite(args, deps)).toEqual(args)
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a project name that is no plain Compose name passes through and writes nothing`, async () => {
  const m = await fake()
  try {
    m.state.config = ok(JSON.stringify({ name: `../../escape`, services: { a: {} } }))
    const args = [`compose`, `-f`, `x.yml`, `up`]
    expect(await rewrite(args, m.deps)).toEqual(args)
    expect(await Deno.stat(join(m.dir, `runs`)).catch(() => null)).toBeNull()
  } finally {
    await m.cleanup()
  }
})

Deno.test(`compose that fails to parse, or no compose file at all, passes through`, async () => {
  const m = await fake()
  try {
    m.state.config = { success: false, code: 15, stdout: ``, stderr: `yaml: bad` }
    const args = [`compose`, `-f`, `x.yml`, `up`]
    expect(await rewrite(args, m.deps)).toEqual(args)
    m.state.config = ok(`not json`)
    expect(await rewrite(args, m.deps)).toEqual(args)
    // No compose file in the folder or above it (a temp folder under /tmp has none).
    m.commands.length = 0
    expect(await rewrite([`compose`, `up`], m.deps)).toEqual([`compose`, `up`])
    expect(m.commands).toEqual([])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`shellQuote makes every argument one literal word through sh eval`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    const output = await new Deno.Command(`sh`, {
      args: [`-c`, `eval "set -- $1"; printf '%s\\0' "$@"`, `sh`, shellQuote(HOSTILE)],
      cwd: dir,
    }).output()
    expect(new TextDecoder().decode(output.stdout)).toBe(HOSTILE.map((a) => `${a}\0`).join(``))
    expect([...Deno.readDirSync(dir)]).toEqual([])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

/**
 * Run `infra/bin/docker` with `args`, a fake `docker` that records its arguments in a temp folder
 * on PATH after the shim's own folder and a symlink to the shim; returns the exit code, what the
 * fake got, whether a `deno` ran, and the files the working folder holds after it. `fakeDeno`
 * puts a `deno` first that records that it ran and prints nothing; `copies` puts that many copies
 * of the shim (as another checkout's) before the fake.
 */
async function shim(
  args: string[],
  env: Record<string, string>,
  options: { fakeDeno?: boolean; copies?: number; fail?: `head` | `grep`; binary?: boolean } = {},
) {
  const dir = await Deno.makeTempDir()
  try {
    const fakeBin = join(dir, `fake`)
    const link = join(dir, `link`)
    const work = join(dir, `work`)
    for (const d of [fakeBin, link, work]) await Deno.mkdir(d)
    await Deno.symlink(SHIM, join(link, `docker`))
    if (options.fail) {
      // Fail only once so a shim that execs itself reaches the recording docker on retry.
      const fail = options.fail === `head` ? `echo partial; exit 1` : `cat >/dev/null; exit 2`
      await Deno.writeTextFile(
        join(fakeBin, options.fail),
        `#!/bin/sh\nmv "$0" "$0.used"\n${fail}\n`,
        { mode: 0o755 },
      )
    }
    const copies = []
    for (let i = 0; i < (options.copies ?? 0); i++) {
      const copy = join(dir, `checkout${i}`, `infra`, `bin`)
      await Deno.mkdir(copy, { recursive: true })
      await Deno.copyFile(SHIM, join(copy, `docker`))
      await Deno.chmod(join(copy, `docker`), 0o755)
      copies.push(copy)
    }
    const record = join(dir, `args`)
    const denoRan = join(dir, `deno-ran`)
    await Deno.writeTextFile(
      join(fakeBin, `docker`),
      `#!/bin/sh\nprintf '%s\\0' "$@" > ${record}\nexit 3\n`,
      { mode: 0o755 },
    )
    const denoBin = join(dir, `deno`)
    await Deno.mkdir(denoBin)
    await Deno.writeTextFile(join(denoBin, `deno`), `#!/bin/sh\ntouch ${denoRan}\n`, {
      mode: 0o755,
    })
    const deno = [...(options.fakeDeno ? [denoBin] : []), dirname(Deno.execPath())]
    const PATH = [dirname(SHIM), ...copies, link, fakeBin, ...deno, `/usr/bin`, `/bin`]
    if (options.binary) {
      await Deno.symlink(`/usr/bin/true`, join(work, `docker`))
      PATH.unshift(work)
    }
    const output = await new Deno.Command(SHIM, {
      args,
      cwd: work,
      env: { PATH: PATH.join(`:`), ENGINE_RUNS_DIR: join(dir, `runs`), ...env },
      clearEnv: false,
      signal: AbortSignal.timeout(20_000),
    }).output()
    const got = await Deno.readTextFile(record).catch(() => null)
    return {
      code: output.code,
      stderr: new TextDecoder().decode(output.stderr),
      got: got?.split(`\0`).slice(0, -1),
      denoRan: await Deno.stat(denoRan).then(() => true, () => false),
      left: [...Deno.readDirSync(work)].map((e) => e.name),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`the shim execs the real docker, labelled inside a run, with its exit code`, async () => {
  const outside = await shim([`run`, `--rm`, `it's`], { AGENT_RUN_ID: `` })
  expect([outside.code, outside.got]).toEqual([3, [`run`, `--rm`, `it's`]])
  const inside = await shim([`run`, `--rm`, `it's`], { AGENT_RUN_ID: ID })
  expect([inside.code, inside.got]).toEqual([3, [`run`, ...LABEL, `--rm`, `it's`]])
})

Deno.test(`the shim passes every hostile argument through the module as one literal word`, async () => {
  const result = await shim([`run`, ...HOSTILE], { AGENT_RUN_ID: ID })
  expect([result.code, result.got, result.left]).toEqual([3, [`run`, ...LABEL, ...HOSTILE], []])
})

Deno.test(`the shim starts deno inside a run only for run, create or compose`, async () => {
  for (const args of [[`ps`, `-q`], [`logs`, `x`], [`stop`, `a`, `b`]]) {
    const result = await shim(args, { AGENT_RUN_ID: ID }, { fakeDeno: true })
    expect([result.code, result.got, result.denoRan], args.join(` `)).toEqual([3, args, false])
  }
  for (const args of [[`run`, `x`], [`container`, `create`, `x`], [`compose`, `up`]]) {
    const result = await shim(args, { AGENT_RUN_ID: ID }, { fakeDeno: true })
    expect([result.code, result.got, result.denoRan], args.join(` `)).toEqual([3, args, true])
  }
  const outside = await shim([`run`, `x`], { AGENT_RUN_ID: `` }, { fakeDeno: true })
  expect(outside.denoRan).toBe(false)
})

Deno.test(`the shim never starts deno for a run id or runs folder that would widen its grants`, async () => {
  for (
    const env of [
      { AGENT_RUN_ID: `${ID},/home` } as Record<string, string>,
      { AGENT_RUN_ID: `../..` },
      { AGENT_RUN_ID: ID, ENGINE_RUNS_DIR: `relative/runs` },
      { AGENT_RUN_ID: ID, ENGINE_RUNS_DIR: `/tmp/a,/home` },
    ]
  ) {
    const result = await shim([`run`, `x`], env, { fakeDeno: true })
    expect([result.code, result.got, result.denoRan], JSON.stringify(env)).toEqual([
      3,
      [`run`, `x`],
      false,
    ])
  }
})

// https://github.com/spy4x/issuemill/issues/2618
for (const fail of [`head`, `grep`] as const) {
  Deno.test(`the shim stops lookup without forwarding when ${fail} fails`, async () => {
    const result = await shim([`ps`], { AGENT_RUN_ID: `` }, { fail })
    expect(result.got).toBeUndefined()
    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain(SHIM)
  })
}

Deno.test(`the shim forwards to the first executable even when it is binary`, async () => {
  const result = await shim([`ps`], { AGENT_RUN_ID: `` }, { binary: true })
  expect(result.code).toBe(0)
})

Deno.test(`the shim skips another checkout's copy of itself on PATH`, async () => {
  const result = await shim([`ps`], { AGENT_RUN_ID: `` }, { copies: 2 })
  expect([result.code, result.got]).toEqual([3, [`ps`]])
})

Deno.test(`the shim exits 127 when no other docker is on PATH`, async () => {
  // A PATH with the shim and only the tools it needs, so the machine's real docker is not on it.
  const tools = await Deno.makeTempDir()
  try {
    for (const tool of [`readlink`, `dirname`, `head`, `grep`]) {
      const path = [`/usr/bin`, `/bin`].map((d) => join(d, tool)).find((p) => {
        try {
          return Deno.statSync(p).isFile
        } catch {
          return false
        }
      })
      await Deno.symlink(path!, join(tools, tool))
    }
    const output = await new Deno.Command(SHIM, {
      args: [`ps`],
      env: { PATH: [dirname(SHIM), tools].join(`:`) },
      clearEnv: true,
    }).output()
    expect(output.code).toBe(127)
    expect(new TextDecoder().decode(output.stderr)).toMatch(/no docker on PATH besides/)
  } finally {
    await Deno.remove(tools, { recursive: true })
  }
})

/** The override file's `x-kept` after `rewrite(args)`; `undefined` when it has none. */
async function keptBy(
  m: Awaited<ReturnType<typeof fake>>,
  args = [`compose`, `-f`, `x.yml`, `up`],
) {
  expect((await rewrite(args, m.deps)).at(-2)).toBe(m.override)
  return JSON.parse(await Deno.readTextFile(m.override))[`x-kept`]
}

Deno.test(`the override records the project's volumes and networks that were there before`, async () => {
  const m = await fake()
  try {
    m.state.volumes = `p_data\np_cache\n`
    m.state.networks = `p_default\n`
    expect(await keptBy(m)).toEqual({ volumes: [`p_data`, `p_cache`], networks: [`p_default`] })
    const filter = [`--filter`, `label=com.docker.compose.project=p`, `--format`, `{{.Name}}`]
    expect(m.commands).toContainEqual([`/usr/bin/docker`, `volume`, `ls`, ...filter])
    expect(m.commands).toContainEqual([`/usr/bin/docker`, `network`, `ls`, ...filter])
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a second command keeps the run's first record, not what the run made since`, async () => {
  const m = await fake()
  try {
    m.state.volumes = `p_data\n`
    await keptBy(m)
    m.state.volumes = `p_data\np_made_by_the_run\n`
    expect(await keptBy(m)).toEqual({ volumes: [`p_data`], networks: [] })
  } finally {
    await m.cleanup()
  }
})

Deno.test(`a failing volume or network list leaves x-kept out and still labels`, async () => {
  for (const failing of [`volume`, `network`]) {
    const m = await fake()
    try {
      const run = m.deps.run
      m.deps.run = (command) =>
        command[1] === failing
          ? Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `no daemon` })
          : run(command)
      expect(await keptBy(m), failing).toBeUndefined()
      // Later lists work, but the run may have made volumes by now: still no record.
      m.deps.run = run
      expect(await keptBy(m), failing).toBeUndefined()
    } finally {
      await m.cleanup()
    }
  }
})

Deno.test(`a command for another daemon leaves x-kept out and still labels`, async () => {
  const up = [`compose`, `-f`, `x.yml`, `up`]
  const cases: [Record<string, string>, string[]][] = [
    [{ DOCKER_HOST: `tcp://192.0.2.1:2375` }, up],
    [{ DOCKER_CONTEXT: `ci` }, up],
    [{ DOCKER_CONFIG: `/other` }, up],
    [{}, [`--context`, `ci`, ...up]],
    [{}, [`-H`, `tcp://192.0.2.1:2375`, ...up]],
  ]
  for (const [env, args] of cases) {
    const m = await fake(env)
    try {
      expect(await keptBy(m, args), JSON.stringify([env, args])).toBeUndefined()
      expect(m.commands.filter((c) => c.includes(`ls`))).toEqual([])
    } finally {
      await m.cleanup()
    }
  }
})

Deno.test(`a command for another daemon drops the record an earlier command made`, async () => {
  const m = await fake()
  try {
    await keptBy(m)
    expect(await keptBy(m, [`--context`, `ci`, `compose`, `-f`, `x.yml`, `up`])).toBeUndefined()
  } finally {
    await m.cleanup()
  }
})

Deno.test(`an old override that cannot be read or parsed leaves x-kept out`, async () => {
  const m = await fake()
  try {
    await keptBy(m)
    const readText = () => Promise.reject(new Error(`permission denied`))
    m.deps.fs = { ...runtimeFileSystem, readText }
    expect(await keptBy(m)).toBeUndefined()
    m.deps.fs = runtimeFileSystem
    for (const text of [`not json`, `null`]) {
      await Deno.writeTextFile(m.override, text)
      expect(await keptBy(m), text).toBeUndefined()
    }
  } finally {
    await m.cleanup()
  }
})

Deno.test(`an old override without x-kept stays without it`, async () => {
  const m = await fake()
  try {
    await Deno.mkdir(dirname(m.override), { recursive: true })
    await Deno.writeTextFile(m.override, `{"services":{}}`)
    expect(await keptBy(m)).toBeUndefined()
  } finally {
    await m.cleanup()
  }
})
