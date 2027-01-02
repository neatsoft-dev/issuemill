/**
 * `.githooks/pre-push` in a git repository of its own, pushing to a bare remote in a temp folder.
 * A fake `deno` first on PATH records each call and exits with the status the push asks for; its
 * `install` fails while the log holds no more installs than `FAKE_DENO_INSTALL_FAILS`, then passes.
 * A fake `sleep` there too logs its argument and returns at once, so the install's retries cost
 * no time.
 * With `FAKE_DENO_RED` set, only that task (or `check`, the type check) fails instead, printing
 * `FAKE_DENO_RED_OUTPUT`, on
 * stderr for `lint:check` and on stdout for the others. The repository holds the real
 * `infra/scripts/heavy.sh`, pointed at a fake limiter that counts its slots. The fake reports Deno
 * `HOST_DENO`, and its `upgrade` writes a fake pinned binary into the push's XDG_CACHE_HOME. It
 * also logs each call's arguments one by one, so a test sees how the hook split them.
 */
import { ELSEWHERE } from "../infra/scripts/test.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"

const HOOK = new URL(`../.githooks/pre-push`, import.meta.url)
const HEAVY = new URL(`../infra/scripts/heavy.sh`, import.meta.url)
/** The Deno version the fake `deno` reports, as on a host newer than the pinned 2.9.7. */
const HOST_DENO = `2.9.9`

// Only hook helpers run on real Deno. The depth variable stops recursion. SLOT says whether
// the call ran inside the fake limiter's slot. `--version` answers HOST_DENO unlogged. `upgrade`
// writes a pinned binary to its --output path, unless FAKE_DENO_UPGRADE_FAILS is set: a script
// that runs this fake with FAKE_DENO_PINNED set, so its calls are logged as `pinned <version>: …`.
const FAKE_DENO = `#!/bin/sh
if [ "$1" = --version ]; then
  version=$FAKE_DENO_PINNED
  [ -n "$version" ] || version=${HOST_DENO}
  echo "deno $version (stable, release, x86_64-unknown-linux-gnu)"
  exit 0
fi
[ -n "$FAKE_DENO_DEPTH" ] && exit 99
export FAKE_DENO_DEPTH=1
case "$*" in
  "run "*" infra/scripts/task-descriptions.ts "*)
    # A cold cache has the parser only after the install.
    grep -q '^install --frozen ' "$FAKE_DENO_LOG" || exit 1
    exec "$REAL_DENO" "$@"
    ;;
  "run "*" infra/scripts/early-guards.ts")
    [ ! -f infra/scripts/early-guards.ts ] || exec "$REAL_DENO" "$@"
    [ "$FAKE_DENO_RED" = early-guards ] || exit 0
    echo "$FAKE_DENO_RED_OUTPUT" >&2
    exit 1
    ;;
esac
pinned=
[ -n "$FAKE_DENO_PINNED" ] && pinned="pinned $FAKE_DENO_PINNED: "
printf '%s%s LANG=%s LC_ALL=%s GIT_DIR=%s SLOT=%s\\n' "$pinned" "$*" "$LANG" "$LC_ALL" \\
  "$GIT_DIR" "$FAKE_HEAVY_SLOT" >> "$FAKE_DENO_LOG"
printf '<%s>' "$@" >> "$FAKE_DENO_ARGS_LOG"
echo >> "$FAKE_DENO_ARGS_LOG"
if [ "$1" = upgrade ]; then
  [ -n "$FAKE_DENO_UPGRADE_FAILS" ] && exit 1
  while [ $# -gt 0 ]; do
    case $1 in --version) version=$2 ;; --output) output=$2 ;; esac
    shift
  done
  printf '#!/bin/sh\\nexport FAKE_DENO_PINNED=%s\\nexec %s "$@"\\n' "$version" "$0" > "$output"
  chmod +x "$output"
  exit 0
fi
if [ "$1" = install ]; then
  [ "$(grep -c '^install' "$FAKE_DENO_LOG")" -gt "$FAKE_DENO_INSTALL_FAILS" ]
  exit
fi
if [ -n "$FAKE_DENO_SIGNAL" ] && [ "$2" = fmt:check ]; then
  if [ -n "\${TMPDIR:-}" ]; then ls -1 "$TMPDIR" > "$FAKE_HOOK_BEFORE_FILE"; fi
  kill "-$FAKE_DENO_SIGNAL" "$(cat "$FAKE_HOOK_PID_FILE")"
  /bin/sleep 0.2
  exit 0
fi
[ -n "$FAKE_DENO_EDIT" ] && echo edited >> "$FAKE_DENO_EDIT"
# As a test making a scratch repository does: with the hook's GIT_DIR it hits the pushing one.
git init -q "$FAKE_DENO_SCRATCH" || exit 98
if [ -n "$FAKE_DENO_RED" ]; then
  [ "$2" = "$FAKE_DENO_RED" ] || [ "$1" = "$FAKE_DENO_RED" ] || exit 0
  # deno lint reports on stderr.
  if [ "$2" = lint:check ]; then printf '%s\\n' "$FAKE_DENO_RED_OUTPUT" >&2
  else printf '%s\\n' "$FAKE_DENO_RED_OUTPUT"; fi
  exit 1
fi
exit "$FAKE_DENO_STATUS"
`

// The limiter heavy.sh runs when HEAVY_SH names it: logs one line per slot. With FAKE_HEAVY_EXIT
// set, it exits with that code without running the command, as the real one does with 75.
const FAKE_HEAVY = `#!/bin/sh
[ -n "$FAKE_HEAVY_EXIT" ] && exit "$FAKE_HEAVY_EXIT"
echo slot >> "$FAKE_HEAVY_LOG"
export FAKE_HEAVY_SLOT=1
exec "$@"
`

const FAKE_SLEEP = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_SLEEP_LOG"
`

// Logs its arguments and runs the command; while the log holds no more calls than
// FAKE_TIMEOUT_KILLS, it exits 124 without running it instead, as a deadline killing a stall does.
const FAKE_TIMEOUT = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_TIMEOUT_LOG"
[ "$(wc -l < "$FAKE_TIMEOUT_LOG")" -gt "$FAKE_TIMEOUT_KILLS" ] || exit 124
[ "$1" != -k ] || shift 2
shift
exec "$@"
`

const call = (task: string, slot = ``) =>
  `task ${task} LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 GIT_DIR= SLOT=${slot}`
/** The scoped check's type check of `files`, outside any heavy.sh slot. */
const typeCheck = (...files: string[]) =>
  `check --quiet ${files.join(` `)} LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 GIT_DIR= SLOT=`
/** The scoped check's run of the test files `files`. */
const testRun = (...files: string[]) => call(`test ${files.join(` `)}`)
/** The scoped check's whole-repository parts, outside any heavy.sh slot. */
const SCOPED_CHECK = [`fmt:check`, `lint:check`, `only:check`].map((task) => call(task))
const config = parse(await Deno.readTextFile(new URL(`../deno.jsonc`, import.meta.url))) as {
  tasks: { [`check:all`]: { command: string } }
}
/** Every task `check:all` runs in deno.jsonc, in its order. */
const PARTS = config.tasks[`check:all`].command.split(`check.ts `)[1].split(` `)
/** The full check's calls: each part, in one heavy.sh slot. */
const FULL_CHECK = PARTS.map((task) => call(task, `1`))
const FORMAT_CHECK = call(`fmt:check`)
const FROZEN_INSTALL = `install --frozen LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 GIT_DIR= SLOT=`
/** The fake timeout's arguments for one install attempt: 300 seconds, as in CI. */
const DEADLINE = `300 deno install --frozen`

