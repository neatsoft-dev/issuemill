import { expect } from "@std/expect"
import { stub } from "@std/testing/mock"
import {
  changesOf,
  checkFlags,
  failuresOf,
  filesLine,
  filesRun,
  FILTER_MISSED,
  filterMissed,
  groupJobs,
  groupOf,
  GROUPS,
  groupSeconds,
  pausedNote,
  relatedFlags,
  runAllReason,
  runEnv,
  runGroups,
  runPaths,
  runsAll,
  selectable,
  skipNotes,
  splitArgs,
  testArgs,
  type TestGroup,
  totalsOf,
  unfinishedTests,
  ungrouped,
} from "./test.ts"

const PR = { CI_PIPELINE_EVENT: `pull_request`, CI_COMMIT_TARGET_BRANCH: `main` }

Deno.test(`a literal --no-run filter keeps related integration counts`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    for (const name of [`test.ts`, `ci-files.ts`, `test-integration.ts`]) {
      await Deno.copyFile(new URL(name, import.meta.url), `${dir}/${name}`)
    }
    const file = `tests/integration/example.test.ts`
    await Deno.mkdir(`${dir}/tests/integration`, { recursive: true })
    await Deno.writeTextFile(`${dir}/${file}`, `Deno.test("example --no-run", () => {})`)
    await Deno.writeTextFile(`${dir}/other.ts`, ``)
    for (const args of [[`init`, `-q`], [`add`, file, `other.ts`]]) {
      expect((await new Deno.Command(`git`, { cwd: dir, args }).output()).success).toBe(true)
    }

    const run = async (changed: string, args: string[] = [], code = 0) => {
      const result = await new Deno.Command(`deno`, {
        cwd: dir,
        env: {
          CI_PIPELINE_EVENT: `pull_request_metadata`,
          CI_COMMIT_TARGET_BRANCH: `main`,
          CI_PIPELINE_FILES: JSON.stringify([changed]),
        },
        args: [
          `run`,
          `-E`,
          `--allow-run=git,timeout`,
          `test-integration.ts`,
          `--no-check`,
          ...args,
        ],
      }).output()
      expect(result.code).toBe(code)
      return new TextDecoder().decode(result.stdout).split(`\n`).filter((line) =>
        line.startsWith(`test:integration:`)
      )
    }
    const dry = [`test:integration: dry run (--no-run)`]
    const literal = [`--filter`, `--no-run`]
    for (const args of [[], [`--filter`, `example`], [`--filter=--no-run`], literal]) {
      const lines = await run(file, args)
      expect(lines).toContain(filesLine(`test:integration`, 1, 1))
      expect(lines).not.toContain(dry[0])
    }
    expect(await run(file, [...literal, `--no-run`])).toEqual(dry)
    expect(await run(file, [`--no-run`])).toEqual(dry)
    expect(await run(file, [file, `--no-run`])).toEqual(dry)
    expect(await run(``, [`--no-run`, `--no-run`])).toEqual(dry)
    expect(await run(file, [`--no-run`, `missing.test.ts`], 1)).toEqual(dry)
    expect(await run(file, [file, ...literal])).toEqual([])
    expect(await run(`other.ts`)).toContain(filesLine(`test:integration`, 0, 1))
    expect(await run(file, [file])).toEqual([])
    expect(await run(``)).toEqual([])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

// Give Deno time to start and print the marker on busy CI workers.
const deadlineSeconds = 5

Deno.test(`a deadline stops detached workers and preserves an exited parent's status`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.writeTextFile(
      `${dir}/worker.ts`,
      `Deno.addSignalListener("SIGTERM", () => {})
      Deno.writeTextFileSync(Deno.args[0], String(Deno.pid))
      setTimeout(() => { console.log("expired"); Deno.exit() }, 20_000)`,
    )
    await Deno.writeTextFile(
      `${dir}/parent.ts`,
      `const [mode] = Deno.args
      new Deno.Command("deno", {
        args: ["run", "-W", "worker.ts", mode], detached: true,
        stdout: mode === "capture" ? "inherit" : "null", stderr: "null",
      }).spawn().unref()
      console.log("parent")
      if (mode === "capture") Deno.exit(3)
      setTimeout(() => Deno.exit(), 20_000)`,
    )
    await Deno.writeTextFile(
      `${dir}/run.ts`,
      `import { runGroup } from "${import.meta.resolve(`./test.ts`)}"
      const results = await Promise.all(["capture", "related"].map((mode) =>
        runGroup(["run", "--allow-run=deno", "parent.ts", mode], mode, ${deadlineSeconds})))
      console.log(JSON.stringify(results))`,
    )
    const result = await new Deno.Command(`deno`, {
      cwd: dir,
      args: [`run`, `--allow-run=timeout,git`, `--allow-env=CI,TEST_WORKERS`, `run.ts`],
      env: { SEED_TEST_GROUP_00000000000070008000000000000000: `1` },
    }).output()
    const errors = new TextDecoder().decode(result.stderr)
    expect(result.success, errors).toBe(true)
    expect(errors).toContain(`Timed out after ${deadlineSeconds}s: deno run`)
    const lines = new TextDecoder().decode(result.stdout).trim().split(`\n`)
    const [capture, related] = JSON.parse(lines.at(-1)!)
    expect(capture).toEqual({ success: false, code: 3, output: `parent\n` })
    expect(related).toMatchObject({ success: false, timeoutOutput: `parent\n` })
    // Only the fixture can inspect /proc. A zombie is already dead and awaiting reaping.
    await Deno.writeTextFile(
      `${dir}/check.ts`,
      `for (const mode of ["capture", "related"]) {
        const pid = Deno.readTextFileSync(mode)
        try {
          const stat = Deno.readTextFileSync("/proc/" + pid + "/stat")
          if (!stat.includes(") Z ")) throw new Error(mode + " worker survived")
        } catch (error) {
          if (!(error instanceof Deno.errors.NotFound)) throw error
        }
      }`,
    )
    const check = await new Deno.Command(`deno`, {
      cwd: dir,
      args: [`run`, `-A`, `check.ts`],
    }).output()
    expect(check.success, new TextDecoder().decode(check.stderr)).toBe(true)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`a scoped deadline drops an unmarked pipe and leaves stdout writable`, async () => {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.writeTextFile(
      `${dir}/worker.ts`,
      `console.log("ready")
      setTimeout(() => { console.log("late"); Deno.exit() }, 12_000)
      setInterval(() => {
        try { Deno.statSync("worker.ts") } catch { Deno.exit() }
      }, 100)`,
    )
    await Deno.writeTextFile(
      `${dir}/parent.ts`,
      `new Deno.Command("deno", {
        args: ["run", "-R", "worker.ts"], clearEnv: true, detached: true, stderr: "null",
      }).spawn().unref()`,
    )
    await Deno.writeTextFile(
      `${dir}/run.ts`,
      `import { runGroup } from "${import.meta.resolve(`./test.ts`)}"
      const run = await runGroup(["run", "--allow-run=deno", "parent.ts"], "scoped", ${deadlineSeconds})
      const writer = Deno.stdout.writable.getWriter()
      await writer.write(new TextEncoder().encode(run.code + ":" + run.output))`,
    )
    const result = await new Deno.Command(`deno`, {
      cwd: dir,
      args: [`run`, `--allow-run=timeout`, `run.ts`],
    }).output()
    expect(result.success, new TextDecoder().decode(result.stderr)).toBe(true)
    expect(new TextDecoder().decode(result.stdout)).toBe(`ready\n0:ready\n`)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`the stop helper refuses a variable outside the test group namespace`, async () => {
  const result = await new Deno.Command(`deno`, {
    args: [`run`, `-A`, import.meta.resolve(`./test-capture.ts`), `SEED_OTHER_1234`],
  }).output()
  expect(result.success).toBe(false)
  expect(new TextDecoder().decode(result.stderr)).toContain(`Invalid test group marker`)
})

// Exercise each entry point in a one-group checkout. The child's own exit bounds a broken runner.
for (
  const [mode, warned] of [
    [`summary`, false],
    [`scoped`, false],
    [`integration`, false],
    // The test prints Deno's warning itself because the deadline precedes any real one.
    [`scoped`, true],
  ] as const
) {
  const title = `${mode} deadline fails a hung test and names it with its last output` +
    (warned ? `, listing it as unfinished` : ``)
  Deno.test(title, async () => {
    const dir = await Deno.makeTempDir()
    try {
      const file = `stuck.test.ts`
      const runner = await Deno.readTextFile(new URL(`./test.ts`, import.meta.url))
      // The one group may only read; only test-integration.ts, which passes no limit, has the large one.
      const limit = mode === `integration`
        ? `const GROUP_SECONDS = 2700`
        : `const SMALL_GROUP_SECONDS = 120`
      await Deno.writeTextFile(
        `${dir}/test.ts`,
        runner.replace(limit, limit.replace(/\d+$/, String(deadlineSeconds))).replace(
          `if (import.meta.main)`,
          `GROUPS.splice(0, GROUPS.length, { flags: [], paths: ["${file}"] })
          if (import.meta.main)`,
        ),
      )
      for (const name of [`ci-files.ts`, `test-integration.ts`, `test-capture.ts`]) {
        await Deno.copyFile(new URL(name, import.meta.url), `${dir}/${name}`)
      }
      await Deno.writeTextFile(
        `${dir}/${file}`,
        `Deno.test("stuck", async () => {
          // Fill stderr with module loader debug logs before the stdout marker.
          for (let i = 0; i < 32; i++) await import("data:text/javascript,void " + i)
          console.log("Check last marker")
          if (${warned}) console.log("'stuck' has been running for over (1m0s)")
          setTimeout(() => Deno.exit(0), ${(deadlineSeconds + 3) * 1000})
          return new Promise(() => {})
        })`,
      )
      const init = await new Deno.Command(`git`, { cwd: dir, args: [`init`, `-q`] }).output()
      expect(init.success).toBe(true)
      const result = await new Deno.Command(`deno`, {
        cwd: dir,
        env: { CI: `false`, CI_PIPELINE_EVENT: `` },
        args: [
          `run`,
          `--allow-run=git,timeout,deno`,
          `--allow-env`,
          mode === `integration` ? `test-integration.ts` : `test.ts`,
          `--no-check`,
          ...mode === `summary` ? [`--log-level=debug`] : [file],
        ],
      }).output()
      const output = new TextDecoder().decode(result.stdout) +
        new TextDecoder().decode(result.stderr)
      expect(output).toContain(`Timed out after ${deadlineSeconds}s: deno test`)
      expect(output).not.toContain(`Could not stop every test group process`)
      expect(output).toContain(file)
      expect(output).toContain(`Check last marker`)
      const none = `No test reported running for over a minute.`
      // Integration mode captures no output, so it says nothing about unfinished tests.
      expect(output.includes(none)).toBe(mode !== `integration` && !warned)
      expect(output.includes(`Unfinished tests:\n  stuck\n`)).toBe(warned)
      expect(result.success).toBe(false)
    } finally {
      await Deno.remove(dir, { recursive: true })
    }
  })
}

/** Calls `relatedFlags` with `env` and a git that prints `diff`, or throws it. */
async function related(
  env: Record<string, string | undefined>,
  diff: string | Error,
): Promise<{ flags: string[]; note?: string; calls: string[][] }> {
  const calls: string[][] = []
  const result = await relatedFlags((name) => env[name], (args) => {
    calls.push(args)
    return diff instanceof Error ? Promise.reject(diff) : Promise.resolve(diff)
  })
  return { ...result, calls }
}

Deno.test("defaults to four workers in CI and leaves local workers alone", () => {
  expect(runEnv((name) => ({ CI: `true` })[name])).toEqual({ DENO_JOBS: `4` })
  expect(runEnv((name) => ({ CI: `woodpecker` })[name])).toEqual({ DENO_JOBS: `4` })
  expect(runEnv(() => undefined)).toBeUndefined()
  expect(runEnv((name) => ({ CI: `false` })[name])).toBeUndefined()
})

Deno.test("CI tunes parallel groups and workers independently within the host limits", () => {
  const limits = (groups: string, workers: string, ci = `true`) => {
    const env = (key: string) => ({ CI: ci, TEST_GROUPS: groups, TEST_WORKERS: workers })[key]
    return [groupJobs(env), runEnv(env)?.DENO_JOBS]
  }
  expect(limits(`6`, `12`)).toEqual([6, `12`])
  expect(limits(`6`, `12`, `woodpecker`)).toEqual([6, `12`])
  expect(limits(``, ``, `woodpecker`)).toEqual([2, `4`])
  expect(limits(`1`, `1`)).toEqual([1, `1`])
  expect(limits(`6`, `13`)).toEqual([6, `4`])
  expect(limits(`7`, `9`)).toEqual([2, `9`])
  for (const invalid of [``, `0`, `-1`, `1.5`, `2x`, `1e0`, ` 3`]) {
    expect(limits(invalid, invalid)).toEqual([2, `4`])
  }
  expect(limits(`6`, `12`, `false`)).toEqual([2, undefined])
})

Deno.test("Woodpecker runs six groups together and serial groups alone at the end", async () => {
  const env = (name: string) => ({ CI: `woodpecker`, TEST_GROUPS: `6` })[name]
  let active = 0
  let peak = 0
  let completed = 0
  const parallel = GROUPS.filter((group) => !group.serial).length
  await runGroups(async (group) => {
    if (group.serial) {
      expect(active).toBe(0)
      expect(completed).toBeGreaterThanOrEqual(parallel)
    }
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    completed++
  }, env)
  expect(peak).toBe(6)
  expect(completed).toBe(GROUPS.length)
})

Deno.test("heavy and serial groups wait for CI's type check, and light ones run beside it", async () => {
  for (const groups of [`1`, `2`, `6`]) {
    const env = (name: string) => ({ CI: `woodpecker`, TEST_GROUPS: groups })[name]
    const types = Promise.withResolvers<void>()
    const beside: TestGroup[] = []
    const later: TestGroup[] = []
    let started = beside
    const done = runGroups(
      (group) => {
        started.push(group)
        return Promise.resolve(group)
      },
      env,
      () => types.promise,
    )
    // Every group ends at once, so all that may start has started by the next timer turn.
    await new Promise((resolve) => setTimeout(resolve, 0))
    started = later
    types.resolve()
    const { results, order } = await done
    expect(beside).toEqual(GROUPS.filter((group) => !group.heavy && !group.serial))
    expect(later).toEqual([
      ...GROUPS.filter((group) => group.heavy),
      ...GROUPS.filter((group) => group.serial),
    ])
    expect(results).toEqual(order)
  }
})

Deno.test("CI's check reports the tests beside a type check that fails or crashes", async () => {
  const dir = await Deno.makeTempDir()
  try {
    const scripts = `${dir}/infra/scripts`
    await Deno.mkdir(scripts, { recursive: true })
    await Deno.mkdir(`${dir}/libs`)
    for (const file of [`ci-files.ts`, `skipped-paths.ts`]) {
      await Deno.copyFile(new URL(`./${file}`, import.meta.url), `${scripts}/${file}`)
    }
    const checker = await Deno.readTextFile(new URL(`./type-check.ts`, import.meta.url))
    await Deno.writeTextFile(
      `${scripts}/type-check.ts`,
      checker.replace(/const sourceRoots = \[[^\]]*\]/, `const sourceRoots = ["libs"]`),
    )
    const runner = await Deno.readTextFile(new URL(`./test.ts`, import.meta.url))
    await Deno.writeTextFile(
      `${scripts}/test.ts`,
      runner.replace(
        `if (import.meta.main)`,
        `GROUPS.splice(0, GROUPS.length, { flags: [], paths: ["libs"] })
      if (import.meta.main)`,
      ),
    )
    await Deno.writeTextFile(`${dir}/libs/a.test.ts`, `Deno.test("a", () => {})`)
    await Deno.writeTextFile(`${dir}/libs/bad.ts`, `export const bad: string = 1`)
    for (const args of [[`init`, `-q`], [`add`, `.`]]) {
      expect((await new Deno.Command(`git`, { cwd: dir, args }).output()).success).toBe(true)
    }
    const run = async (script: string, ci: string, ...flags: string[]) => {
      const result = await new Deno.Command(`deno`, {
        cwd: dir,
        env: { CI: ci, CI_PIPELINE_EVENT: ``, CHECK_WORKSPACE_TYPES: `true`, NO_COLOR: `1` },
        args: [`run`, `-RE`, `--allow-run=git,timeout,deno`, ...flags, `infra/scripts/${script}`],
      }).output()
      const stderr = new TextDecoder().decode(result.stderr)
      return { code: result.code, output: new TextDecoder().decode(result.stdout) + stderr, stderr }
    }
    // In CI the test task runs the type check, so ts:check beside it does not run a second one.
    expect((await run(`type-check.ts`, `woodpecker`)).code).toBe(0)
    const ci = await run(`test.ts`, `woodpecker`)
    expect(ci.output).toContain(`TS2322`)
    expect(ci.output).toContain(`test: FAILED | 1 passed (0 steps) | 0 failed | type check failed`)
    expect(ci.code).toBe(1)
    expect(ci.output).not.toContain(`deno install --frozen`)
    // Elsewhere ts:check runs it, and the test task leaves it out.
    // https://github.com/spy4x/issuemill/issues/2831
    const node = `node_modules/.deno/@types+node@1/node_modules/@types/node`
    const index = `${node}/index.d.ts`
    await Deno.mkdir(`${dir}/${node}`, { recursive: true })
    await Deno.writeTextFile(`${dir}/${index}`, ``)
    const types = await run(`type-check.ts`, `false`)
    expect(types.stderr).toContain(`TS2322`)
    expect(types.code).toBe(1)
    expect(types.stderr).toContain(index)
    expect(types.stderr).toContain(`deno install --frozen`)
    expect(types.stderr).toContain(`docs/development.md#empty-declarations`)
    expect(await Deno.readTextFile(`${dir}/${index}`)).toBe(``)
    const denied = await run(`type-check.ts`, `false`, `--deny-read=node_modules/.deno`)
    expect(denied.code).toBe(1)
    expect(denied.stderr).toContain(`TS2322`)
    expect(denied.output).not.toContain(`deno install --frozen`)
    expect(denied.output).not.toContain(`NotCapable`)
    await Deno.writeTextFile(`${dir}/libs/bad.ts`, `export const good: string = "ok"`)
    const success = await run(`type-check.ts`, `false`)
    expect(success.code).toBe(0)
    expect(success.output).not.toContain(index)
    await Deno.writeTextFile(`${dir}/libs/bad.ts`, `export const bad: string = 1`)
    await Deno.writeTextFile(`${dir}/${index}`, `export {}`)
    await Deno.writeTextFile(`${dir}/${node}/empty.ts`, ``)
    await Deno.symlink(`empty.ts`, `${dir}/${node}/linked.d.ts`)
    const healthy = await run(`type-check.ts`, `false`)
    expect(healthy.code).toBe(1)
    expect(healthy.stderr).toContain(`TS2322`)
    expect(healthy.output).not.toContain(`deno install --frozen`)
    const tests = await run(`test.ts`, `false`)
    expect(tests.output).toContain(`test: ok | 1 passed`)
    expect(tests.code).toBe(0)

    await Deno.writeTextFile(`${scripts}/type-check.ts`, `throw new Error("checker crashed")`)
    const crash = await run(`test.ts`, `woodpecker`)
    expect(crash.output).toContain(`checker crashed`)
    expect(crash.output).toContain(`1 passed`)
    expect(crash.code).toBe(1)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("local preview follows imports across permission groups and falls back for unsafe inputs", async () => {
  const dir = await Deno.makeTempDir()
  try {
    const runner = await Deno.readTextFile(new URL(`./test.ts`, import.meta.url))
    await Deno.writeTextFile(
      `${dir}/test.ts`,
      runner.replace(
        `if (import.meta.main)`,
        `GROUPS.splice(0, GROUPS.length,
        { flags: ["--allow-read=libs"], paths: ["libs"] },
        { flags: [], paths: ["apps/api"], serial: true })
      if (import.meta.main)`,
      ),
    )
    await Deno.copyFile(new URL(`./ci-files.ts`, import.meta.url), `${dir}/ci-files.ts`)
    await Deno.mkdir(`${dir}/libs`)
    await Deno.mkdir(`${dir}/apps/api`, { recursive: true })
    const write = (path: string, body: string) => Deno.writeTextFile(`${dir}/${path}`, body)
    await write(`libs/source.ts`, `export const answer: string = 42`)
    await write(`libs/reexport.ts`, `export * from "./source.ts"`)
    await write(
      `libs/read.test.ts`,
      `import "./reexport.ts"
      Deno.test("read", () => { Deno.readTextFileSync("libs/source.ts") })`,
    )
    await write(
      `apps/api/direct.test.ts`,
      `import "../../libs/source.ts"
      Deno.test("direct", () => {})`,
    )
    await write(`libs/other.test.ts`, `Deno.test("other", () => { throw Error("full run") })`)
    await write(`libs/config.ts`, ``)
    await write(`libs/deleted.ts`, ``)
    for (const args of [[`init`, `-q`], [`add`, `.`]]) {
      expect((await new Deno.Command(`git`, { cwd: dir, args }).output()).success).toBe(true)
    }
    await Deno.remove(`${dir}/libs/deleted.ts`)
    const run = async (paths: string[], ci = `false`) => {
      const result = await new Deno.Command(`deno`, {
        cwd: dir,
        env: { CI: ci, CI_PIPELINE_EVENT: ``, CHECK_WORKSPACE_TYPES: `` },
        args: [`run`, `-E`, `--allow-run=git,timeout`, `test.ts`, `--affected`, ...paths],
      }).output()
      const output = new TextDecoder().decode(result.stdout) +
        new TextDecoder().decode(result.stderr)
      return { code: result.code, output }
    }
    const preview = await run([`./libs/source.ts`])
    expect(preview.output).toContain(`2 passed`)
    expect(preview.code).toBe(0)
    expect(preview.output).toContain(`2 of 3 test files ran`)
    expect(preview.output).toContain(`Preview only`)
    await write(`libs/source.ts`, `export const answer = 42`)
    await write(`libs/unused.ts`, ``)
    const empty = await run([`libs/unused.ts`])
    expect(empty.output).toContain(`No unit tests matched`)
    expect(empty.code).toBe(1)
    for (
      const path of [
        `libs/config.ts`,
        `libs/deleted.ts`,
        `missing.ts`,
        `deno.jsonc`,
        `libs/data.sql`,
      ]
    ) {
      const full = await run([`libs/source.ts`, path])
      expect(full.output).toContain(`full run`)
      expect(full.code).toBe(1)
    }
    expect((await run([`libs/source.ts`], `true`)).code).toBe(2)
    expect((await run([`libs/source.ts`], `woodpecker`)).code).toBe(2)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("skips type-checking only when CHECK_WORKSPACE_TYPES is true", () => {
  expect(checkFlags((name) => ({ CHECK_WORKSPACE_TYPES: `true` })[name])).toEqual([`--no-check`])
  expect(checkFlags(() => undefined)).toEqual([])
  expect(checkFlags((name) => ({ CHECK_WORKSPACE_TYPES: `false` })[name])).toEqual([])
})

Deno.test("gives a group that may only read files the two-minute limit", () => {
  expect(groupSeconds({ flags: [`--allow-read=docs`, `--allow-read=infra`], paths: [] })).toBe(120)
  expect(groupSeconds(groupOf(`tests/dockerignore.test.ts`)!)).toBe(120)
  expect(groupSeconds({ flags: [], paths: [] })).toBe(120)
})

Deno.test("keeps the 45-minute limit for a group that may do more than read files", () => {
  for (const flag of [`--allow-run=git`, `--allow-write`, `--allow-env=HOME`]) {
    expect(groupSeconds({ flags: [`--allow-read`, flag], paths: [] })).toBe(2700)
  }
  expect(groupSeconds(GROUPS[0])).toBe(2700)
})

Deno.test("says a group was probably paused only when over a minute past its limit", () => {
  expect(pausedNote(120, 120_000)).toBeUndefined()
  expect(pausedNote(120, 180_000)).toBeUndefined()
  expect(pausedNote(120, 7_200_000)).toBe(
    `The run was probably paused rather than hung: 120 minutes passed. Run it again.`,
  )
})

Deno.test("runs every test when a change is one the import graph cannot see", () => {
  const view = { path: `apps/spa/src/views/AuthView.tsx`, deleted: false }
  for (
    const path of [
      `deno.lock`,
      `deno.jsonc`,
      `apps/api/deno.json`,
      `package.json`,
      `.woodpecker/ci.yml`,
      `libs/server/db/migrations/2026_01_26_0001_init.sql`,
      `libs/server/engine-lessons/retro-brief.md`,
      `infra/backup/end-access.sql`,
      `libs/server/blog/seed-posts/admin-panel-for-every-feature.md`,
      `e2e/fixtures/app.ts`,
      `apps/mpa/testdata/post-figures/helpers.ts`,
      `infra/scripts/test.ts`,
      `infra/scripts/test-integration.ts`,
    ]
  ) expect(runAllReason([view, { path, deleted: false }])).toContain(path)
  expect(runAllReason([view])).toBeUndefined()
})

Deno.test("runs every test when no changed file is left to trace", () => {
  expect(runAllReason([])).toBe(`no changed file is left to trace`)
  expect(runAllReason([{ path: `libs/ui/old.tsx`, deleted: true }])).toBe(
    `no changed file is left to trace`,
  )
})

const largeDomFiles = [
  `libs/ui/groups/groups.test.tsx`,
  `apps/spa/src/views/GroupEditorView.test.tsx`,
  `libs/ui/profile/preferences.test.tsx`,
  `libs/ui/limits-screen.test.tsx`,
]

Deno.test("runs the largest DOM files one at a time alongside ordinary groups", () => {
  const dom = groupOf(largeDomFiles[0])!
  expect(dom.paths).toEqual(largeDomFiles)
  for (const file of largeDomFiles) {
    expect(groupOf(file)).toBe(dom)
    expect(GROUPS[0].ignore).toContain(file)
  }
  expect(dom.flags).toEqual(GROUPS[0].flags)
  expect(groupSeconds(dom)).toBe(2700)
  expect(GROUPS.filter((group) => group.serial)).toEqual([
    groupOf(`apps/spa/src/offline/index.test.ts`),
  ])
  expect(testArgs(dom)).not.toContain(`--parallel`)
  expect(testArgs(GROUPS[0])).toContain(`--parallel`)
  const related = [`--related=libs/ui/limits-screen.tsx`]
  expect(testArgs(dom, dom.paths, [], related)).toContain(related[0])
})

Deno.test("limits only the groups whose files depend on nothing but their imports", () => {
  // Every other group reads the source tree from disk or runs a program, so it always runs whole.
  // The fetch test reads only .woodpecker, and the age test only deno.jsonc and deno.lock: a change
  // to any of them runs every test.
  expect(GROUPS.filter(selectable).flatMap((group) => group.paths)).toEqual([
    ...GROUPS[0].paths,
    ...largeDomFiles,
    ...groupOf(`apps/spa/src/offline/index.test.ts`)!.paths,
    `libs/server/db/host-sql.test.ts`,
    `libs/server/engine-lessons/retro.test.ts`,
    `tests/dependency-age.test.ts`,
    `tests/stack-database.test.ts`,
    `tests/ci-git-fetch.test.ts`,
    `tests/load/group-plan.test.ts`,
  ])
  const related = [`--related=libs/ui/notes-screen.tsx`]
  expect(testArgs(GROUPS[0], GROUPS[0].paths, [], related)).toContain(related[0])
  const scan = groupOf(`tests/ui-boundary.test.ts`)!
  expect(testArgs(scan, scan.paths, [], related)).not.toContain(related[0])
})

Deno.test("gives the app and timing groups their own lock names, still selectable", () => {
  const preload = `--preload=infra/scripts/test-locks.ts`
  expect(testArgs(GROUPS[0])).toContain(preload)
  expect(testArgs(groupOf(`apps/spa/src/offline/index.test.ts`)!)).toContain(preload)
  expect(runsAll(`infra/scripts/test-locks.ts`)).toBe(true)
  // A preload the import graph cannot see, and whose change runs no full run, keeps a group whole.
  expect(selectable({ flags: [`--preload=infra/scripts/other.ts`], paths: [] })).toBe(false)
})

// The child process of `deno test --parallel` holds one lock table for all its files.
Deno.test("lets two test files hold the same lock name at once", async () => {
  const dir = await Deno.makeTempDir()
  try {
    // Each file holds the lock until it sees that the other holds it too.
    const file = (mine: string, other: string, body: string) =>
      Deno.writeTextFile(
        `${dir}/${mine}.test.ts`,
        `Deno.test("holds ${mine}", async () => {
          const deadline = AbortSignal.timeout(20_000)
          await navigator.locks.request("offline-outbox:7", async () => {
            await Deno.writeTextFile("${dir}/${mine}", "")
            while (!await Deno.stat("${dir}/${other}").then(() => true, () => false)) {
              deadline.throwIfAborted()
              await new Promise((resolve) => setTimeout(resolve, 50))
            }
            ${body}
          })
        })`,
      )
    await file(`first`, `second`, ``)
    // The call with options, on a name this file already holds: real locks still exclude.
    await file(
      `second`,
      `first`,
      `await navigator.locks.request("offline-outbox:7", { ifAvailable: true }, (lock) => {
        if (lock) throw new Error("the file's own lock did not exclude")
      })`,
    )
    const root = new URL(`../../`, import.meta.url).pathname
    const result = await new Deno.Command(`deno`, {
      env: { DENO_JOBS: `2` },
      args: [
        `test`,
        `--no-check`,
        `--frozen`,
        `--parallel`,
        `--allow-read`,
        `--allow-write`,
        `--config=${root}deno.jsonc`,
        `--preload=${root}infra/scripts/test-locks.ts`,
        `${dir}/first.test.ts`,
        `${dir}/second.test.ts`,
      ],
    }).output()
    const output = new TextDecoder().decode(result.stdout) +
      new TextDecoder().decode(result.stderr)
    expect(output).toContain(`2 passed`)
    expect(result.success).toBe(true)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

const warning = (name: string, after = `1m0s`) => `'${name}' has been running for over (${after})`

for (
  const [when, lines, names] of [
    [`no test warned`, [`./a.test.ts => quick ... ok (3ms)`], []],
    [`a parallel run`, [warning(`stuck one`), warning(`stuck two`)], [`stuck one`, `stuck two`]],
    [`a serial line`, [`stuck ...${warning(`stuck`)}`], [`stuck`]],
    [
      `colour`,
      [`\x1b[0m\x1b[1m\x1b[33m'stuck' has been running for over \x1b[0m\x1b[38;5;245m(1m0s)\x1b[0m`],
      [`stuck`],
    ],
    [`repeated warnings`, [warning(`stuck`), warning(`stuck`, `2m0s`)], [`stuck`]],
    [`an apostrophe`, [`it's slow ...${warning(`it's slow`)}`, warning(`it's`)], [
      `it's slow`,
      `it's`,
    ]],
    [`a slow test that passed`, [warning(`slow`), `./a.test.ts => slow ... ok (1m3s)`], []],
    [`a slow test that failed`, [warning(`slow`), `slow ... FAILED (1m3s)`], []],
    [
      `a slow serial test that passed`,
      [`slow ...${warning(`slow`)}`, warning(`slow`, `2m0s`), ` ok (2m3s)`],
      [],
    ],
    [
      `a serial step that passed under its hung test`,
      [`parent ...`, `  child ...${warning(`parent`)}`, ` ok (1m3s)`],
      [`parent`],
    ],
    [
      `a parallel step that passed under its hung test`,
      [warning(`parent`), `./a.test.ts => parent ... child ... ok (1m3s)`],
      [`parent`],
    ],
    [
      `two files with one name, one finished`,
      [warning(`same`), warning(`same`), `./a.test.ts => same ... ok (1m3s)`],
      [`same`],
    ],
    [
      `two files with one name, both finished`,
      [
        warning(`same`),
        warning(`same`),
        `./a.test.ts => same ... ok (1m3s)`,
        `./b.test.ts => same ... ok (1m4s)`,
      ],
      [],
    ],
    [
      `a quick namesake that passed beside the hung test`,
      [warning(`same`), `./b.test.ts => same ... ok (3ms)`],
      [`same`],
    ],
    [
      `a warning after a namesake's result`,
      [warning(`same`), `./b.test.ts => same ... ok (1m3s)`, warning(`same`, `2m0s`)],
      [`same`],
    ],
    [`output that only quotes the words`, [`log: it says ' has been running for over (`], []],
  ] as const
) {
  Deno.test(`names the tests still running after ${when}`, () => {
    expect(unfinishedTests(lines.join(`\n`))).toEqual(names)
  })
}

Deno.test("reads changed and deleted files from git's name-status output", () => {
  expect(changesOf(`M\0apps/a.ts\0D\0libs/b.ts\0A\0c d.ts\0`)).toEqual([
    { path: `apps/a.ts`, deleted: false },
    { path: `libs/b.ts`, deleted: true },
    { path: `c d.ts`, deleted: false },
  ])
  expect(changesOf(``)).toEqual([])
})

Deno.test("tests only what a pull request's changes reach, against its target's tip", async () => {
  const { flags, note, calls } = await related(
    PR,
    `M\0apps/spa/src/views/AuthView.tsx\0D\0libs/ui/old.tsx\0`,
  )
  // A deleted file is no module to trace; the files that imported it changed too.
  expect(flags).toEqual([`--related=apps/spa/src/views/AuthView.tsx`])
  expect(note).toBe(`only the tests whose imports reach the 2 changed files run`)
  // The clone step fetched the target branch; this step only diffs against it, with no network.
  expect(calls).toEqual([
    [`diff`, `--name-status`, `--no-renames`, `-z`, `refs/remotes/origin/main`, `HEAD`],
  ])
})

Deno.test("tests everything without asking git when the run is not a pull request's", async () => {
  for (
    const env of [
      {},
      { CI_PIPELINE_EVENT: `push`, CI_COMMIT_TARGET_BRANCH: `main` },
      { CI_PIPELINE_EVENT: `cron`, CI_COMMIT_TARGET_BRANCH: `main` },
      { CI_PIPELINE_EVENT: `tag`, CI_COMMIT_TARGET_BRANCH: `main` },
      { CI_PIPELINE_EVENT: `pull_request_metadata`, CI_COMMIT_TARGET_BRANCH: `main` },
      { CI_PIPELINE_EVENT: `pull_request` },
    ]
  ) {
    expect(await related(env, `M\0apps/a.ts\0`)).toEqual({ flags: [], calls: [] })
  }
})

Deno.test("tests everything on a pull request whose changes the imports cannot trace", async () => {
  for (
    const [diff, note] of [
      [``, `no changed file is left to trace`],
      [`M\0deno.lock\0M\0apps/a.ts\0`, `deno.lock changed, which the import graph cannot see`],
    ] as const
  ) expect(await related(PR, diff)).toMatchObject({ flags: [], note: `every test runs: ${note}` })
})

Deno.test("fails a pull request's run when git cannot list its changes", async () => {
  const error = new Error(`git diff failed: bad revision 'refs/remotes/origin/main'`)
  await expect(related(PR, error)).rejects.toThrow(
    `cannot find the files this pull request changed: ${error.message}`,
  )
})

Deno.test("counts each test file that ran once, and the ones skipped", () => {
  const output = [
    `\x1b[0m\x1b[38;5;245mrunning 2 tests from ./a.test.ts\x1b[0m`,
    `running 1 test from ./b.test.ts`,
    `running 0 tests from ./c.test.ts`,
    `a test that prints running 1 test from ./d.test.ts ... ok (1ms)`,
    `running 2 tests from ./a.test.ts`,
    // Under --parallel, deno test names each test's file instead.
    `\x1b[0m\x1b[38;5;245m./e.test.ts =>\x1b[0m one ... ok (1ms)`,
    `./e.test.ts => two ... ok (1ms)`,
    `./a.test.ts => three ... ok (1ms)`,
    `fails => ./f.test.ts:2:6`,
  ].join(`\n`)
  expect(filesRun(output)).toBe(4)
  expect(filesLine(`test`, 3, 10)).toBe(
    `test: 3 of 10 test files ran; 7 skipped, their imports reach no change`,
  )
})

Deno.test("runs a file with the permissions of the group that tests it", () => {
  const website = groupOf(`./apps/mpa/routes/index.test.ts`)!
  expect(website.flags).toEqual([
    `--allow-env=DENO_DEPLOYMENT_ID,GITHUB_SHA,CI_COMMIT_SHA`,
    `--allow-read=.`,
  ])
  expect(groupOf(`libs/ui/notes/notes.test.tsx`)).toBe(GROUPS[0])
  expect(groupOf(`tests/no-uuid-v4.test.ts`)!.flags).toContain(
    `--allow-run=git`,
  )
  // A folder that only starts like a group's folder is not in it.
  expect(groupOf(`apps/mpa-old/x.test.ts`)).toBeUndefined()
  expect(groupOf(`docs/x.test.ts`)).toBeUndefined()
})

Deno.test("passes a filter and its value to deno test, never as a path", () => {
  const file = `libs/server/engine-queue/release-tag.test.ts`
  expect(splitArgs([file, `--filter`, `held`])).toEqual({
    flags: [`--filter`, `held`],
    paths: [file],
    dryRun: false,
  })
  expect(splitArgs([`--filter=held`, file])).toEqual({
    flags: [`--filter=held`],
    paths: [file],
    dryRun: false,
  })
  expect(splitArgs([`--filter`, `held`])).toEqual({
    flags: [`--filter`, `held`],
    paths: [],
    dryRun: false,
  })
  expect(splitArgs([`--filter`])).toEqual({ flags: [`--filter`], paths: [], dryRun: false })
  expect(splitArgs([file, `--parallel`, `apps`])).toEqual({
    flags: [`--parallel`],
    paths: [file, `apps`],
    dryRun: false,
  })
})

Deno.test("fails a filter that selects no test, as one naming only an it() in a describe() does", () => {
  const missed = `\x1b[0m\x1b[32mok\x1b[0m | 0 passed | 0 failed | 1 filtered out \x1b[0m(15ms)`
  expect(filterMissed(missed)).toBe(true)
  expect(filterMissed(`ok | 1 passed (2 steps) | 0 failed | 1 filtered out (12ms)`)).toBe(false)
  expect(filterMissed(`ok | 0 passed | 0 failed | 1 ignored | 2 filtered out (9ms)`)).toBe(false)
  expect(filterMissed(`ok | 3 passed | 0 failed (1s)`)).toBe(false)
})

for (
  const [name, flags, phases, failure, timeout] of [
    [`checks before running`, [`--filter`, `held`], [`check`, `run`]],
    [`stops after a failed check`, [], [`check`], `check`],
    [`reports a failed test`, [], [`check`, `run`], `run`],
    [`names a type check timeout`, [], [`check`], `check`, `type check`],
    [`names a test timeout`, [], [`check`, `run`], `run`, `test execution`],
    [`respects --no-check`, [`--no-check`], [`single`]],
    [`respects --no-run`, [`--no-run`], [`single`]],
    [`checks remote types once`, [`--check=all`], [`check`, `run`]],
    [`keeps a literal --no-run filter`, [`--filter`, `--no-run`], [`check`, `run`]],
    [`keeps a literal --no-check filter`, [`--filter`, `--no-check`], [`check`, `run`]],
  ] as const
) {
  Deno.test(`scoped harness ${name} and continues to the next group`, async () => {
    const file = `libs/server/engine-runs/harness.test.ts`
    const sibling = `i18n/i18n.test.ts`
    const group = groupOf(file)!
    const next = groupOf(sibling)!
    const calls: unknown[] = []
    using errors = stub(console, `error`, () => {})
    const code = await runPaths([file, sibling], [...flags], (args, mode, seconds) => {
      const success = !failure || phases[calls.length] !== failure
      calls.push({ args, mode, seconds })
      return Promise.resolve({
        success,
        output: ``,
        timeoutOutput: !success && timeout ? `` : undefined,
      })
    })
    expect(code).toBe(failure ? 1 : 0)
    expect(calls).toEqual([
      ...phases.map((phase) => ({
        args: testArgs(
          group,
          [file],
          phase === `check`
            ? [`--no-run`, ...flags]
            : phase === `run`
            ? [`--no-check`, ...flags.filter((flag) => flag !== `--check=all`)]
            : [...flags],
        ),
        mode: `scoped`,
        seconds: phase === `check` ? 2700 : 120,
      })),
      { args: testArgs(next, [sibling], [...flags]), mode: `scoped`, seconds: groupSeconds(next) },
    ])
    if (timeout) expect(errors.calls.flatMap((call) => call.args).join(` `)).toContain(timeout)
  })
}

/** Calls `runPaths` on `paths` with a `deno` that prints each group's `outputs` in turn. */
async function filtered(paths: string[], outputs: string[]) {
  const errors: unknown[] = []
  const error = stub(console, `error`, (...args) => void errors.push(...args))
  try {
    const run = () => Promise.resolve({ success: true, output: outputs.shift() ?? `` })
    return { code: await runPaths(paths, [`--filter`, `held`], run), errors }
  } finally {
    error.restore()
  }
}

Deno.test("fails a run whose filter selects no test in any file, and says why", async () => {
  const missed = `ok | 0 passed | 0 failed | 3 filtered out (9ms)`
  const { code, errors } = await filtered([`apps/api/a.test.ts`, `infra/scripts/b.test.ts`], [
    missed,
    missed,
  ])
  expect(code).toBe(1)
  expect(errors).toEqual([FILTER_MISSED])
})

Deno.test("passes a run whose filter selects a test in one group of its files only", async () => {
  const { code, errors } = await filtered([`apps/api/a.test.ts`, `infra/scripts/b.test.ts`], [
    `ok | 0 passed | 0 failed | 3 filtered out (9ms)`,
    `ok | 1 passed | 0 failed | 2 filtered out (9ms)`,
  ])
  expect(code).toBe(0)
  expect(errors).toEqual([])
})

Deno.test("runs each large DOM file under a requested folder once in its own group", async () => {
  const [groups, editor, preferences, limits] = largeDomFiles
  const cases = [
    [`./libs/ui/`, [`./${groups}`], [groups, preferences, limits]],
    [`apps/spa/src/views`, [], [editor]],
  ] as const
  for (const [folder, extra, files] of cases) {
    const commands: string[][] = []
    const code = await runPaths([folder, ...extra], [], (args) => {
      commands.push(args)
      return Promise.resolve({ success: true, output: `` })
    })
    expect(code).toBe(0)
    expect(commands).toEqual([
      testArgs(GROUPS[0], [folder]),
      testArgs(groupOf(groups)!, [...files]),
    ])
  }
})

Deno.test("names the test files no group runs, but not those another task runs", () => {
  expect(ungrouped([
    `./tests/x.test.ts`,
    `./libs/ui/notes/notes.test.tsx`,
    `./tests/integration/notes.test.ts`,
    `./tests/files/store.test.ts`,
    `./docs/y.test.tsx`,
  ])).toEqual([`./tests/x.test.ts`, `./docs/y.test.tsx`])
})

Deno.test("leaves the video cut's ffmpeg flow out of the unit groups, and keeps its unit tests in", () => {
  expect(groupOf(`infra/scripts/video-cut-flow.test.ts`)).toBeUndefined()
  expect(groupOf(`infra/scripts/video-cut.test.ts`)!.paths).toEqual([`infra/scripts`])
  expect(groupOf(`infra/scripts/video-cut-lib.test.ts`)!.paths).toEqual([`infra/scripts`])
})

Deno.test("runs ordinary groups in parallel with exclusions and timing tests alone", () => {
  expect(testArgs(groupOf(`apps/mpa`)!, [`apps/mpa/a.test.ts`], [`--filter=x`])).toEqual([
    `test`,
    `--no-prompt`,
    `--parallel`,
    `--allow-env=DENO_DEPLOYMENT_ID,GITHUB_SHA,CI_COMMIT_SHA`,
    `--allow-read=.`,
    `--ignore=apps/mpa/changelog-start.test.ts`,
    `--filter=x`,
    `apps/mpa/a.test.ts`,
  ])
  // A test that counts timer turns runs alone, not beside the workers of the app group.
  const timing = groupOf(`apps/spa/src/offline/index.test.ts`)!
  expect(timing.serial).toBe(true)
  expect(testArgs(timing)).not.toContain(`--parallel`)
  expect(testArgs(GROUPS[0]).join(` `)).toContain(`apps/spa/src/offline/index.test.ts`)
})

Deno.test("adds up the tests, steps and failures of every group's summary", () => {
  const output = [
    `\x1b[0m\x1b[32mok\x1b[0m | 817 passed (4744 steps) | 0 failed \x1b[0m\x1b[38;5;245m(3m35s)\x1b[0m`,
    `a test whose name says 5 passed ... ok (1ms)`,
    `FAILED | 2 passed (1 step) | 1 failed (13ms)`,
    `ok | 3 passed | 0 failed | 1 ignored (1s)`,
  ].join(`\n`)
  expect(totalsOf(output)).toEqual({
    passed: 822,
    failed: 1,
    ignored: 1,
    steps: 4745,
  })
})

Deno.test(`prints what a passing group skipped and how to run it`, () => {
  const output = [
    `Check a.test.ts`,
    `\x1b[33mSkipped: the image tests. Install: apt-get install example\x1b[0m`,
    `reads a page with the text Skipped: nothing ... ok (1ms)`,
    `ok | 3 passed | 0 failed | 1 ignored (1s)`,
  ].join(`\n`)
  expect(skipNotes(output)).toEqual([
    `Skipped: the image tests. Install: apt-get install example`,
  ])
})

Deno.test("prints a failed test with its output, and drops the tests that passed", () => {
  const output = [
    `running 3 tests from ./a.test.ts`,
    `passes noisily ...`,
    `------- output -------`,
    `noise`,
    `----- output end -----`,
    `passes noisily ... \x1b[32mok\x1b[0m (1ms)`,
    `fails ...`,
    `------- post-test output -------`,
    `context before failure`,
    `----- post-test output end -----`,
    `fails ... FAILED (2ms)`,
    `quiet ... ok (0ms)`,
    ``,
    ` ERRORS `,
    `fails => ./a.test.ts:2:6`,
    `error: Error: boom`,
  ].join(`\n`)
  expect(failuresOf(output).split(`\n`)).toEqual([
    `------- post-test output -------`,
    `context before failure`,
    `----- post-test output end -----`,
    `fails ... FAILED (2ms)`,
    ``,
    ` ERRORS `,
    `fails => ./a.test.ts:2:6`,
    `error: Error: boom`,
  ])
})

Deno.test("title edits trace changed files present in the checkout and fall back on uncertain inputs", async () => {
  const edit = (files: string) =>
    related({
      CI_PIPELINE_EVENT: `pull_request_metadata`,
      CI_COMMIT_TARGET_BRANCH: `main`,
      CI_PIPELINE_FILES: files,
    }, `apps/a.ts\0other.ts\0`)
  expect((await edit(`["apps/a.ts"]`)).flags).toEqual([`--related=apps/a.ts`])
  for (const files of [`[]`, `broken`, `["apps/a.ts","deno.lock"]`, `["old.ts","apps/a.ts"]`]) {
    expect((await edit(files)).flags).toEqual([])
  }
})

Deno.test("--runs-all reads NUL-delimited paths from stdin and reports whether any matches", async () => {
  const run = async (stdin: string) => {
    const child = new Deno.Command(`deno`, {
      args: [`run`, `--no-config`, `--no-lock`, `infra/scripts/test.ts`, `--runs-all`],
      stdin: `piped`,
      stdout: `piped`,
      stderr: `piped`,
    }).spawn()
    const writer = child.stdin.getWriter()
    await writer.write(new TextEncoder().encode(stdin))
    await writer.close()
    const output = await child.output()
    expect(output.code).toBe(0)
    return new TextDecoder().decode(output.stdout).trim()
  }

  expect(await run(`deno.lock\0`)).toBe(`true`)
  expect(await run(`libs/ui/deno.json\0`)).toBe(`true`)
  expect(await run(`docs/readme.md\0`)).toBe(`false`)
  expect(await run(``)).toBe(`false`)
  expect(await run(`docs/readme.md\0infra/scripts/db-schema.ts\0`)).toBe(`true`)
})
