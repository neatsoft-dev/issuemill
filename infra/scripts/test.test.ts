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
  groupOf,
  GROUPS,
  relatedFlags,
  runAllReason,
  runEnv,
  runPaths,
  selectable,
  splitArgs,
  testArgs,
  totalsOf,
  ungrouped,
} from "./test.ts"

const PR = { CI_PIPELINE_EVENT: `pull_request`, CI_COMMIT_TARGET_BRANCH: `main` }

Deno.test("only real related integration runs report file counts", async () => {
  const dir = await Deno.makeTempDir()
  try {
    for (const name of [`test.ts`, `ci-files.ts`, `test-integration.ts`]) {
      await Deno.copyFile(new URL(name, import.meta.url), `${dir}/${name}`)
    }
    const file = `tests/integration/example.test.ts`
    await Deno.mkdir(`${dir}/tests/integration`, { recursive: true })
    await Deno.writeTextFile(`${dir}/${file}`, `Deno.test("example", () => {})`)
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
    expect(await run(file, [`--no-run`])).toEqual(dry)
    expect(await run(file, [file, `--no-run`])).toEqual(dry)
    expect(await run(``, [`--no-run`, `--no-run`])).toEqual(dry)
    expect(await run(file, [`--no-run`, `missing.test.ts`], 1)).toEqual(dry)
    expect(await run(file)).toContain(filesLine(`test:integration`, 1, 1))
    expect(await run(`other.ts`)).toContain(filesLine(`test:integration`, 0, 1))
    expect(await run(file, [file])).toEqual([])
    expect(await run(``)).toEqual([])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

// Exercise each entry point in a one-group checkout. The child's own exit bounds a broken runner.
for (const mode of [`summary`, `scoped`, `integration`]) {
  Deno.test(`${mode} deadline fails a hung test and names it with its last output`, async () => {
    const dir = await Deno.makeTempDir()
    try {
      const file = `stuck.test.ts`
      const runner = await Deno.readTextFile(new URL(`./test.ts`, import.meta.url))
      await Deno.writeTextFile(
        `${dir}/test.ts`,
        runner.replace(`GROUP_SECONDS = 1800`, `GROUP_SECONDS = 1`).replace(
          `if (import.meta.main)`,
          `GROUPS.splice(0, GROUPS.length, { flags: [], paths: ["${file}"] })
          if (import.meta.main)`,
        ),
      )
      for (const name of [`ci-files.ts`, `test-integration.ts`]) {
        await Deno.copyFile(new URL(name, import.meta.url), `${dir}/${name}`)
      }
      await Deno.writeTextFile(
        `${dir}/${file}`,
        `Deno.test("stuck", async () => {
          // Fill stderr with module loader debug logs before the stdout marker.
          for (let i = 0; i < 32; i++) await import("data:text/javascript,void " + i)
          console.log("Check last marker")
          setTimeout(() => Deno.exit(0), 4000)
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
      expect(output).toContain(`Timed out after 1s: deno test`)
      expect(output).toContain(file)
      expect(output).toContain(`Check last marker`)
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

Deno.test("limits deno to 4 jobs only when CI is true", () => {
  expect(runEnv((name) => ({ CI: `true` })[name])).toEqual({ DENO_JOBS: `4` })
  expect(runEnv(() => undefined)).toBeUndefined()
  expect(runEnv((name) => ({ CI: `false` })[name])).toBeUndefined()
})

Deno.test("skips type-checking only when CHECK_WORKSPACE_TYPES is true", () => {
  expect(checkFlags((name) => ({ CHECK_WORKSPACE_TYPES: `true` })[name])).toEqual([`--no-check`])
  expect(checkFlags(() => undefined)).toEqual([])
  expect(checkFlags((name) => ({ CHECK_WORKSPACE_TYPES: `false` })[name])).toEqual([])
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
      `libs/server/db/schema.sql`,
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

Deno.test("limits only the groups whose files depend on nothing but their imports", () => {
  // Every other group reads the source tree from disk or runs a program, so it always runs whole.
  // The fetch test reads only .woodpecker, whose change runs every test.
  expect(GROUPS.filter(selectable).flatMap((group) => group.paths)).toEqual([
    ...GROUPS[0].paths,
    ...groupOf(`apps/spa/src/offline/index.test.ts`)!.paths,
    `apps/api/services/db-direct.test.ts`,
    `tests/ci-git-fetch.test.ts`,
    `tests/load/group-plan.test.ts`,
  ])
  const related = [`--related=libs/ui/notes-screen.tsx`]
  expect(testArgs(GROUPS[0], GROUPS[0].paths, [], related)).toContain(related[0])
  const scan = groupOf(`tests/ui-boundary.test.ts`)!
  expect(testArgs(scan, scan.paths, [], related)).not.toContain(related[0])
})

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
  expect(groupOf(`libs/ui/notes.test.tsx`)).toBe(GROUPS[0])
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
  })
  expect(splitArgs([`--filter=held`, file])).toEqual({ flags: [`--filter=held`], paths: [file] })
  expect(splitArgs([`--filter`, `held`])).toEqual({ flags: [`--filter`, `held`], paths: [] })
  expect(splitArgs([file, `--parallel`, `apps`])).toEqual({
    flags: [`--parallel`],
    paths: [file, `apps`],
  })
})

Deno.test("fails a filter that selects no test, as one naming only an it() in a describe() does", () => {
  const missed = `\x1b[0m\x1b[32mok\x1b[0m | 0 passed | 0 failed | 1 filtered out \x1b[0m(15ms)`
  expect(filterMissed(missed)).toBe(true)
  expect(filterMissed(`ok | 1 passed (2 steps) | 0 failed | 1 filtered out (12ms)`)).toBe(false)
  expect(filterMissed(`ok | 0 passed | 0 failed | 1 ignored | 2 filtered out (9ms)`)).toBe(false)
  expect(filterMissed(`ok | 3 passed | 0 failed (1s)`)).toBe(false)
})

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

Deno.test("names the test files no group runs, but not those another task runs", () => {
  expect(ungrouped([
    `./tests/x.test.ts`,
    `./libs/ui/notes.test.tsx`,
    `./tests/integration/notes.test.ts`,
    `./tests/files/store.test.ts`,
    `./docs/y.test.tsx`,
  ])).toEqual([`./tests/x.test.ts`, `./docs/y.test.tsx`])
})

Deno.test("runs every group in parallel but the serial one, with its ignored files left out", () => {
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