interface Repo {
  /** The work tree's path. */
  work: string
  /**
   * Runs git in the work tree, or in `cwd`; `checkStatus` is what the fake `deno task` exits with,
   * and the fake appends a line to the file `editDuringCheck` while it runs.
   */
  git(
    args: string[],
    checkStatus?: number,
    cwd?: string,
    editDuringCheck?: string,
  ): Promise<{ code: number; output: string }>
  /** The fake deno's calls other than `install`, one line each. */
  calls(): Promise<string[]>
  /** The fake deno's calls, one line each, every argument in angle brackets: `<task><test>`. */
  args(): Promise<string[]>
  /** The fake deno's `install` calls, one line each. */
  installs(): Promise<string[]>
  /** Makes the fake `deno install --frozen` fail from now on, as a stale `deno.lock` does. */
  staleLock(): void
  /** Makes the fake `deno install --frozen` fail `times` times, as a network blip does, then pass. */
  flakyInstall(times: number): void
  /** The fake sleep's arguments, one per call. */
  sleeps(): Promise<string[]>
  /** The fake timeout's arguments, one line per call. */
  deadlines(): Promise<string[]>
  /** Makes the next `times` attempts stall until their deadline kills them, then pass. */
  stalledInstall(times: number): void
  /** From now on only `deno task <task>` fails, printing `output`; the other tasks pass. */
  red(task: string, output: string): void
  /** Makes the fake limiter exit with `code` from now on, without running the check. */
  limiterExits(code: number): void
  /** Sets `FULL_CHECK=1` in the environment of every push from now on. */
  fullCheck(): void
  /** Sets `PRE_PUSH_PART_SECONDS` in the environment of every push from now on. */
  partSeconds(value: string): void
  /** How many heavy.sh slots the pushes took. */
  slots(): Promise<number>
  /** The sha the bare remote holds for a branch, or `` when it has none. */
  remoteSha(branch: string): Promise<string>
  /** The pushes' XDG_CACHE_HOME, where the hook keeps pinned Deno binaries. */
  cache: string
  /** Makes the fake `deno upgrade` fail from now on, as a failed download does. */
  failUpgrade(): void
  /** The private TMPDIR passed to pushes. */
  tmpDir: string
  /** The hook file path, so a test can switch its shell interpreter. */
  hookPath: string
  /** Builds the environment used for pushes. */
  env(extra?: Record<string, string>): Record<string, string>
}

/** A work tree whose `main` is pushed to a bare remote, with the hook installed afterwards. */
async function withRepo(test: (repo: Repo) => Promise<void>) {
  const dir = await Deno.makeTempDir({ prefix: `pre-push-` })
  try {
    for (const sub of [`bin`, `hooks`, `work`]) await Deno.mkdir(`${dir}/${sub}`)
    await Deno.writeTextFile(`${dir}/bin/deno`, FAKE_DENO, { mode: 0o755 })
    await Deno.writeTextFile(`${dir}/bin/heavy`, FAKE_HEAVY, { mode: 0o755 })
    await Deno.writeTextFile(`${dir}/bin/sleep`, FAKE_SLEEP, { mode: 0o755 })
    const sleepLog = `${dir}/sleep.log`
    await Deno.writeTextFile(sleepLog, ``)
    await Deno.writeTextFile(`${dir}/bin/timeout`, FAKE_TIMEOUT, { mode: 0o755 })
    const timeoutLog = `${dir}/timeout.log`
    await Deno.writeTextFile(timeoutLog, ``)
    let timeoutKills = 0
    await Deno.copyFile(HOOK, `${dir}/hooks/pre-push`)
    const tmpDir = `${dir}/tmp`
    await Deno.mkdir(tmpDir)
    const hookPath = `${dir}/hooks/pre-push`
    const log = `${dir}/deno.log`
    await Deno.writeTextFile(log, ``)
    const argsLog = `${dir}/deno-args.log`
    await Deno.writeTextFile(argsLog, ``)
    const heavyLog = `${dir}/heavy.log`
    await Deno.writeTextFile(heavyLog, ``)
    let installFails = 0
    let red = { task: ``, output: `` }
    let limiterExit = ``
    let fullCheck = ``
    let partSeconds = ``
    let upgradeFails = ``
    const cache = `${dir}/cache`

    const env = (extra: Record<string, string> = {}) => ({
      PATH: `${dir}/bin:${Deno.env.get(`PATH`)}`,
      HOME: dir,
      // Keep the already imported JSONC parser available offline in the isolated checkout.
      DENO_DIR: Deno.env.get(`DENO_DIR`) ??
        `${Deno.env.get(`XDG_CACHE_HOME`) ?? `${Deno.env.get(`HOME`)}/.cache`}/deno`,
      REAL_DENO: Deno.execPath(),
      TMPDIR: tmpDir,
      GIT_CONFIG_NOSYSTEM: `1`,
      GIT_CONFIG_GLOBAL: `/dev/null`,
      GIT_AUTHOR_NAME: `Test`,
      GIT_AUTHOR_EMAIL: `test@example.com`,
      GIT_COMMITTER_NAME: `Test`,
      GIT_COMMITTER_EMAIL: `test@example.com`,
      FAKE_DENO_LOG: log,
      FAKE_DENO_ARGS_LOG: argsLog,
      FAKE_DENO_STATUS: `0`,
      FAKE_DENO_EDIT: ``,
      FAKE_DENO_SCRATCH: `${dir}/scratch`,
      FAKE_DENO_INSTALL_FAILS: String(installFails),
      FAKE_SLEEP_LOG: sleepLog,
      FAKE_TIMEOUT_LOG: timeoutLog,
      FAKE_TIMEOUT_KILLS: String(timeoutKills),
      FAKE_DENO_RED: red.task,
      FAKE_DENO_RED_OUTPUT: red.output,
      HEAVY_SH: `${dir}/bin/heavy`,
      FAKE_HEAVY_LOG: heavyLog,
      FAKE_HEAVY_EXIT: limiterExit,
      FULL_CHECK: fullCheck,
      PRE_PUSH_PART_SECONDS: partSeconds,
      XDG_CACHE_HOME: cache,
      FAKE_DENO_UPGRADE_FAILS: upgradeFails,
      ...extra,
    })

    const run = async (cwd: string, args: string[], checkStatus = 0, editDuringCheck = ``) => {
      const { code, stdout, stderr } = await new Deno.Command(`git`, {
        args,
        cwd,
        clearEnv: true,
        env: env({
          FAKE_DENO_STATUS: String(checkStatus),
          FAKE_DENO_EDIT: editDuringCheck,
        }),
      }).output()
      const decoder = new TextDecoder()
      return { code, output: decoder.decode(stdout) + decoder.decode(stderr) }
    }
    const must = async (cwd: string, args: string[]) => {
      const result = await run(cwd, args)
      if (result.code !== 0) throw new Error(`git ${args.join(` `)}: ${result.output}`)
      return result.output
    }

    const lines = async () => (await Deno.readTextFile(log)).split(`\n`).filter(Boolean)
    const work = `${dir}/work`
    await must(dir, [`init`, `-q`, `--bare`, `remote.git`])
    await must(work, [`init`, `-q`, `-b`, `main`])
    await Deno.writeTextFile(`${work}/a.txt`, `one\n`)
    await Deno.mkdir(`${work}/infra/scripts`, { recursive: true })
    await Deno.copyFile(HEAVY, `${work}/infra/scripts/heavy.sh`)
    for (const name of [`task-descriptions.ts`, `git-at.ts`]) {
      const path = `infra/scripts/${name}`
      await Deno.copyFile(new URL(`../${path}`, import.meta.url), `${work}/${path}`)
    }
    await must(work, [`add`, `a.txt`, `infra`])
    await must(work, [`commit`, `-qm`, `one`])
    await must(work, [`remote`, `add`, `origin`, `${dir}/remote.git`])
    await must(work, [`push`, `-q`, `origin`, `main`])
    await must(work, [`config`, `core.hooksPath`, `${dir}/hooks`])

    await test({
      work,
      git: (args, checkStatus, cwd = work, editDuringCheck) =>
        run(cwd, args, checkStatus, editDuringCheck),
      calls: async () => (await lines()).filter((line) => !line.startsWith(`install`)),
      args: async () => (await Deno.readTextFile(argsLog)).split(`\n`).filter(Boolean),
      installs: async () => (await lines()).filter((line) => line.startsWith(`install`)),
      staleLock: () => {
        installFails = 1_000
      },
      flakyInstall: (times) => {
        installFails = times
      },
      sleeps: async () => (await Deno.readTextFile(sleepLog)).split(`\n`).filter(Boolean),
      deadlines: async () => (await Deno.readTextFile(timeoutLog)).split(`\n`).filter(Boolean),
      stalledInstall: (times) => {
        timeoutKills = times
      },
      red: (task, output) => {
        red = { task, output }
      },
      limiterExits: (code) => {
        limiterExit = String(code)
      },
      fullCheck: () => {
        fullCheck = `1`
      },
      partSeconds: (value) => {
        partSeconds = value
      },
      slots: async () => (await Deno.readTextFile(heavyLog)).split(`\n`).filter(Boolean).length,
      remoteSha: async (branch) =>
        (await must(`${dir}/remote.git`, [
          `for-each-ref`,
          `--format=%(objectname)`,
          `refs/heads/${branch}`,
        ])).trim(),
      cache,
      failUpgrade: () => {
        upgradeFails = `1`
      },
      tmpDir,
      hookPath,
      env,
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Commits a change to deno.lock, which runs the full check, on a new branch `feature`. */
async function change(repo: Repo) {
  await repo.git([`switch`, `-qc`, `feature`])
  await commitFiles(repo, [`deno.lock`])
}

/** Commits files, each holding `base`, on main and makes that commit origin/main. */
async function onMain(repo: Repo, paths: string[]) {
  for (const path of paths) {
    const file = `${repo.work}/${path}`
    await Deno.mkdir(file.slice(0, file.lastIndexOf(`/`)), { recursive: true })
    await Deno.writeTextFile(file, `base\n`)
  }
  await repo.git([`add`, `.`])
  await repo.git([`commit`, `-qm`, `base`])
  await repo.git([`update-ref`, `refs/remotes/origin/main`, `HEAD`])
}

/** Commits new files, each holding its own path, on the current branch. */
async function commitFiles(repo: Repo, paths: string[]) {
  for (const path of paths) {
    const file = `${repo.work}/${path}`
    await Deno.mkdir(file.slice(0, file.lastIndexOf(`/`)), { recursive: true })
    await Deno.writeTextFile(file, `${path}\n`)
  }
  await repo.git([`add`, `.`])
  await repo.git([`commit`, `-qm`, `files`])
}

/** Commits new files on a new branch `feature` and pushes it with a green check. */
async function pushFiles(repo: Repo, paths: string[]) {
  await repo.git([`switch`, `-qc`, `feature`])
  await commitFiles(repo, paths)
  return repo.git([`push`, `origin`, `feature`], 0)
}

/** Pushes HEAD's tree again, in a new commit on a new branch, with a red check. */
async function pushSameTree(repo: Repo, branch = `again`) {
  await repo.git([`switch`, `-qc`, branch])
  await repo.git([`commit`, `-q`, `--allow-empty`, `-m`, `same tree`])
  return repo.git([`push`, `origin`, branch], 1)
}

Deno.test(`a timed out part refuses the push and names the deadline`, () =>
  withRepo(async (repo) => {
    await change(repo)
    const push = await repo.git([`push`, `origin`, `feature`], 124)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`test:runtime timed out after 1200s.`)
  }))

Deno.test(`PRE_PUSH_PART_SECONDS raises each part's deadline for a slow, capped machine`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.partSeconds(`3600`)
    const push = await repo.git([`push`, `origin`, `feature`], 124)
    expect(push.output).toContain(`test:runtime timed out after 3600s.`)
  }))

Deno.test(`an invalid PRE_PUSH_PART_SECONDS keeps the twenty-minute deadline`, () =>
  withRepo(async (repo) => {
    await change(repo)
    for (const bad of [`0`, `-5`, `12m`, `05`]) {
      repo.partSeconds(bad)
      const push = await repo.git([`push`, `origin`, `feature`], 124)
      expect(push.output).toContain(`test:runtime timed out after 1200s.`)
    }
  }))

Deno.test(`a red check refuses the push and the branch never reaches the remote`, () =>
  withRepo(async (repo) => {
    await change(repo)
    const push = await repo.git([`push`, `origin`, `feature`], 1)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(
      `Push refused: check is red in: ${FULL_CHECK.map((line) => line.split(` `)[1]).join(` `)}.`,
    )
    expect(await repo.calls()).toEqual(FULL_CHECK)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

// Blaming every part sent agents rerunning a 10-20 minute check for a failure that never was.
Deno.test(`no free heavy.sh slot refuses the push without naming a part red`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.limiterExits(75)
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`Push refused: no heavy.sh slot came free`)
    expect(push.output).not.toContain(`red in:`)
    expect(push.output).not.toMatch(/^sed:/m)
    expect(push.output).not.toContain(`can't read`)
    expect(await repo.calls()).toEqual([])
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`parts that leave no exit code are counted red, as when the limiter ran nothing`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.limiterExits(0)
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`Push refused: check is red in: ${PARTS.join(` `)}.`)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

// `deno task check` runs its parts in parallel and kills the rest when one fails, so a refused
// push could end in passing tests with no failure named.
Deno.test(`a failed unit test is named in the refusal, past passing tests that log errors`, () =>
  withRepo(async (repo) => {
    await change(repo)
    // Deno's CI=true output, coloured; every 10th passing test logs an `Error:` trace. One
    // environment variable carries it, and Linux caps one at 128 KiB.
    const name = `i18n: every English key is named somewhere in the code`
    const at = `./tests/i18n.test.ts:10:6`
    const passing = Array.from({ length: 1000 }, (_, i) => [
      `./tests/a.test.ts => test ${i} ... \x1b[32mok\x1b[0m \x1b[90m(1ms)\x1b[0m`,
      ...(i % 10 ? [] : [`Error: boom ${i}`, `    at file:///w/tests/a.test.ts:${i}:1`]),
    ]).flat()
    const failure = [
      `./tests/i18n.test.ts => ${name} ... \x1b[31mFAILED\x1b[0m \x1b[90m(5ms)\x1b[0m`,
      ` \x1b[1m\x1b[41mERRORS\x1b[0m `,
      `${name} => ${at}`,
      `\x1b[31merror\x1b[0m: AssertionError: a key is never named`,
      ...Array.from({ length: 30 }, (_, i) => `    at file:///w/tests/i18n.test.ts:${i}:3`),
      ` \x1b[1m\x1b[41mFAILURES\x1b[0m `,
      `${name} => ${at}`,
      `\x1b[31mFAILED\x1b[0m | 1000 passed | 1 failed (9s)`,
      `\x1b[31merror\x1b[0m: Test failed`,
      `Failed: deno test --parallel tests/i18n.test.ts`,
      `test: FAILED | 1000 passed (0 steps) | 1 failed | 1 of 38 groups failed | 183s`,
    ]
    repo.red(`test:runtime`, [...passing, ...failure].join(`\n`))
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).not.toBe(0)
    const refusal = push.output.slice(push.output.indexOf(`Push refused`))
    expect(refusal).toContain(`Push refused: check is red in: test:runtime.`)
    expect(refusal).toContain(`${name} ... FAILED`)
    expect(refusal).toContain(`${name} => ${at}`)
    expect(refusal).toContain(`Failed: deno test --parallel tests/i18n.test.ts`)
    expect(refusal).not.toMatch(/=> test \d/)
    expect(refusal).not.toContain(`Error: boom`)
    expect(refusal).not.toContain(`\x1b`)
    expect(await repo.calls()).toEqual(FULL_CHECK)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

for (
  const [task, output, shown] of [
    // On stderr, as deno lint prints it.
    [`lint:check`, `error[no-unused-vars]: \`x\` is never used\n  --> /w/a.ts:1:7`, `/w/a.ts:1:7`],
    [`fmt:check`, `from /w/a.ts:\n1 | -a\nerror: Found 1 not formatted file`, `not formatted`],
    [`ts:check`, `TS2322 [ERROR]: Type mismatch\n    at /w/a.ts:2:3`, `/w/a.ts:2:3`],
    // Prints no error line, so the refusal shows its last lines.
    [`only:check`, `a focused test (.only) in a.test.ts`, `(.only) in a.test.ts`],
    [`clock:check`, `a bound on the clock in a.test.ts:3`, `a.test.ts:3`],
  ]
) {
  Deno.test(`a red ${task} alone is named after the refusal with what it printed`, () =>
    withRepo(async (repo) => {
      await change(repo)
      repo.red(task, output)
      const push = await repo.git([`push`, `origin`, `feature`], 0)
      expect(push.code).not.toBe(0)
      const refusal = push.output.slice(push.output.indexOf(`Push refused`))
      expect(refusal).toContain(`Push refused: check is red in: ${task}.`)
      expect(refusal).toContain(shown)
      expect(await repo.remoteSha(`feature`)).toBe(``)
    }))
}

Deno.test(`a stale deno.lock refuses the push after three installs, before the check runs`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.staleLock()
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(
      `Push refused: the install failed (network or a stale deno.lock).`,
    )
    expect(push.output).toContain(`then commit deno.lock`)
    expect(await repo.installs()).toEqual([FROZEN_INSTALL, FROZEN_INSTALL, FROZEN_INSTALL])
    expect(await repo.sleeps()).toEqual([`10`, `30`])
    expect(await repo.calls()).toEqual([])
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`each install attempt runs under a five-minute deadline`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.staleLock()
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.deadlines()).toEqual([DEADLINE, DEADLINE, DEADLINE])
  }))

Deno.test(`an install that stalls is killed at its deadline, retried, and the push goes on`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.stalledInstall(1)
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).toBe(0)
    expect(await repo.deadlines()).toEqual([
      DEADLINE,
      DEADLINE,
      ...PARTS.map((part) => `-k 5 1200 deno task ${part}`),
    ])
    expect(await repo.installs()).toEqual([FROZEN_INSTALL])
    expect(await repo.sleeps()).toEqual([`10`])
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`an install that fails once, as on a network blip, is retried and the push goes on`, () =>
  withRepo(async (repo) => {
    await change(repo)
    repo.flakyInstall(1)
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).toBe(0)
    expect(await repo.installs()).toEqual([FROZEN_INSTALL, FROZEN_INSTALL])
    expect(await repo.sleeps()).toEqual([`10`])
    expect(await repo.calls()).toEqual(FULL_CHECK)
    expect(await repo.remoteSha(`feature`)).not.toBe(``)
  }))

Deno.test(`the full check installs with a frozen lockfile first, as CI does`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.installs()).toEqual([FROZEN_INSTALL])
  }))

Deno.test(`a docs-only push runs no install, even with a stale deno.lock`, () =>
  withRepo(async (repo) => {
    repo.staleLock()
    const push = await pushFiles(repo, [`NOTES.md`])
    expect(push.code).toBe(0)
    expect(await repo.installs()).toEqual([])
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
    expect(await repo.deadlines()).toEqual([`-k 5 1200 deno task fmt:check`])
  }))

Deno.test(`a green check lets the push through`, () =>
  withRepo(async (repo) => {
    await change(repo)
    const push = await repo.git([`push`, `origin`, `feature`], 0)
    expect(push.code).toBe(0)
    expect(push.output).not.toContain(`Push refused`)
    expect(await repo.calls()).toEqual(FULL_CHECK)
    expect(await repo.remoteSha(`feature`)).toBe(
      (await repo.git([`rev-parse`, `HEAD`])).output.trim(),
    )
  }))

Deno.test(`the full check's parts all run in one heavy.sh slot`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.slots()).toBe(1)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`the check runs in CI's locale, en_US.UTF-8`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

// Git sets GIT_DIR for a hook run from a linked worktree, the way agents push. Left set, a test
// that runs git in a temp repository of its own rewrites this worktree's index instead.
Deno.test(`a push from a linked worktree runs the check without git's GIT_DIR`, () =>
  withRepo(async (repo) => {
    const linked = `${repo.work}-linked`
    await repo.git([`worktree`, `add`, `-q`, `-b`, `feature`, linked])
    await Deno.writeTextFile(`${linked}/a.txt`, `two\n`)
    await repo.git([`commit`, `-qam`, `two`], 0, linked)
    const push = await repo.git([`push`, `origin`, `feature`], 0, linked)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

/** Asserts the check's `git init` left the pushing repository a work tree with a clean index. */
async function expectIntact(repo: Repo, cwd: string) {
  expect((await repo.git([`-C`, cwd, `config`, `core.bare`])).output.trim()).toBe(`false`)
  expect((await repo.git([`-C`, cwd, `status`, `--porcelain`])).output).toBe(``)
}

Deno.test(`the check's git init leaves the main checkout alone when pushing from a worktree`, () =>
  withRepo(async (repo) => {
    const tree = `${repo.work}-tree`
    await repo.git([`worktree`, `add`, `-q`, `-b`, `feature`, tree])
    await Deno.writeTextFile(`${tree}/a.txt`, `two\n`)
    await repo.git([`-C`, tree, `commit`, `-qam`, `two`])
    const push = await repo.git([`-C`, tree, `push`, `origin`, `feature`], 0)
    expect(push.code).toBe(0)
    await expectIntact(repo, repo.work)
    await expectIntact(repo, tree)
  }))

Deno.test(`deleting a branch skips the check`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 0)
    const push = await repo.git([`push`, `origin`, `--delete`, `feature`], 1)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`a branch with no change against origin/main skips the check`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `claim`])
    await repo.git([`commit`, `-q`, `--allow-empty`, `-m`, `claim`])
    const push = await repo.git([`push`, `origin`, `claim`], 1)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([])
  }))

Deno.test(`without origin/main the check runs, even for a branch with no change`, () =>
  withRepo(async (repo) => {
    await repo.git([`update-ref`, `-d`, `refs/remotes/origin/main`])
    await repo.git([`switch`, `-qc`, `claim`])
    await repo.git([`commit`, `-q`, `--allow-empty`, `-m`, `claim`])
    const push = await repo.git([`push`, `origin`, `claim`], 1)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`a timed out Markdown check names the format deadline`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `feature`])
    await commitFiles(repo, [`NOTES.md`])
    const push = await repo.git([`push`, `origin`, `feature`], 124)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`fmt:check timed out after 1200s`)
  }))

Deno.test(`root Markdown alone runs the format check and lets the push through`, () =>
  withRepo(async (repo) => {
    const push = await pushFiles(repo, [`NOTES.md`])
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
  }))

Deno.test(`Markdown in docs, any README and i18n's own folder runs only the format check`, () =>
  withRepo(async (repo) => {
    const push = await pushFiles(repo, [
      `docs/a/b.md`,
      `apps/x/README.md`,
      `i18n/TRANSLATING.md`,
      `i18n/deep/README.md`,
    ])
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
  }))

Deno.test(`a red format check refuses the push and the branch never reaches the remote`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `feature`])
    await commitFiles(repo, [`NOTES.md`])
    const push = await repo.git([`push`, `origin`, `feature`], 1)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`Push refused: format check is red. Run \`deno task fmt:fix\``)
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`a blog post runs the scoped check, because tests parse it`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`libs/server/blog/seed-posts/x.md`])
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`a Lighthouse fixture post runs the scoped check, because tests parse it`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`apps/mpa/lighthouse/posts/a.md`])
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`the lead brief runs the scoped check, because the engine loads it at run time`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`libs/server/engine-queue/lead-brief.md`])
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`Markdown deeper inside i18n runs the scoped check`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`i18n/deep/x.md`])
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`a YAML file runs the scoped check, with no type check or test for it`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`.woodpecker/ci.yml`])
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`Markdown together with a code file runs the scoped check`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`NOTES.md`, `code.ts`])
    expect(await repo.calls()).toEqual([...SCOPED_CHECK, typeCheck(`code.ts`)])
  }))

Deno.test(`renaming a code file to Markdown runs the scoped check`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `feature`])
    await repo.git([`mv`, `a.txt`, `a.md`])
    await repo.git([`commit`, `-qm`, `rename`])
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.calls()).toEqual(SCOPED_CHECK)
  }))

Deno.test(`a changed source file runs the scoped check: whole-repo parts, its type check, its test`, () =>
  withRepo(async (repo) => {
    await onMain(repo, [`lib/a.ts`, `lib/a.test.ts`])
    const push = await pushFiles(repo, [`lib/a.ts`])
    expect(push.code).toBe(0)
    expect(await repo.installs()).toEqual([FROZEN_INSTALL])
    expect(await repo.calls()).toEqual([
      ...SCOPED_CHECK,
      typeCheck(`lib/a.ts`),
      testRun(`lib/a.test.ts`),
    ])
    expect(await repo.deadlines()).toEqual([
      DEADLINE,
      `-k 5 1200 deno task fmt:check`,
      `-k 5 1200 deno task lint:check`,
      `-k 5 1200 deno task only:check`,
      `-k 5 1200 deno check --quiet lib/a.ts`,
      `-k 5 1200 deno task test lib/a.test.ts`,
    ])
    expect(await repo.slots()).toBe(0)
  }))

Deno.test(`a green scoped check lets the push through, names FULL_CHECK=1, records no tree`, () =>
  withRepo(async (repo) => {
    const push = await pushFiles(repo, [`code.ts`])
    expect(push.code).toBe(0)
    expect(push.output).toContain(
      `CI runs the rest. \`FULL_CHECK=1 git push\` runs the full check.`,
    )
    expect(await repo.remoteSha(`feature`)).not.toBe(``)
    const again = await pushSameTree(repo)
    expect(again.code).not.toBe(0)
    expect(await repo.calls()).toEqual([
      ...SCOPED_CHECK,
      typeCheck(`code.ts`),
      ...SCOPED_CHECK,
      typeCheck(`code.ts`),
    ])
  }))

Deno.test(`a changed source file without a test file next to it runs no test part`, () =>
  withRepo(async (repo) => {
    await onMain(repo, [`lib/b.ts`, `lib/a.test.ts`])
    await pushFiles(repo, [`lib/b.ts`])
    expect(await repo.calls()).toEqual([...SCOPED_CHECK, typeCheck(`lib/b.ts`)])
  }))

Deno.test(`a changed test file runs once, even when its source changed too`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`lib/a.ts`, `lib/a.test.ts`, `lib/c.test.ts`])
    expect(await repo.calls()).toEqual([
      ...SCOPED_CHECK,
      typeCheck(`lib/a.test.ts`, `lib/a.ts`, `lib/c.test.ts`),
      testRun(`lib/a.test.ts`, `lib/c.test.ts`),
    ])
  }))

Deno.test(`a deleted source file runs its test file and is not type-checked`, () =>
  withRepo(async (repo) => {
    await onMain(repo, [`lib/a.ts`, `lib/a.test.ts`])
    await repo.git([`switch`, `-qc`, `feature`])
    await repo.git([`rm`, `-q`, `lib/a.ts`])
    await repo.git([`commit`, `-qm`, `delete`])
    await repo.git([`push`, `origin`, `feature`], 0)
    expect(await repo.calls()).toEqual([...SCOPED_CHECK, testRun(`lib/a.test.ts`)])
  }))

Deno.test(`a changed .tsx source file runs the .test.tsx file next to it`, () =>
  withRepo(async (repo) => {
    await onMain(repo, [`ui/view.tsx`, `ui/view.test.tsx`])
    await pushFiles(repo, [`ui/view.tsx`])
    expect(await repo.calls()).toEqual([
      ...SCOPED_CHECK,
      typeCheck(`ui/view.tsx`),
      testRun(`ui/view.test.tsx`),
    ])
  }))

// `deno task test` refuses them: their own tasks run them, against services.
Deno.test(`integration and file-store test files are type-checked but not run`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`tests/files/a.test.ts`, `tests/integration/b.integration.test.ts`])
    expect(await repo.calls()).toEqual([
      ...SCOPED_CHECK,
      typeCheck(`tests/files/a.test.ts`, `tests/integration/b.integration.test.ts`),
    ])
  }))

// The hook keeps its own copy of ELSEWHERE: a folder added there alone makes `deno task test`
// refuse a push with "No test group covers …".
for (const root of ELSEWHERE) {
  Deno.test(`a test file under ${root}, which ELSEWHERE in test.ts names, is not run`, () =>
    withRepo(async (repo) => {
      await pushFiles(repo, [`${root}/a.test.ts`])
      expect(await repo.calls()).toEqual([...SCOPED_CHECK, typeCheck(`${root}/a.test.ts`)])
    }))
}

Deno.test(`a path with a space reaches the type check and the test run as one argument`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`lib/my file.ts`, `lib/my file.test.ts`])
    const args = await repo.args()
    expect(args).toContain(`<check><--quiet><lib/my file.test.ts><lib/my file.ts>`)
    expect(args).toContain(`<task><test><lib/my file.test.ts>`)
  }))

const manifest = `{"tasks":{"build":{"command":"compile","description":"before"}}}`
const described = manifest.replace(`before`, `after`)
const setting = (entry: string) => `{${entry},${described.slice(1)}`
const changes = [
  [`description`, `deno.jsonc`, `// tasks\n${manifest}`, described, SCOPED_CHECK],
  [
    `nested description alongside a test`,
    `apps/api/deno.json`,
    manifest,
    described,
    [...SCOPED_CHECK, typeCheck(`a.test.ts`), testRun(`a.test.ts`)],
  ],
  [`command`, `deno.jsonc`, manifest, described.replace(`compile`, `run`), FULL_CHECK],
  [`import`, `deno.json`, manifest, setting(`"imports":{"a":"./b.ts"}`), FULL_CHECK],
  [`compiler`, `deno.jsonc`, manifest, setting(`"compilerOptions":{"strict":true}`), FULL_CHECK],
  [`permission`, `deno.jsonc`, manifest, setting(`"permissions":{"read":true}`), FULL_CHECK],
  [`other description`, `deno.jsonc`, manifest, setting(`"description":"x"`), FULL_CHECK],
  [`parse failure`, `deno.jsonc`, manifest, `{`, FULL_CHECK],
  [`deletion`, `deno.jsonc`, manifest, null, FULL_CHECK],
] as const
for (const [name, path, before, after, expected] of changes) {
  Deno.test(`manifest push checks the committed ${name}`, () =>
    withRepo(async (repo) => {
      const file = `${repo.work}/${path}`
      await Deno.mkdir(file.slice(0, file.lastIndexOf(`/`)), { recursive: true })
      await Deno.writeTextFile(file, before)
      await onMain(repo, [])
      await repo.git([`switch`, `-qc`, `feature`])
      if (after === null) await Deno.remove(file)
      else await Deno.writeTextFile(file, after)
      if (path === `apps/api/deno.json`) await commitFiles(repo, [`a.test.ts`])
      else await repo.git([`commit`, `-qam`, `edit manifest`])
      await Deno.writeTextFile(file, `{}`)
      const push = await repo.git([`push`, `origin`, `feature`])
      expect(push.code).toBe(0)
      expect(await repo.calls()).toEqual(expected)
    }))
}

for (const baseline of [`passed`, `missing`, `failed`, `diverged`, `mixed changes`]) {
  Deno.test(`manifest push with a ${baseline} baseline checks the next test change`, () =>
    withRepo(async (repo) => {
      await change(repo)
      if (baseline === `failed`) {
        expect((await repo.git([`push`, `origin`, `feature`], 1)).code).not.toBe(0)
      }
      const unchecked = baseline === `missing` || baseline === `failed`
      const push = [`push`, ...(unchecked ? [`--no-verify`] : []), `origin`, `feature`]
      expect((await repo.git(push)).code).toBe(0)
      if (baseline === `diverged`) {
        await repo.git([`reset`, `--soft`, `HEAD^`])
      }
      const test = `lib/my file.test.ts`
      await commitFiles(repo, baseline === `mixed changes` ? [test, `a.ts`] : [test])
      const prior = (await repo.calls()).length
      const next = await repo.git([`push`, `--force`, `origin`, `feature`])
      expect(next.code).toBe(0)
      expect((await repo.calls()).slice(prior)).toEqual(
        baseline === `passed` ? [...SCOPED_CHECK, typeCheck(test), testRun(test)] : FULL_CHECK,
      )
    }))
}

for (const file of [`deno.lock`, `deno.jsonc`, `apps/api/deno.json`]) {
  Deno.test(`a change to ${file} runs the full check`, () =>
    withRepo(async (repo) => {
      await pushFiles(repo, [file])
      expect(await repo.calls()).toEqual(FULL_CHECK)
    }))
}

Deno.test(`a path git quotes runs the full check`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`café.ts`])
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`FULL_CHECK=1 turns a one-file change into the full check and records its tree`, () =>
  withRepo(async (repo) => {
    repo.fullCheck()
    const push = await pushFiles(repo, [`code.ts`])
    expect(push.code).toBe(0)
    expect(await repo.slots()).toBe(1)
    const again = await pushSameTree(repo)
    expect(again.code).toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

// One flag for "run everything", whatever the push changes.
Deno.test(`FULL_CHECK=1 turns a docs-only push into the full check`, () =>
  withRepo(async (repo) => {
    repo.fullCheck()
    await pushFiles(repo, [`NOTES.md`])
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`a red test in the scoped check refuses the push and names the test last`, () =>
  withRepo(async (repo) => {
    await onMain(repo, [`lib/a.ts`, `lib/a.test.ts`])
    const name = `a sums two numbers`
    repo.red(
      `test`,
      [
        `./lib/a.test.ts => ${name} ... FAILED (2ms)`,
        `${name} => ./lib/a.test.ts:3:6`,
        `FAILED | 0 passed | 1 failed (1s)`,
      ].join(`\n`),
    )
    const push = await pushFiles(repo, [`lib/a.ts`])
    expect(push.code).not.toBe(0)
    const refusal = push.output.slice(push.output.indexOf(`Push refused`))
    expect(refusal).toContain(`Push refused: check is red in: test.`)
    expect(refusal.trim().split(`\n`).slice(-3).join(`\n`)).toContain(`${name} => ./lib/a.test.ts`)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`a red type check in the scoped check refuses the push and names the error`, () =>
  withRepo(async (repo) => {
    repo.red(`check`, `TS2322 [ERROR]: Type mismatch\n    at /w/lib/b.ts:2:3`)
    const push = await pushFiles(repo, [`lib/b.ts`])
    expect(push.code).not.toBe(0)
    const refusal = push.output.slice(push.output.indexOf(`Push refused`))
    expect(refusal).toContain(`Push refused: check is red in: ts:check.`)
    expect(refusal).toContain(`/w/lib/b.ts:2:3`)
    expect(await repo.remoteSha(`feature`)).toBe(``)
  }))

Deno.test(`a branch with no history shared with origin/main runs the full check`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-q`, `--orphan`, `lonely`])
    await commitFiles(repo, [`NOTES.md`])
    await repo.git([`push`, `origin`, `lonely`], 0)
    // Its tree has no infra/scripts/heavy.sh, so the parts run without a slot.
    expect(await repo.calls()).toEqual(PARTS.map((task) => call(task)))
    expect(await repo.slots()).toBe(0)
  }))

// Three refs, so the code ref is neither the first nor the last the hook reads.
Deno.test(`a push of docs and code refs runs the scoped check once`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `a-docs`])
    await commitFiles(repo, [`NOTES.md`])
    await repo.git([`branch`, `c-docs`])
    await repo.git([`switch`, `-qc`, `b-code`, `main`])
    await commitFiles(repo, [`code.ts`])
    const push = await repo.git([`push`, `origin`, `a-docs`, `b-code`, `c-docs`], 0)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([...SCOPED_CHECK, typeCheck(`code.ts`)])
  }))

// The full check outranks the scoped one, whichever ref comes first.
Deno.test(`a push of code and lockfile refs runs the full check once`, () =>
  withRepo(async (repo) => {
    await repo.git([`switch`, `-qc`, `a-code`])
    await commitFiles(repo, [`code.ts`])
    await repo.git([`switch`, `-qc`, `b-lock`, `main`])
    await commitFiles(repo, [`deno.lock`])
    await repo.git([`switch`, `-qc`, `c-code`, `a-code`])
    const push = await repo.git([`push`, `origin`, `a-code`, `b-lock`, `c-code`], 0)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`a tree that passed the full check runs nothing when pushed on another branch`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`deno.lock`])
    const push = await pushSameTree(repo)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`a tree that passed in a linked worktree runs nothing from the main checkout`, () =>
  withRepo(async (repo) => {
    const linked = `${repo.work}-linked`
    await repo.git([`worktree`, `add`, `-q`, `-b`, `feature`, linked])
    await Deno.writeTextFile(`${linked}/deno.lock`, `two\n`)
    await repo.git([`add`, `deno.lock`], 0, linked)
    await repo.git([`commit`, `-qm`, `two`], 0, linked)
    await repo.git([`push`, `origin`, `feature`], 0, linked)
    await repo.git([`branch`, `again`, `feature`])
    const push = await repo.git([`push`, `origin`, `again`], 1)
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`a red full check records nothing, so the next push of that tree checks again`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 1)
    const push = await repo.git([`push`, `origin`, `feature`], 1)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`a modified tracked file records nothing`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await Deno.writeTextFile(`${repo.work}/a.txt`, `uncommitted\n`)
    await repo.git([`push`, `origin`, `feature`], 0)
    const push = await pushSameTree(repo)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`an untracked file records nothing`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await Deno.writeTextFile(`${repo.work}/untracked.ts`, `export {}\n`)
    await repo.git([`push`, `origin`, `feature`], 0)
    const push = await pushSameTree(repo)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`an untracked file hidden by status.showUntrackedFiles records nothing`, () =>
  withRepo(async (repo) => {
    await repo.git([`config`, `status.showUntrackedFiles`, `no`])
    await change(repo)
    await Deno.writeTextFile(`${repo.work}/untracked.ts`, `export {}\n`)
    await repo.git([`push`, `origin`, `feature`], 0)
    const push = await pushSameTree(repo)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`a file edited while the check runs records nothing`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`push`, `origin`, `feature`], 0, repo.work, `${repo.work}/a.txt`)
    await repo.git([`checkout`, `-q`, `--`, `a.txt`])
    const push = await pushSameTree(repo)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`a green format check records nothing, so the same tree is format-checked again`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`NOTES.md`])
    const push = await pushSameTree(repo)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([FORMAT_CHECK, FORMAT_CHECK])
  }))

// The hook checks the working tree, so a green run says nothing about another branch's commit.
Deno.test(`pushing a branch that is not checked out records only the checked-out tree`, () =>
  withRepo(async (repo) => {
    await change(repo)
    await repo.git([`switch`, `-q`, `main`])
    await repo.git([`push`, `origin`, `feature`], 0)
    await repo.git([`branch`, `again`, `feature`])
    const push = await repo.git([`push`, `origin`, `again`], 1)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`a pushed blob, which has no tree, still runs the full check`, () =>
  withRepo(async (repo) => {
    await pushFiles(repo, [`deno.lock`])
    const blob = (await repo.git([`rev-parse`, `HEAD:a.txt`])).output.trim()
    const push = await repo.git([`push`, `origin`, `${blob}:refs/tags/blob`], 1)
    expect(push.code).not.toBe(0)
    expect(await repo.calls()).toEqual([...FULL_CHECK, ...FULL_CHECK])
  }))

Deno.test(`a green full check deletes markers older than 14 days and keeps newer ones`, () =>
  withRepo(async (repo) => {
    const dir = `${repo.work}/.git/pre-push-passed`
    await Deno.mkdir(dir)
    await Deno.writeTextFile(`${dir}/old`, ``)
    await Deno.writeTextFile(`${dir}/just-over`, ``)
    await Deno.writeTextFile(`${dir}/recent`, ``)
    const day = 24 * 60 * 60
    const now = Math.floor(Date.now() / 1000)
    await Deno.utime(`${dir}/old`, now - 16 * day, now - 16 * day)
    await Deno.utime(`${dir}/just-over`, now - 14.5 * day, now - 14.5 * day)
    await Deno.utime(`${dir}/recent`, now - 13.5 * day, now - 13.5 * day)
    await pushFiles(repo, [`deno.lock`])
    const left = await Array.fromAsync(Deno.readDir(dir), (entry) => entry.name)
    expect(left).toContain(`recent`)
    expect(left).not.toContain(`old`)
    expect(left).not.toContain(`just-over`)
    expect(left).toHaveLength(2)
  }))

Deno.test(`a marker that cannot be written never refuses the push`, () =>
  withRepo(async (repo) => {
    await Deno.writeTextFile(`${repo.work}/.git/pre-push-passed`, `a file, not a folder\n`)
    const push = await pushFiles(repo, [`deno.lock`])
    expect(push.code).toBe(0)
    expect(await repo.remoteSha(`feature`)).not.toBe(``)
  }))

// A failed redirection on the shell's `:` builtin ends the hook, past any `|| true`.
Deno.test(`a read-only marker folder never refuses the push`, () =>
  withRepo(async (repo) => {
    await Deno.mkdir(`${repo.work}/.git/pre-push-passed`, { mode: 0o555 })
    const push = await pushFiles(repo, [`deno.lock`])
    expect(push.code).toBe(0)
    expect(await repo.remoteSha(`feature`)).not.toBe(``)
  }))

/**
 * Commits `infra/envs/.env.example` on main, holding `DENO_VERSION=<version>` among other lines
 * when a version is given, and makes that commit origin/main.
 */
async function pinDeno(repo: Repo, version?: string) {
  const pin = version ? `DENO_VERSION=${version}\n` : ``
  await Deno.mkdir(`${repo.work}/infra/envs`, { recursive: true })
  await Deno.writeTextFile(`${repo.work}/infra/envs/.env.example`, `A=1\n${pin}B=2\n`)
  await repo.git([`add`, `.`])
  await repo.git([`commit`, `-qm`, `pin`])
  await repo.git([`update-ref`, `refs/remotes/origin/main`, `HEAD`])
}

/** The fake deno's `upgrade` calls, one line each. */
const upgrades = async (repo: Repo) =>
  (await repo.calls()).filter((line) => line.startsWith(`upgrade`))

const PINNED_CHECK = `pinned 2.9.7: ${FORMAT_CHECK}`
const ON_PINNED =
  `pre-push: this host runs Deno 2.9.9; the repository pins 2.9.7 (DENO_VERSION), so the check runs on 2.9.7.`

Deno.test(`a host Deno equal to DENO_VERSION downloads nothing and says nothing`, () =>
  withRepo(async (repo) => {
    await pinDeno(repo, HOST_DENO)
    const push = await pushFiles(repo, [`notes.md`])
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
    expect(push.output).not.toContain(`pre-push:`)
  }))

Deno.test(`a repository without DENO_VERSION runs the check on the host Deno`, () =>
  withRepo(async (repo) => {
    await pinDeno(repo)
    const push = await pushFiles(repo, [`notes.md`])
    expect(push.code).toBe(0)
    expect(await repo.calls()).toEqual([FORMAT_CHECK])
    expect(push.output).not.toContain(`pre-push:`)
  }))

Deno.test(`a host Deno other than DENO_VERSION downloads the pinned one and checks on it`, () =>
  withRepo(async (repo) => {
    await pinDeno(repo, `2.9.7`)
    const push = await pushFiles(repo, [`notes.md`])
    expect(push.code).toBe(0)
    const [upgrade, ...rest] = await repo.calls()
    expect(upgrade).toContain(
      `upgrade --quiet --version 2.9.7 --output ${repo.cache}/deno-pinned/2.9.7/`,
    )
    expect(rest).toEqual([PINNED_CHECK])
    expect(push.output).toContain(ON_PINNED)
  }))

Deno.test(`a pinned Deno already in the cache is used without a second download`, () =>
  withRepo(async (repo) => {
    await pinDeno(repo, `2.9.7`)
    await pushFiles(repo, [`notes.md`])
    await repo.git([`switch`, `-qc`, `again`])
    await commitFiles(repo, [`more.md`])
    const push = await repo.git([`push`, `origin`, `again`], 0)
    expect(push.code).toBe(0)
    expect(await upgrades(repo)).toHaveLength(1)
    expect((await repo.calls()).slice(-1)).toEqual([PINNED_CHECK])
    expect(push.output).toContain(ON_PINNED)
  }))

Deno.test(`a failed download of the pinned Deno checks on the host one and says why`, () =>
  withRepo(async (repo) => {
    await pinDeno(repo, `2.9.7`)
    repo.failUpgrade()
    const push = await pushFiles(repo, [`notes.md`])
    expect(push.code).toBe(0)
    expect(await upgrades(repo)).toHaveLength(1)
    expect((await repo.calls()).slice(1)).toEqual([FORMAT_CHECK])
    expect(push.output).toContain(
      `pre-push: this host runs Deno 2.9.9; the repository pins 2.9.7 (DENO_VERSION), but its` +
        ` download failed, so the check runs on 2.9.9.`,
    )
  }))

async function pushSignaled(repo: Repo, signal: `TERM` | `INT`) {
  const hookPidFile = `${repo.tmpDir}.hook-pid`
  const beforeFile = `${repo.tmpDir}.before`
  // Fedora's /bin/sh is bash, which runs EXIT traps on SIGTERM; dash matches Alpine ash in CI.
  let shebang = `#!/bin/sh`
  try {
    await Deno.stat(`/usr/bin/dash`)
    shebang = `#!/usr/bin/env dash`
  } catch {
    // Fall back to /bin/sh where dash is absent (for example, Alpine CI).
  }
  const source = await Deno.readTextFile(repo.hookPath)
  await Deno.writeTextFile(
    repo.hookPath,
    source.replace(/^#!\/bin\/sh/, `${shebang}\necho "$$$$" > "$FAKE_HOOK_PID_FILE"`),
    { mode: 0o755 },
  )

  await repo.git([`switch`, `-qc`, `feature`])
  await commitFiles(repo, [`a.ts`])

  const { code } = await new Deno.Command(`git`, {
    args: [`push`, `origin`, `feature`],
    cwd: repo.work,
    clearEnv: true,
    env: repo.env({
      FAKE_DENO_SIGNAL: signal,
      FAKE_HOOK_PID_FILE: hookPidFile,
      FAKE_HOOK_BEFORE_FILE: beforeFile,
    }),
    stdout: `null`,
    stderr: `null`,
  }).output()

  const before = (await Deno.readTextFile(beforeFile)).split(`\n`).filter(Boolean)
  const after = await Array.fromAsync(Deno.readDir(repo.tmpDir), (entry) => entry.name)
  return { code, before, after, remote: await repo.remoteSha(`feature`) }
}

Deno.test(`a push killed with SIGTERM removes its temp log folder`, () =>
  withRepo(async (repo) => {
    const result = await pushSignaled(repo, `TERM`)
    expect(result.before.length).toBeGreaterThan(0)
    expect(result.code).not.toBe(0)
    expect(result.remote).toBe(``)
    expect(result.after).toEqual([])
  }))

Deno.test(`a push killed with SIGINT removes its temp log folder`, () =>
  withRepo(async (repo) => {
    const result = await pushSignaled(repo, `INT`)
    expect(result.before.length).toBeGreaterThan(0)
    expect(result.code).not.toBe(0)
    expect(result.remote).toBe(``)
    expect(result.after).toEqual([])
  }))

for (const path of [`docs/nested/new.md`, `src/changed.ts`, `deno.lock`]) {
  Deno.test(`a failed early check stops the push of ${path} before any other check`, () =>
    withRepo(async (repo) => {
      repo.red(`early-guards`, `docs/nested/new.md:2`)
      const push = await pushFiles(repo, [path])
      expect(push.code).not.toBe(0)
      expect(push.output).toContain(`docs/nested/new.md:2`)
      expect(await repo.installs()).toEqual([])
      expect(await repo.calls()).toEqual([])
    }))
}

Deno.test(`a previous full pass cannot hide an early failure after a fetch`, () =>
  withRepo(async (repo) => {
    expect((await pushFiles(repo, [`deno.lock`])).code).toBe(0)
    await repo.git([`update-ref`, `refs/remotes/origin/main`, `HEAD`])
    repo.red(`early-guards`, `sorts before`)
    const push = await repo.git([`push`, `origin`, `HEAD:again`], 0)
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`sorts before`)
    expect(await repo.calls()).toEqual(FULL_CHECK)
  }))

Deno.test(`the real early check refuses a push and prints the migration move and guide line`, () =>
  withRepo(async (repo) => {
    for (const name of [`early-guards.ts`, `git-at.ts`]) {
      const path = `infra/scripts/${name}`
      await Deno.copyFile(new URL(`../${path}`, import.meta.url), `${repo.work}/${path}`)
    }
    const migrations = `libs/server/db/migrations`
    await onMain(repo, [`${migrations}/t_2026_10_26_000001_base.sql`])
    await onMain(repo, [`${migrations}/t_2026_10_28_000001_latest.sql`])
    await repo.git([`switch`, `-qc`, `feature`, `HEAD^`])
    await commitFiles(repo, [`docs/sub/guide.md`])
    const guide = `${repo.work}/docs/sub/guide.md`
    await Deno.writeTextFile(guide, `# Title\n${"a ".repeat(50)}b`)
    const docs = await repo.git([`push`, `origin`, `feature`])
    expect(docs.code).not.toBe(0)
    expect(docs.output).toContain(`docs/sub/guide.md:2`)
    expect(await repo.calls()).toEqual([])

    await Deno.writeTextFile(guide, `# Title\n${"a ".repeat(49)}ab`)
    await commitFiles(repo, [`${migrations}/t_2026_10_27_000001_new.sql`])
    const push = await repo.git([`push`, `origin`, `feature`])
    expect(push.code).not.toBe(0)
    expect(push.output).toContain(`sorts before t_2026_10_28_000001_latest.sql`)
    expect(push.output).toContain(`rename it to t_2026_10_28_000002_new.sql`)
    expect(push.output).not.toContain(`docs/sub/guide.md:2`)
    expect(await repo.installs()).toEqual([])
    expect(await repo.calls()).toEqual([])
  }))
