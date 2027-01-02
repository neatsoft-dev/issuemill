import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { dirname, join } from "@std/path"
import { stub } from "@std/testing/mock"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import { mergeGreen, NO_RULE } from "./merge-green.ts"
import { fakeCi, fakeLeads, fakeRedHeads, ROOM_NOW } from "./testing/fake-ci.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { MainMerged, mergeMainer, type MergeMainPull } from "./merge-main.ts"
import {
  type PrPushPorts,
  pushHead,
  pushRef,
  runtimeScratchFiles,
  type ScratchPorts,
  type ScratchRun,
  stepsOf,
} from "./scratch-tree.ts"

/**
 * The merge of main into a conflicting PR (`merge-main.ts`), on real git in a temporary home with
 * a bare `origin`. `deno` is faked. Needs `--allow-read --allow-write --allow-run=git`
 * (`infra/scripts/test.ts`).
 */

const PR = `acme/shop#12`
const BRANCH = `feat/thing`

/** The options `git` needs for a commit on any machine. */
const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=test@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]

/** Runs real git in `dir`; its trimmed stdout, or a throw with its stderr. */
async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

/** What a commit of the rig writes: a text, a program, a link, a submodule, `null` to delete. */
type Files = Record<
  string,
  string | null | { executable: string } | { link: string } | { submodule: string }
>

/**
 * A main checkout of `shop` under a temporary home with a bare `origin`. `main` starts with
 * `a.txt`, `b.txt` and a lock; {@link BRANCH} forks from it. `branch` and `main` commit `files` on
 * their branch and push it; `deno install` runs `install`, by default a lock that settles at once.
 * Every command is recorded. `ports` shortens the push's deadlines or hands it the engine's stop.
 */
async function rig(
  initial = `a\n`,
  ports: Partial<Pick<PrPushPorts, `pushMs` | `stop` | `stopPushMs` | `withoutCi`>> = {},
) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  const commit = async (on: string, files: Files) => {
    await git(main, `checkout`, `-q`, on)
    for (const [path, text] of Object.entries(files)) {
      const file = join(main, path)
      await Deno.mkdir(dirname(file), { recursive: true })
      if (typeof text === `string`) await Deno.writeTextFile(file, text)
      else if (text === null) await Deno.remove(file)
      else if (`executable` in text) {
        await Deno.writeTextFile(file, text.executable)
        await Deno.chmod(file, 0o755)
      } else {
        await Deno.remove(file).catch(() => null)
        let entry: string
        if (`link` in text) {
          // `git` writes the link: `Deno.symlink` needs a grant the group does not have.
          const blob = join(home, `link`)
          await Deno.writeTextFile(blob, text.link)
          entry = `120000,${await git(main, `hash-object`, `-w`, blob)}`
        } else entry = `160000,${text.submodule}`
        await git(main, `update-index`, `--add`, `--cacheinfo`, `${entry},${path}`)
        await git(main, `checkout`, `--`, path)
      }
    }
    await git(main, `add`, `-A`)
    await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `change ${on}`)
    await git(main, `push`, `-q`, `origin`, on)
    const head = await git(main, `rev-parse`, `HEAD`)
    await git(main, `checkout`, `-q`, `--detach`)
    return head
  }
  await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `first`)
  await commit(`main`, { "a.txt": initial, "b.txt": `b\n`, "deno.lock": `lock 0\n` })
  await git(main, `branch`, BRANCH, `main`)
  const state = {
    calls: [] as string[][],
    fail: (_argv: string[]) => false,
    install: (_dir: string, _frozen: boolean): Promise<RunCommandResult> => Promise.resolve(ok()),
    bunInstall: (_dir: string, _argv: string[]): Promise<RunCommandResult> => Promise.resolve(ok()),
    /** Every other `deno` or `bun` command: a generator. */
    generate: (_dir: string, _argv: string[]): Promise<RunCommandResult> => Promise.resolve(ok()),
    /** The push's result, or `null` to run it. */
    push: (_argv: string[], _signal: AbortSignal): RunCommandResult | null => null,
  }
  const run: ScratchRun = (argv, options) => {
    state.calls.push(argv)
    if (state.fail(argv)) {
      return Promise.resolve({ ...ok(), success: false, code: 1, stderr: BRANCH })
    }
    const answer = argv.includes(`push`) ? state.push(argv, options.signal) : null
    if (answer) return Promise.resolve(answer)
    // A generator comes behind `timeout`, as a push does.
    const inner = argv[0] === `timeout` ? argv.slice(3) : argv
    if (inner[0] === `deno`) {
      return inner[1] === `install`
        ? state.install(options.cwd!, inner.includes(`--frozen`))
        : state.generate(options.cwd!, inner)
    }
    if (inner[0] === `bun`) {
      return inner[1] === `install`
        ? state.bunInstall(options.cwd!, inner)
        : state.generate(options.cwd!, inner)
    }
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const merge = mergeMainer({
    run,
    files: runtimeScratchFiles,
    home,
    withoutCi: () => Promise.resolve(false),
    ...ports,
  })
  return {
    home,
    main,
    state,
    branch: (files: Files) => commit(BRANCH, files),
    onMain: (files: Files) => commit(`main`, files),
    /** Commits `files` on main and starts {@link BRANCH} over from it. */
    async start(files: Files) {
      await commit(`main`, files)
      await git(main, `branch`, `-f`, BRANCH, `main`)
      await git(main, `push`, `-q`, `-f`, `origin`, BRANCH)
    },
    /** The `deno` commands that ran. */
    denos: () => state.calls.filter((argv) => argv.includes(`deno`)),
    /** The `bun` commands that ran. */
    buns: () => state.calls.filter((argv) => argv.includes(`bun`)),
    /** Merges main into the PR whose gate passed on `head`. */
    merge: (head: string, over: Partial<MergeMainPull> = {}) =>
      merge({ pr: PR, head, base: `main`, branch: BRANCH, fork: false, ...over }),
    /** The remote branch's head. */
    remote: () => git(bare, `rev-parse`, `refs/heads/${BRANCH}`),
    /** The file `path` on the remote branch. */
    file: (path: string) => git(bare, `show`, `refs/heads/${BRANCH}:${path}`),
    parents: (commit: string) => git(bare, `log`, `-1`, `--format=%P`, commit),
    pushes: () => state.calls.filter((argv) => argv.includes(`push`)).length,
    /** The worktrees of the main checkout, what the scratch folder holds and the engine's refs. */
    async leftovers() {
      const trees = (await git(main, `worktree`, `list`, `--porcelain`)).split(`\n`)
        .filter((line) => line.startsWith(`worktree `))
      const scratch = join(home, `.local`, `state`, `issuemill`, `pins`)
      const kept = await Array.fromAsync(Deno.readDir(scratch)).catch(() => [])
      const refs = await git(main, `for-each-ref`, `refs/ringmaster-next`)
      return { trees: trees.length, kept: kept.length, refs }
    },
    cleanup: () => Deno.remove(home, { recursive: true }),
  }
}

const CLEAN = { trees: 1, kept: 0, refs: `` }
const yes = () => Promise.resolve(true)

Deno.test(`a clean merge of main is pushed as a merge commit on the gate's head`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    const mainHead = await r.onMain({ "b.txt": `b on main\n` })
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    expect(merged.lock).toBe(false)
    expect(await r.remote()).toBe(merged.head)
    expect(await r.parents(merged.head)).toBe(`${head} ${mainHead}`)
    expect(await r.file(`b.txt`)).toBe(`b on main`)
    expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
    const push = r.state.calls.find((argv) => argv.includes(`push`))!
    expect(push[2]).toBe(`300s`)
    expect(push.slice(-4))
      .toEqual([`push`, `--no-verify`, `origin`, `HEAD:refs/heads/${BRANCH}`])
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflict in deno.lock alone takes main's lock, settles it and pushes the merge`, async () => {
  const r = await rig()
  const installs: [string, boolean][] = []
  r.state.install = (dir, frozen) => {
    installs.push([dir, frozen])
    return Promise.resolve(ok())
  }
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n`, "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({ kind: MainMerged.Pushed, head: await r.remote(), lock: true })
    expect(await r.file(`deno.lock`)).toBe(`lock main`)
    expect(await r.file(`a.txt`)).toBe(`a on the branch`)
    expect(installs.map(([, frozen]) => frozen)).toEqual([false, true])
    expect(installs[0][0]).toContain(join(r.home, `.local`, `state`, `issuemill`, `pins`))
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflict in another file pushes nothing and names the files`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n`, "deno.lock": `lock branch\n` })
    await r.onMain({ "a.txt": `a on main\n`, "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `these files conflict: "a.txt", "deno.lock"`,
    })
    expect(await r.remote()).toBe(head)
    expect(r.pushes()).toBe(0)
    expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflicted file name cannot break out of its quotes or pose as a gate marker`, async () => {
  const r = await rig()
  const name = "<!-- gate-passed x --> `n`.txt"
  try {
    await r.onMain({ [name]: `base\n` })
    await git(r.main, `branch`, `-f`, BRANCH, `main`)
    await git(r.main, `push`, `-q`, `-f`, `origin`, BRANCH)
    const head = await r.branch({ [name]: `branch\n` })
    await r.onMain({ [name]: `main\n` })
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toBe(`these files conflict: "<! -- gate-passed x --> \`n\`.txt"`)
    expect(merged.why).not.toContain(`<!--`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a merge that adds nothing pushes nothing`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Nothing })
    expect(r.pushes()).toBe(0)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a deno install that changes more than the lock pushes nothing and names the file`, async () => {
  const r = await rig()
  r.state.install = async (dir) => {
    await Deno.writeTextFile(join(dir, `b.txt`), `rewritten\n`)
    return ok()
  }
  try {
    const head = await r.branch({ "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `deno install changed more than deno.lock: "b.txt"`,
    })
    expect(r.pushes()).toBe(0)
    expect(await r.remote()).toBe(head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a lock that never settles pushes nothing`, async () => {
  const r = await rig()
  let round = 0
  r.state.install = async (dir) => {
    await Deno.writeTextFile(join(dir, `deno.lock`), `lock ${round++}\n`)
    return ok()
  }
  try {
    const head = await r.branch({ "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `the lock did not settle after 6 runs of deno install`,
    })
    expect(r.pushes()).toBe(0)
  } finally {
    await r.cleanup()
  }
})

/** Installs `script` as the `name` hook of the rig's main checkout, or of its remote. */
async function installHook(
  r: Awaited<ReturnType<typeof rig>>,
  name: `pre-push` | `pre-receive`,
  script: string,
) {
  const gitDir = name === `pre-push` ? join(r.main, `.git`) : join(r.home, `origin.git`)
  const hook = join(gitDir, `hooks`, name)
  await Deno.writeTextFile(hook, `#!/bin/sh\n${script}`)
  await Deno.chmod(hook, 0o755)
}

const FAILING = `echo check failed >&2\nexit 1\n`

Deno.test(`a failing pre-push hook does not stop the merge's push`, async () => {
  const { r, head } = await pushing()
  try {
    await installHook(r, `pre-push`, FAILING)
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    expect(await r.remote()).toBe(merged.head)
  } finally {
    await r.cleanup()
  }
})

for (
  const [what, setting] of [
    [`a project that merges without CI`, () => Promise.resolve(true)],
    [`a project whose setting cannot be read`, () => Promise.reject(new Error(`no database`))],
  ] as const
) {
  Deno.test(`a failing pre-push hook stops the merge's push in ${what}`, async () => {
    const asked: string[] = []
    const r = await rig(undefined, {
      withoutCi: (project) => {
        asked.push(project)
        return setting()
      },
    })
    try {
      const head = await r.branch({ "a.txt": `a on the branch\n` })
      await r.onMain({ "b.txt": `b on main\n` })
      await installHook(r, `pre-push`, FAILING)
      const merged = await r.merge(head)
      if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
      expect(merged.why).toContain(`pushing the merge failed:`)
      expect(await r.remote()).toBe(head)
      expect(await r.leftovers()).toEqual(CLEAN)
      const push = r.state.calls.find((argv) => argv.includes(`push`))!
      expect(push[2]).toBe(`900s`)
      expect(push).not.toContain(`--no-verify`)
      expect(asked).toEqual([`shop`])
    } finally {
      await r.cleanup()
    }
  })
}

Deno.test(`a passing pre-push hook lets the merge's push through without CI`, async () => {
  const r = await rig(undefined, { withoutCi: () => Promise.resolve(true) })
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    await r.onMain({ "b.txt": `b on main\n` })
    await installHook(r, `pre-push`, `echo ran > "${join(r.home, `ran`)}"\n`)
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    expect(await r.remote()).toBe(merged.head)
    expect(await Deno.readTextFile(join(r.home, `ran`))).toBe(`ran\n`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a push the remote refuses leaves the branch as it was and names the push`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    await r.onMain({ "b.txt": `b on main\n` })
    await installHook(r, `pre-receive`, FAILING)
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`pushing the merge failed:`)
    expect(r.pushes()).toBe(1)
    expect(merged.why).toContain(`check failed`)
    expect(merged.why).not.toContain(BRANCH)
    expect(await r.remote()).toBe(head)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

/**
 * A hook of the remote, which `--no-verify` does not skip (or of the checkout), that waits `seconds` in a `sleep` of its own, whose pid it writes: `started`
 * resolves with it once the hook runs, and `gone` once that process has ended.
 */
async function slowHook(
  r: Awaited<ReturnType<typeof rig>>,
  seconds: number,
  name: `pre-push` | `pre-receive` = `pre-receive`,
) {
  const pidFile = join(r.home, `hook.pid`)
  await installHook(r, name, `sleep ${seconds} &\necho $! > "${pidFile}"\nwait\n`)
  const wait = () => new Promise((resolve) => setTimeout(resolve, 50))
  const started = async () => {
    for (const end = Date.now() + 30_000; Date.now() < end; await wait()) {
      const pid = await Deno.readTextFile(pidFile).catch(() => ``)
      if (pid.endsWith(`\n`)) return pid.trim()
    }
    throw new Error(`the ${name} hook never started`)
  }
  const gone = async () => {
    const pid = await started()
    for (const end = Date.now() + 10_000; Date.now() < end; await wait()) {
      // Deno refuses to read /proc without `--allow-all`, so `timeout`, which may run, reads it.
      const stat = await runCommand([`timeout`, `30`, `cat`, `/proc/${pid}/stat`])
      // `cat` exits 1 once the process is gone; a killed one nobody has reaped is in state Z.
      if (stat.success ? /\) [ZX] /.test(stat.stdout) : stat.code === 1) return true
    }
    return false
  }
  return { started, gone }
}

/** A rig whose PR is behind main and merges cleanly, so the merge ends in its push. */
async function pushing(ports: Parameters<typeof rig>[1] = {}) {
  const r = await rig(undefined, ports)
  const head = await r.branch({ "a.txt": `a on the branch\n` })
  await r.onMain({ "b.txt": `b on main\n` })
  return { r, head }
}

const LATE = `pushing the merge did not finish by its deadline`

Deno.test(`a merge push's own deadline is 5 minutes`, async () => {
  const { r, head } = await pushing()
  try {
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    const push = r.state.calls.find((argv) => argv.includes(`push`))!
    expect(push.slice(0, 3)).toEqual([`timeout`, `--kill-after=5s`, `300s`])
  } finally {
    await r.cleanup()
  }
})

/** `pushHead` and `pushRef` on the rig's checkout itself, each to a branch of its own. */
function directPushes(r: Awaited<ReturnType<typeof rig>>, pushMs?: number) {
  const calls: string[][] = []
  const run: ScratchRun = (argv, options) => {
    calls.push(argv)
    return runCommand(argv, options)
  }
  const ports: ScratchPorts = { run, files: runtimeScratchFiles, home: r.home, pushMs }
  const tree = { dir: r.main, git: (...args: string[]) => [`git`, `-C`, r.main, ...args] }
  const steps = stepsOf(run)
  return {
    calls,
    head: (branch: string, options?: { noVerify?: boolean }) =>
      pushHead(ports, steps, tree, branch, `pushing`, options),
    ref: (branch: string, options?: { noVerify?: boolean }) =>
      pushRef(ports, steps, tree, `HEAD:refs/heads/${branch}`, `pushing`, undefined, options),
  }
}

Deno.test(`a push runs the pre-push hook and waits 15 minutes unless told not to`, async () => {
  const r = await rig()
  try {
    await installHook(r, `pre-push`, FAILING)
    const push = directPushes(r)
    await expect(push.head(`by-head`)).rejects.toThrow(/check failed/)
    await expect(push.ref(`by-ref`)).rejects.toThrow(/check failed/)
    const refs = () => git(join(r.home, `origin.git`), `for-each-ref`, `refs/heads/by-*`)
    expect(await refs()).toBe(``)
    expect(push.calls.map((argv) => argv[2])).toEqual([`900s`, `900s`])
    await push.head(`by-head`, { noVerify: true })
    await push.ref(`by-ref`, { noVerify: true })
    expect((await refs()).split(`\n`)).toHaveLength(2)
    expect(push.calls.slice(2).map((argv) => [argv[2], argv[6], argv[7]])).toEqual([
      [`300s`, `push`, `--no-verify`],
      [`300s`, `push`, `--no-verify`],
    ])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a push by default is killed with its hanging pre-push hook at the deadline`, async () => {
  const r = await rig()
  try {
    // Long enough for a busy machine to start the hook before the deadline.
    const push = directPushes(r, 10_000)
    const hook = await slowHook(r, 30, `pre-push`)
    await expect(push.head(`by-head`)).rejects.toThrow(`pushing did not finish by its deadline`)
    expect(await hook.gone()).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a merge push whose hook hangs is killed at its deadline and pushes nothing`, async () => {
  // Long enough for a busy machine to start the hook before the deadline.
  const { r, head } = await pushing({ pushMs: 10_000 })
  const hook = await slowHook(r, 30)
  try {
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Stopped, why: LATE })
    expect(await r.remote()).toBe(head)
    expect(await hook.gone()).toBe(true)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

for (const [when, early] of [[`during the push`, false], [`before the push`, true]] as const) {
  Deno.test(`a stop ${when} cuts a hanging merge push short`, async () => {
    const stop = new AbortController()
    if (early) stop.abort()
    const { r, head } = await pushing({ stop: stop.signal, stopPushMs: 5_000 })
    const hook = await slowHook(r, 30)
    try {
      const merging = r.merge(head)
      await hook.started()
      stop.abort()
      expect(await merging).toEqual({ kind: MainMerged.Stopped, why: LATE })
      expect(await r.remote()).toBe(head)
      expect(await hook.gone()).toBe(true)
      expect(await r.leftovers()).toEqual(CLEAN)
    } finally {
      await r.cleanup()
    }
  })

  Deno.test(`a stop ${when} leaves a merge push that ends in time to finish`, async () => {
    const stop = new AbortController()
    if (early) stop.abort()
    const { r, head } = await pushing({ stop: stop.signal, stopPushMs: 60_000 })
    const hook = await slowHook(r, 1)
    try {
      const merging = r.merge(head)
      await hook.started()
      stop.abort()
      const merged = await merging
      if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
      expect(await r.remote()).toBe(merged.head)
    } finally {
      await r.cleanup()
    }
  })
}

Deno.test(`#2655 a repair that a merge of another pull request made stale is not pushed`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({
      "deno.lock": `lock of the branch\n`,
      "a.txt": `a on the branch\n`,
    })
    await r.onMain({ "deno.lock": `lock of main\n` })
    let moved = false
    r.state.install = async () => {
      // Another pull request merges while this repair installs, and changes the same line.
      if (!moved) await r.onMain({ "a.txt": `a from the other pull request\n` })
      moved = true
      return ok()
    }
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Stale })
    expect(r.pushes()).toBe(0)
    expect(await r.remote()).toBe(head)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#2655 a repair is not pushed when main moved in another line of a file it changes`, async () => {
  const r = await rig()
  try {
    const lines = (first: string, last: string) => `${first}\n${`same\n`.repeat(20)}${last}\n`
    await r.start({ "c.txt": lines(`first`, `last`) })
    const head = await r.branch({
      "deno.lock": `lock of the branch\n`,
      "c.txt": lines(`first of the branch`, `last`),
    })
    await r.onMain({ "deno.lock": `lock of main\n` })
    let moved = false
    r.state.install = async () => {
      if (!moved) await r.onMain({ "c.txt": lines(`first`, `last of the other pull request`) })
      moved = true
      return ok()
    }
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Stale })
    expect(await r.remote()).toBe(head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#2655 a repair is not pushed when main took its new file's name for a folder`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "deno.lock": `lock of the branch\n`, "new": `a file\n` })
    await r.onMain({ "deno.lock": `lock of main\n` })
    let moved = false
    r.state.install = async () => {
      if (!moved) await r.onMain({ "new/sub.txt": `from the other pull request\n` })
      moved = true
      return ok()
    }
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Stale })
    expect(r.pushes()).toBe(0)
    expect(await r.remote()).toBe(head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#2655 a repair is still pushed when main moved in files it does not touch`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "deno.lock": `lock of the branch\n` })
    await r.onMain({ "deno.lock": `lock of main\n` })
    let moved = false
    r.state.install = async () => {
      if (!moved) await r.onMain({ "b.txt": `b from the other pull request\n` })
      moved = true
      return ok()
    }
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    expect(await r.remote()).toBe(merged.head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a branch that moved past the gate's head is never overwritten`, async () => {
  const r = await rig()
  try {
    const gated = await r.branch({ "a.txt": `a on the branch\n` })
    const moved = await r.branch({ "a.txt": `a moved on\n` })
    await r.onMain({ "b.txt": `b on main\n` })
    const merged = await r.merge(gated)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`pushing the merge failed:`)
    expect(await r.remote()).toBe(moved)
  } finally {
    await r.cleanup()
  }
})

for (const site of [`initial`, `refresh`] as const) {
  for (const failures of [0, 1, 3, `abort`] as const) {
    const outcome = failures === `abort` ? `an abort` : `${failures} failed attempts`
    Deno.test(`#2297 ${site} fetch respects the retry limit after ${outcome}`, async () => {
      const r = await rig()
      try {
        const head = await r.branch({ "a.txt": `branch\n` })
        await r.onMain({ "b.txt": `main\n` })
        let deadline: AbortController
        using _ = stub(AbortSignal, `timeout`, () => (deadline = new AbortController()).signal)
        let attempts = 0
        r.state.fail = (argv) => {
          if (argv[3] !== `fetch`) return false
          const initial = argv.some((arg) => arg.includes(`merge-head/`))
          if (initial !== (site === `initial`)) return false
          attempts++
          if (failures === `abort`) {
            deadline.abort()
            return true
          }
          return attempts <= failures
        }
        const merged = await r.merge(head)
        const pushed = failures === 0 || failures === 1
        expect(attempts).toBe(failures === `abort` ? 1 : Math.min(3, failures + 1))
        expect(merged.kind).toBe(
          pushed ? MainMerged.Pushed : site === `initial` ? MainMerged.Stopped : MainMerged.Stale,
        )
        expect(r.pushes()).toBe(pushed ? 1 : 0)
        if (!pushed) expect(await r.remote()).toBe(head)
        if (merged.kind === MainMerged.Stopped) expect(merged.why).not.toContain(BRANCH)
        expect(await r.leftovers()).toEqual(CLEAN)
      } finally {
        await r.cleanup()
      }
    })
  }
}

Deno.test(`a failed fetch keeps the head branch's name out of the answer`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `x\n` })
    const merged = await r.merge(head, { branch: `feat/gone` })
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`fetching the branches failed:`)
    expect(merged.why).not.toContain(`feat/gone`)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

for (
  const [what, over] of [
    [`a head branch git would read as an option`, { branch: `-x` }],
    [`a head branch that is main`, { branch: `main` }],
    [`a head branch that is its base`, { branch: `dev`, base: `dev` }],
    [`a head branch with a range`, { branch: `a..b` }],
    [`a base branch that would force a push`, { base: `+main` }],
    [`a head branch in a fork`, { fork: true }],
    [`a head that is no full commit id`, { head: `HEAD` }],
    [`a reference that is no owner/repo#n`, { pr: `acme/..#1` }],
  ] as const
) {
  Deno.test(`${what} stops the merge before any command runs`, async () => {
    const calls: string[][] = []
    const merge = mergeMainer({
      run: (argv) => {
        calls.push(argv)
        return Promise.resolve(ok())
      },
      // Files that always work, so only the input checks can stop the merge before a command.
      files: {
        readText: () => Promise.resolve(null),
        writeText: () => Promise.resolve(),
        mkdirp: () => Promise.resolve(),
        makeTempDir: (parent) => Promise.resolve(`${parent}/tmp.x`),
        removeTree: () => Promise.resolve(),
        readDir: () => Promise.resolve([]),
        lock: () => Promise.resolve({ release: () => Promise.resolve() }),
      },
      home: `/nowhere`,
      withoutCi: () => Promise.resolve(false),
    })
    const pull = { pr: PR, head: `a`.repeat(40), base: `main`, branch: BRANCH, fork: false }
    const merged = await merge({ ...pull, ...over })
    expect(merged.kind).toBe(MainMerged.Stopped)
    expect(calls).toEqual([])
  })
}

Deno.test(`#1460: a squash already on main identifies the landing commit without pushing`, async () => {
  const r = await rig()
  try {
    const files = { "a.txt": `landed\n` }
    const head = await r.branch(files)
    const commit = await r.onMain({ ...files, "b.txt": `stacked\n` })
    await r.onMain({ "b.txt": `later\n` })
    expect(await r.merge(head, { confirmLanding: yes })).toEqual({
      kind: MainMerged.Landed,
      commit,
    })
    expect(r.pushes()).toBe(0)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#1460: choosing main's lock alone cannot prove a PR landed`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "deno.lock": `branch\n` })
    await r.onMain({ "deno.lock": `main\n` })
    expect(await r.merge(head, { confirmLanding: yes })).toEqual({
      kind: MainMerged.Pushed,
      head: await r.remote(),
      lock: true,
    })
    expect(r.pushes()).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#1460: a conflicting squash includes the PR's line and changes the next one`, async () => {
  const r = await rig(`one\ntwo\nthree\n`)
  try {
    const head = await r.branch({ "a.txt": `one\nTWO\nthree\n`, "b.txt": `also needed\n` })
    const commit = await r.onMain({ "a.txt": `one\nTWO\nTHREE\n`, "b.txt": `also needed\n` })
    await r.onMain({ "other": `later\n` })
    const gh = fakeGh()
    const leads = fakeLeads()
    const repo = `acme/shop`
    const author = { login: `acme` }
    const view = {
      title: `thing`,
      author,
      state: `OPEN`,
      headRefOid: head,
      isDraft: false,
      mergeable: `CONFLICTING`,
      mergeStateStatus: `DIRTY`,
      baseRefName: `main`,
      headRefName: BRANCH,
      isCrossRepository: false,
      closingIssuesReferences: [],
      comments: [{ author, body: `<!-- agent -->\n<!-- gate-passed ${head} -->` }],
      statusCheckRollup: [{ name: `ci`, conclusion: `SUCCESS` }],
    }
    gh.mergeViews.set(PR, view)
    gh.mergeViews.set(`${repo}#7`, { ...view, state: `MERGED` })
    gh.pulls.set(repo, [{ number: 7, author, title: `stack`, mergeCommit: { oid: commit } }])
    gh.mainCommits.set(repo, [{ oid: commit, state: `SUCCESS`, contexts: [] }])
    const log: string[] = []
    await mergeGreen([{
      pr: PR,
      head,
      item: `${repo}#1`,
      title: view.title,
      passedAt: `2026-12-01T00:00:00Z`,
      fixesRedMain: false,
      redFix: null,
      builtFor: null,
      checks: { ...NO_RULE, merging: true },
      stopped: null,
    }], {
      github: ghCli(gh.exec),
      manualOnly: () => Promise.resolve(false),
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ci: fakeCi(),
      redHeads: fakeRedHeads(),
      room: { why: () => Promise.resolve(null), take: () => {} },
      startLead: leads.startLead,
      mergeMain: (pull) => r.merge(head, pull),
      checkouts: null,
      now: () => ROOM_NOW,
      wait: () => Promise.resolve(),
      log: (line) => log.push(line),
    })
    expect(log[0]).toContain(`closed: already landed in ${repo}#7`)
    expect(gh.calls.some((args) => args.slice(1, 4).join(` `) === `pr close 12`)).toBe(true)
    expect(leads.started).toEqual([])
    await r.onMain({ "b.txt": `b\n` })
    expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    await r.onMain({ "a.txt": `one\nDIFFERENT\nTHREE\n`, "b.txt": `also needed\n` })
    expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    expect(r.pushes()).toBe(0)
  } finally {
    await r.cleanup()
  }
})

for (
  const [what, initial, pr, main] of [
    [
      `a sorted import insertion leaves the import the PR replaced`,
      `import a\nimport c\nimport d\n`,
      `import a\nimport b\nimport d\n`,
      `import a\nimport b\nimport c\n`,
    ],
    [
      `swapped lines put the PR's replacement at the same index by accident`,
      `one\ntwo\nthree\nfour\nfive\n`,
      `one\none\nthree\nfour\nfive\n`,
      `two\none\nTHREE\nfour\nfive\n`,
    ],
    [
      `a squash that joins two lines and adds one elsewhere shifts its edits off the PR's`,
      `a\nb\nc\nd\ne\nf\n`,
      `a\nb\nd\nd\ne\nf\n`,
      `a\nX\nd\ne\nY\nf\n`,
    ],
  ]
) {
  Deno.test(`#1460: ${what}`, async () => {
    const r = await rig(initial)
    try {
      const head = await r.branch({ "a.txt": pr })
      await r.onMain({ "a.txt": main })
      expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    } finally {
      await r.cleanup()
    }
  })
}

for (
  const [what, confirm] of [
    [`declines`, () => Promise.resolve(false)],
    [`throws`, () => Promise.reject(new Error(`no`))],
  ] as const
) {
  Deno.test(`#1496: a callback that ${what} leaves a conflicting landed PR stopped on its files`, async () => {
    const r = await rig(`one\ntwo\nthree\n`)
    try {
      const head = await r.branch({ "a.txt": `one\nTWO\nthree\n` })
      await r.onMain({ "a.txt": `one\nTWO\nTHREE\n` })
      const merged = await r.merge(head, { confirmLanding: confirm })
      expect(merged).toEqual({ kind: MainMerged.Stopped, why: `these files conflict: "a.txt"` })
      expect(r.pushes()).toBe(0)
    } finally {
      await r.cleanup()
    }
  })

  Deno.test(`#1496: a callback that ${what} pushes the merge of a clean landed PR`, async () => {
    const r = await rig()
    try {
      const files = { "a.txt": `landed\n` }
      const head = await r.branch(files)
      await r.onMain({ ...files, "b.txt": `stacked\n` })
      const merged = await r.merge(head, { confirmLanding: confirm })
      expect(merged).toEqual({ kind: MainMerged.Pushed, head: await r.remote(), lock: false })
      expect(r.pushes()).toBe(1)
    } finally {
      await r.cleanup()
    }
  })
}

// Conflicts in generated files and version pins (docs/queue-conflicts.md, "A conflicting PR").

type Rig = Awaited<ReturnType<typeof rig>>

const LIST = `.ringmaster/generated.json`
const RUN = [[`deno`, `task`, `llms`]]
const listOf = (...files: string[]) => JSON.stringify({ files, run: RUN })

/** A manifest pinning `@a/b` at `version`, its `name` far enough from the pin to merge apart. */
const manifest = (version: string, name = `x`) =>
  `{\n  "imports": {\n    "@a/b": "jsr:@a/b@${version}"\n  },\n\n\n\n  "name": "${name}"\n}\n`

/** Two pins on adjacent lines, so a change of either is one conflict block. */
const twoPins = (a: string, b: string) =>
  `{\n"imports": {\n"a": "jsr:@a/a@${a}",\n"b": "jsr:@a/b@${b}"\n}\n}\n`

/** A generator that writes `files` into the scratch tree. */
const writes = (files: Record<string, string>) => async (dir: string) => {
  for (const [path, text] of Object.entries(files)) {
    await Deno.mkdir(dirname(join(dir, path)), { recursive: true })
    await Deno.writeTextFile(join(dir, path), text)
  }
  return ok()
}

/**
 * A rig whose branch and main changed `base` as `pr` and `main`, handed to `check`; every
 * leftover must be gone afterwards.
 */
async function diverged(
  files: { base: Files; pr: Files; main: Files },
  check: (r: Rig, head: string) => Promise<void>,
) {
  const r = await rig()
  try {
    await r.start(files.base)
    const head = await r.branch(files.pr)
    await r.onMain(files.main)
    await check(r, head)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
}

/** Merges and expects the settled files `settled` pushed. */
async function pushed(r: Rig, head: string, settled: string[]) {
  expect(await r.merge(head)).toEqual({
    kind: MainMerged.Pushed,
    head: await r.remote(),
    lock: false,
    settled,
  })
  expect(r.pushes()).toBe(1)
}

/** Merges and expects a stop saying `why`, with nothing pushed. */
async function stops(r: Rig, head: string, why: string) {
  expect(await r.merge(head)).toEqual({ kind: MainMerged.Stopped, why })
  expect(r.pushes()).toBe(0)
  expect(await r.remote()).toBe(head)
}

Deno.test(`a lock-only conflict never reads the generated list or runs a generator`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`) },
    pr: { "deno.lock": `lock branch\n` },
    main: { "deno.lock": `lock main\n` },
  }, async (r, head) => {
    expect(await r.merge(head)).toEqual({
      kind: MainMerged.Pushed,
      head: await r.remote(),
      lock: true,
    })
    expect(r.state.calls.some((argv) => argv.includes(`ls-tree`))).toBe(false)
    // Past `timeout --kill-after=5s 600s deno`.
    expect(r.denos().map((argv) => argv[4])).toEqual([`install`, `install`])
  }))

for (
  const [what, pr, main, kept] of [
    [`main's higher version`, `1.1.0`, `1.2.0`, `1.2.0`],
    [`the PR's higher version`, `1.3.0`, `1.2.0`, `1.3.0`],
  ]
) {
  Deno.test(`a conflict in a pin alone takes ${what}, settles the lock and pushes`, () =>
    diverged({
      base: { "deno.json": manifest(`1.0.0`) },
      pr: { "deno.json": manifest(pr) },
      main: { "deno.json": manifest(main) },
    }, async (r, head) => {
      await pushed(r, head, [`deno.json`])
      expect(await r.file(`deno.json`)).toBe(manifest(kept).trim())
      expect(r.denos().map((argv) => argv.join(` `))).toEqual([
        `timeout --kill-after=5s 600s deno install`,
        `timeout --kill-after=5s 600s deno install --frozen`,
      ])
    }))
}

Deno.test(`the PR's other edit to a manifest survives its pin conflict`, () =>
  diverged({
    base: { "deno.json": manifest(`1.0.0`) },
    pr: { "deno.json": manifest(`1.1.0`, `renamed`) },
    main: { "deno.json": manifest(`1.2.0`) },
  }, async (r, head) => {
    await pushed(r, head, [`deno.json`])
    expect(await r.file(`deno.json`)).toBe(manifest(`1.2.0`, `renamed`).trim())
  }))

Deno.test(`a settled pin alone also runs the list's commands`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n`, "deno.json": manifest(`1.0.0`) },
    pr: { "deno.json": manifest(`1.1.0`) },
    main: { "deno.json": manifest(`1.2.0`) },
  }, async (r, head) => {
    r.state.generate = writes({ "llms.txt": `generated\n` })
    await pushed(r, head, [`deno.json`])
    expect(await r.file(`llms.txt`)).toBe(`generated`)
  }))

Deno.test(`an invalid list does not stop a conflict that needs none`, () =>
  diverged({
    base: { [LIST]: `{`, "deno.json": manifest(`1.0.0`) },
    pr: { "deno.json": manifest(`1.1.0`) },
    main: { "deno.json": manifest(`1.2.0`) },
  }, (r, head) => pushed(r, head, [`deno.json`])))

Deno.test(`a listed manifest is taken from main as a generated file, whatever changed in it`, () =>
  diverged({
    base: { [LIST]: listOf(`deno.json`), "deno.json": manifest(`1.0.0`) },
    pr: { "deno.json": manifest(`^3.0.0`) },
    main: { "deno.json": manifest(`^2.0.0`) },
  }, async (r, head) => {
    await pushed(r, head, [`deno.json`])
    expect(await r.file(`deno.json`)).toBe(manifest(`^2.0.0`).trim())
  }))

Deno.test(`conflicts in a pin and the lock are settled together`, () =>
  diverged({
    base: { "deno.json": manifest(`1.0.0`) },
    pr: { "deno.json": manifest(`1.1.0`), "deno.lock": `lock branch\n` },
    main: { "deno.json": manifest(`1.2.0`), "deno.lock": `lock main\n` },
  }, async (r, head) => {
    await pushed(r, head, [`deno.json`, `deno.lock`])
    expect(await r.file(`deno.lock`)).toBe(`lock main`)
    expect(await r.file(`deno.json`)).toBe(manifest(`1.2.0`).trim())
  }))

for (
  const [what, base, pr, main] of [
    [`the PR lowered a pin`, manifest(`1.2.0`), manifest(`1.0.0`), manifest(`1.3.0`)],
    [`main lowered a pin`, manifest(`1.2.0`), manifest(`1.3.0`), manifest(`1.0.0`)],
    [`a range changed`, manifest(`^1.0.0`), manifest(`^1.1.0`), manifest(`^1.2.0`)],
    [
      `the block holds another edit`,
      twoPins(`1.0.0`, `1.0.0`),
      twoPins(`1.1.0`, `1.0.0`).replace(`"b"`, `"c"`),
      twoPins(`1.2.0`, `1.0.0`),
    ],
    [`the PR deleted it`, manifest(`1.0.0`), null, manifest(`1.2.0`)],
  ]
) {
  Deno.test(`a manifest conflict where ${what} stops the merge, naming the file`, () =>
    diverged({
      base: { "deno.json": base },
      pr: { "deno.json": pr },
      main: { "deno.json": main },
    }, async (r, head) => {
      await stops(r, head, `these files conflict: "deno.json"`)
      expect(r.denos()).toEqual([])
    }))
}

Deno.test(`a conflict in a generated file takes main's and runs the generator in the tree`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n` },
    pr: { "llms.txt": `branch\n` },
    main: { "llms.txt": `main\n` },
  }, async (r, head) => {
    const seen: string[] = []
    r.state.generate = async (dir) => {
      seen.push(dir, await Deno.readTextFile(join(dir, `llms.txt`)))
      return writes({ "llms.txt": `generated\n` })(dir)
    }
    await pushed(r, head, [`llms.txt`])
    expect(await r.file(`llms.txt`)).toBe(`generated`)
    expect(seen).toEqual([
      expect.stringContaining(join(r.home, `.local`, `state`, `issuemill`, `pins`)),
      `main\n`,
    ])
    expect(r.denos()).toEqual([
      [`timeout`, `--kill-after=5s`, `600s`, `deno`, `task`, `llms`],
    ])
  }))

Deno.test(`a generator's new, changed and deleted files in a listed folder are pushed`, () =>
  diverged({
    base: { [LIST]: listOf(`llms/`), "llms/[a].txt": `old\n`, "llms/gone.txt": `gone\n` },
    pr: { "llms/[a].txt": `branch\n` },
    main: { "llms/[a].txt": `main\n` },
  }, async (r, head) => {
    r.state.generate = async (dir) => {
      await Deno.remove(join(dir, `llms/gone.txt`))
      return writes({ "llms/[a].txt": `all\n`, "llms/new.txt": `new\n` })(dir)
    }
    await pushed(r, head, [`llms/[a].txt`])
    expect(await r.file(`llms/[a].txt`)).toBe(`all`)
    expect(await r.file(`llms/new.txt`)).toBe(`new`)
    await expect(r.file(`llms/gone.txt`)).rejects.toThrow()
  }))

Deno.test(`conflicts in a generated file, a pin and the lock are settled together`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n`, "deno.json": manifest(`1.0.0`) },
    pr: { "llms.txt": `branch\n`, "deno.json": manifest(`1.1.0`), "deno.lock": `lock branch\n` },
    main: { "llms.txt": `main\n`, "deno.json": manifest(`1.2.0`), "deno.lock": `lock main\n` },
  }, async (r, head) => {
    r.state.generate = writes({ "llms.txt": `generated\n` })
    await pushed(r, head, [`deno.json`, `deno.lock`, `llms.txt`])
    expect(await r.file(`llms.txt`)).toBe(`generated`)
    expect(await r.file(`deno.json`)).toBe(manifest(`1.2.0`).trim())
    expect(r.denos().map((argv) => argv.at(-1))).toEqual([`install`, `--frozen`, `llms`])
  }))

Deno.test(`a settled merge that leaves main's tree is not taken for a landed PR`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n` },
    pr: { "llms.txt": `branch\nmore\n` },
    main: { "llms.txt": `main\n` },
  }, async (r, head) => {
    const asked: string[] = []
    const confirmLanding = (commit: string) => Promise.resolve(asked.push(commit) > 0)
    expect((await r.merge(head, { confirmLanding })).kind).toBe(MainMerged.Pushed)
    expect(asked).toEqual([])
  }))

Deno.test(`a landed PR whose only conflict is a pin is still closed, not settled`, () =>
  diverged({
    base: { "deno.json": twoPins(`1.0.0`, `1.0.0`) },
    pr: { "deno.json": twoPins(`1.1.0`, `1.0.0`) },
    main: { "deno.json": twoPins(`1.1.0`, `1.1.0`) },
  }, async (r, head) => {
    expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Landed)
    expect(r.pushes()).toBe(0)
  }))

Deno.test(`a generated and an ordinary file in conflict stop naming both, with no deno run`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n` },
    pr: { "llms.txt": `branch\n`, "a.txt": `branch\n` },
    main: { "llms.txt": `main\n`, "a.txt": `main\n` },
  }, async (r, head) => {
    await stops(r, head, `these files conflict: "a.txt", "llms.txt"`)
    expect(r.denos()).toEqual([])
  }))

Deno.test(`a list that only the PR's branch has does not count`, () =>
  diverged({
    base: { "llms.txt": `old\n` },
    pr: { [LIST]: listOf(`llms.txt`), "llms.txt": `branch\n` },
    main: { "llms.txt": `main\n` },
  }, async (r, head) => {
    await stops(r, head, `these files conflict: "llms.txt"`)
    expect(r.denos()).toEqual([])
  }))

for (
  const [what, list, reason] of [
    [`no list`, null, ``],
    [`an invalid list`, `{`, `; the generated files list in acme/shop is not JSON`],
    [
      `a symlink as the list`,
      { link: `../llms.txt` },
      `; the generated files list in acme/shop is no regular file`,
    ],
  ] as const
) {
  Deno.test(`with ${what} on main, a generated file's conflict stops the merge`, () =>
    diverged({
      base: { "llms.txt": `old\n`, ...(list === null ? {} : { [LIST]: list }) },
      pr: { "llms.txt": `branch\n` },
      main: { "llms.txt": `main\n` },
    }, async (r, head) => {
      await stops(r, head, `these files conflict: "llms.txt"${reason}`)
      expect(r.denos()).toEqual([])
    }))
}

/** A conflict in the generated `llms.txt` alone. */
const generatedConflict = {
  base: { [LIST]: listOf(`llms.txt`), "llms.txt": `old\n` },
  pr: { "llms.txt": `branch\n` },
  main: { "llms.txt": `main\n` },
}

for (
  const [what, code, why] of [
    [`fails`, 1, `running "deno task llms" failed: boom`],
    [`passes its deadline`, 124, `running "deno task llms" did not finish by its deadline`],
  ] as const
) {
  Deno.test(`a generator that ${what} stops the merge`, () =>
    diverged(generatedConflict, async (r, head) => {
      r.state.generate = () => Promise.resolve({ success: false, code, stdout: ``, stderr: `boom` })
      await stops(r, head, why)
    }))
}

for (
  const [what, path] of [
    [`changes an unlisted file`, `b.txt`],
    [`adds an unlisted file`, `extra.txt`],
    [`rewrites the lock that never conflicted`, `deno.lock`],
  ]
) {
  Deno.test(`a generator that ${what} stops the merge, naming it`, () =>
    diverged(generatedConflict, async (r, head) => {
      r.state.generate = writes({ [path]: `rewritten\n` })
      await stops(r, head, `the generators changed files the list does not name: "${path}"`)
    }))
}

/** Replaces `path` in the scratch tree with a symlink, through `git` as {@link Files} does. */
const links = (path: string) => async (dir: string) => {
  const blob = await git(dir, `rev-parse`, `HEAD:a.txt`)
  await git(dir, `update-index`, `--add`, `--cacheinfo`, `120000,${blob},${path}`)
  await git(dir, `checkout`, `-f`, `--`, path)
  return ok()
}

Deno.test(`a generator that leaves a symlink at a listed path stops the merge`, () =>
  diverged(generatedConflict, async (r, head) => {
    r.state.generate = links(`llms.txt`)
    await stops(r, head, `"llms.txt" is no regular file`)
  }))

Deno.test(`a lock left as a symlink stops the merge`, () =>
  diverged({
    base: {},
    pr: { "deno.lock": `lock branch\n` },
    main: { "deno.lock": `lock main\n` },
  }, async (r, head) => {
    r.state.install = links(`deno.lock`)
    await stops(r, head, `"deno.lock" is no regular file`)
  }))

for (
  const [what, base, pr] of [
    [`the PR removed the final newline`, `\n`, ``],
    [`no side has a final newline`, ``, ``],
  ]
) {
  Deno.test(`a pin conflict on the last line, where ${what}, stops the merge`, () => {
    const line = (version: string) => `{ "imports": { "@a/b": "jsr:@a/b@${version}" } }`
    return diverged({
      base: { "deno.json": line(`1.0.0`) + base },
      pr: { "deno.json": line(`1.1.0`) + pr },
      main: { "deno.json": line(`1.2.0`) + base },
    }, (r, head) => stops(r, head, `these files conflict: "deno.json"`))
  })
}

Deno.test(`a generator that stages an unlisted file itself still stops the merge`, () =>
  diverged(generatedConflict, async (r, head) => {
    r.state.generate = async (dir) => {
      await writes({ "extra.txt": `x\n` })(dir)
      await git(dir, `add`, `extra.txt`)
      return ok()
    }
    await stops(r, head, `the generators changed files the list does not name: "extra.txt"`)
  }))

for (
  const [what, pr, main] of [
    [`the PR`, null, `main\n`],
    [`main`, `branch\n`, null],
  ]
) {
  Deno.test(`a generated file ${what} deleted stops the merge`, () =>
    diverged({
      base: generatedConflict.base,
      pr: { "llms.txt": pr },
      main: { "llms.txt": main },
    }, async (r, head) => {
      await stops(r, head, `"llms.txt" was deleted on one side`)
      expect(r.denos()).toEqual([])
    }))
}

for (
  const [who, pr, main] of [
    [`the PR`, { executable: manifest(`1.1.0`) }, manifest(`1.2.0`)],
    [`main`, manifest(`1.1.0`), { executable: manifest(`1.2.0`) }],
  ] as const
) {
  Deno.test(`a pin conflict where ${who} also changed the file's mode stops the merge`, () =>
    diverged({
      base: { "deno.json": manifest(`1.0.0`) },
      pr: { "deno.json": pr },
      main: { "deno.json": main },
    }, async (r, head) => {
      await stops(r, head, `these files conflict: "deno.json"`)
      expect(r.denos()).toEqual([])
    }))
}

Deno.test(`a manifest that is a symlink is never read, and stops the merge`, () =>
  diverged({
    base: { "deno.json": { link: `a.txt` } },
    pr: { "deno.json": { link: `b.txt` } },
    main: { "deno.json": { link: `deno.lock` } },
  }, async (r, head) => {
    await stops(r, head, `these files conflict: "deno.json"`)
    expect(r.state.calls.some((argv) => argv.includes(`--conflict=diff3`))).toBe(false)
  }))

/** A conflict in the lock alone. */
const lockConflict = {
  base: {},
  pr: { "deno.lock": `lock branch\n` },
  main: { "deno.lock": `lock main\n` },
}

/** A conflict in a pin alone, on a base whose list names `files`, if any. */
const pinConflict = (...files: string[]) => ({
  base: {
    ...(files.length ? { [LIST]: listOf(...files) } : {}),
    "deno.json": manifest(`1.0.0`),
  },
  pr: { "deno.json": manifest(`1.1.0`) },
  main: { "deno.json": manifest(`1.2.0`) },
})

/**
 * Settles `files` with a symlink at `link` that leads to `target` in the rig's home, left there by
 * the PR or, with `held`, by main before the PR. Every `deno` command would write `out`. Expects a
 * stop naming the link, with no command run and nothing written through it.
 */
const refusesLink = (
  files: { base: Files; pr: Files; main: Files },
  { link, target, out, held = false }: {
    link: string
    target: string
    out: string
    held?: boolean
  },
) =>
  diverged({ base: {}, pr: {}, main: {} }, async (r) => {
    const sentinel = join(r.home, `sentinel`)
    await Deno.mkdir(sentinel)
    await Deno.writeTextFile(join(sentinel, `kept`), `kept\n`)
    const symlink = { [link]: { link: join(r.home, target) } }
    await r.start({ ...files.base, ...(held ? symlink : {}) })
    const head = await r.branch({ ...files.pr, ...(held ? {} : symlink) })
    await r.onMain(files.main)
    r.state.generate = r.state.install = writes({ [out]: `out\n` })
    const merged = await r.merge(head)
    expect((await Array.fromAsync(Deno.readDir(sentinel))).map((one) => one.name)).toEqual([`kept`])
    expect(await Deno.readTextFile(join(sentinel, `kept`))).toBe(`kept\n`)
    expect(merged).toEqual({ kind: MainMerged.Stopped, why: `"${link}" is no regular file` })
    expect(r.denos()).toEqual([])
    expect(r.pushes()).toBe(0)
    expect(await r.remote()).toBe(head)
  })

for (
  const [what, listed, link, target, out] of [
    [`a listed file`, `llms.txt`, `llms.txt`, `sentinel/kept`, `llms.txt`],
    [`a listed folder`, `llms/`, `llms`, `sentinel`, `llms/a.txt`],
    [
      `a folder above a listed file`,
      `docs/api/llms.txt`,
      `docs`,
      `sentinel`,
      `docs/api/llms.txt`,
    ],
    [`a path in a listed folder`, `llms/`, `llms/a.txt`, `sentinel/kept`, `llms/a.txt`],
    [`the lock`, null, `deno.lock`, `sentinel/kept`, `deno.lock`],
  ] as const
) {
  const files = pinConflict(...(listed === null ? [] : [listed]))
  Deno.test(`a symlink the PR left at ${what} stops a settled merge before any deno command`, () =>
    refusesLink(files, { link, target, out }))
  Deno.test(`main's own symlink at ${what} stops a settled merge before any deno command`, () =>
    refusesLink(files, { link, target, out, held: true }))
}

Deno.test(`a symlink the PR left at the lock stops a merge where only a generated file conflicts`, () =>
  refusesLink(generatedConflict, { link: `deno.lock`, target: `sentinel/kept`, out: `deno.lock` }))

Deno.test(`a node_modules symlink the PR added stops a merge where only the lock conflicts`, () =>
  refusesLink(lockConflict, { link: `node_modules`, target: `sentinel`, out: `node_modules/a` }))

Deno.test(`a submodule the PR added stops a settled merge, even one .gitmodules says to ignore`, () =>
  diverged(lockConflict, async (r, commit) => {
    const head = await r.branch({
      ".gitmodules": `[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = all\n`,
      sub: { submodule: commit },
    })
    await stops(r, head, `"sub" is no regular file`)
    expect(r.denos()).toEqual([])
  }))

Deno.test(`main's own symlink elsewhere, or one the PR deleted, does not stop a settled merge`, () => {
  const { base, pr, main } = pinConflict(`llms.txt`)
  return diverged({
    base: { ...base, "fixtures/link": { link: `../a.txt` }, gone: { link: `a.txt` } },
    pr: { ...pr, gone: null },
    main,
  }, async (r, head) => {
    await pushed(r, head, [`deno.json`])
    expect(await r.file(`fixtures/link`)).toBe(`../a.txt`)
  })
})

for (
  const [what, text] of [
    [`a path`, `{ "lock": "../outside.lock" }`],
    [`an object with a path`, `{ "lock": { "path": "../outside.lock" } }`],
    [`a path behind a carriage return`, `{"lock":"../outside.lock" //\r ,"lock":true\n}`],
    [`a path in single quotes, which only deno reads`, `{ 'lock': '../outside.lock' }`],
  ]
) {
  Deno.test(`a root manifest whose lock setting is ${what} stops a settled merge`, () =>
    diverged({
      ...lockConflict,
      pr: { ...lockConflict.pr, "deno.jsonc": text },
    }, async (r, head) => {
      await stops(r, head, `"deno.jsonc" may keep its lock outside deno.lock`)
      expect(r.denos()).toEqual([])
    }))
}

Deno.test(`a root manifest's lock setting without a path does not stop a settled merge`, () =>
  diverged({
    ...lockConflict,
    base: { "deno.json": `{ "lock": { "frozen": false } }`, "deno.jsonc": `{ "lock": true }` },
  }, async (r, head) => {
    expect((await r.merge(head)).kind).toBe(MainMerged.Pushed)
  }))

for (
  const [what, keyed] of [
    [`an import map key`, (key: string) => `{\n"imports": {\n${key}: "./local.ts"\n}\n}\n`],
    [
      `an import map key with a comment after it`,
      (key: string) => `{\n"imports": {\n${key} /* local */ : "./local.ts"\n}\n}\n`,
    ],
  ] as const
) {
  Deno.test(`main's change of ${what} is not taken for a pin`, () =>
    diverged({
      base: { "deno.json": keyed(`"npm:lib@1.0.0"`) },
      pr: { "deno.json": keyed(`"npm:lib@1.1.0"`) },
      main: { "deno.json": keyed(`"npm:lib@1.2.0"`) },
    }, async (r, head) => {
      await stops(r, head, `these files conflict: "deno.json"`)
      expect(r.denos()).toEqual([])
    }))
}

Deno.test(`a listed path that is a symlink stops the merge`, () =>
  diverged({
    base: { [LIST]: listOf(`llms.txt`), "llms.txt": { link: `a.txt` } },
    pr: { "llms.txt": { link: `b.txt` } },
    main: { "llms.txt": { link: `deno.lock` } },
  }, async (r, head) => {
    await stops(r, head, `"llms.txt" is no regular file`)
    expect(r.denos()).toEqual([])
  }))

const bunLockConflict = {
  base: { "bun.lock": `bun lock 0\n`, "package.json": `{"name":"shop"}` },
  pr: { "bun.lock": `bun lock branch\n` },
  main: { "bun.lock": `bun lock main\n` },
}

Deno.test(`a conflict in bun.lock alone takes main's lock, settles it and pushes the merge`, () =>
  diverged(bunLockConflict, async (r, head) => {
    const bunCalls: string[][] = []
    r.state.bunInstall = (_dir, argv) => {
      bunCalls.push(argv)
      return Promise.resolve(ok())
    }
    expect(await r.merge(head)).toEqual({
      kind: MainMerged.Pushed,
      head: await r.remote(),
      lock: true,
      locks: [`bun.lock`],
    })
    expect(await r.file(`bun.lock`)).toBe(`bun lock main`)
    expect(bunCalls).toEqual([
      [`bun`, `install`, `--lockfile-only`, `--ignore-scripts`],
      [`bun`, `install`, `--lockfile-only`, `--ignore-scripts`, `--frozen-lockfile`],
    ])
    expect(r.denos()).toEqual([])
  }))

Deno.test(`conflicts in both deno.lock and bun.lock settle both and push`, () =>
  diverged({
    base: { "bun.lock": `bun 0\n`, "package.json": `{"name":"shop"}` },
    pr: { "deno.lock": `deno branch\n`, "bun.lock": `bun branch\n` },
    main: { "deno.lock": `deno main\n`, "bun.lock": `bun main\n` },
  }, async (r, head) => {
    expect(await r.merge(head)).toEqual({
      kind: MainMerged.Pushed,
      head: await r.remote(),
      lock: true,
      locks: [`deno.lock`, `bun.lock`],
    })
    expect(await r.file(`deno.lock`)).toBe(`deno main`)
    expect(await r.file(`bun.lock`)).toBe(`bun main`)
    expect(r.denos().length).toBe(2)
    expect(r.buns().length).toBe(2)
  }))

Deno.test(`a bun.lock that never settles stops after 6 runs and pushes nothing`, () =>
  diverged(bunLockConflict, async (r, head) => {
    let n = 0
    r.state.bunInstall = async (dir) => {
      await Deno.writeTextFile(join(dir, `bun.lock`), `round ${++n}\n`)
      return ok()
    }
    await stops(r, head, `the lock did not settle after 6 runs of bun install`)
    expect(n).toBe(6)
  }))

Deno.test(`a bun install that changes more than bun.lock pushes nothing and names the file`, () =>
  diverged(bunLockConflict, async (r, head) => {
    r.state.bunInstall = async (dir, argv) => {
      if (!argv.includes(`--frozen-lockfile`)) {
        await Deno.writeTextFile(join(dir, `extra.txt`), `surprise\n`)
      }
      return ok()
    }
    await stops(r, head, `bun install changed more than bun.lock: "extra.txt"`)
  }))

for (const name of [`bunfig.toml`, `.npmrc`, `apps/api/bunfig.toml`, `apps/api/.npmrc`]) {
  Deno.test(`a PR adding ${name} stops a settled merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      pr: { ...bunLockConflict.pr, [name]: `x\n` },
    }, async (r, head) => {
      await stops(r, head, `"${name}" may change how bun installs`)
      expect(r.buns()).toEqual([])
    }))

  Deno.test(`a PR modifying ${name} stops a settled merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      base: { ...bunLockConflict.base, [name]: `old\n` },
      pr: { ...bunLockConflict.pr, [name]: `new\n` },
    }, async (r, head) => {
      await stops(r, head, `"${name}" may change how bun installs`)
      expect(r.buns()).toEqual([])
    }))

  Deno.test(`a PR deleting ${name} stops a settled merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      base: { ...bunLockConflict.base, [name]: `old\n` },
      pr: { ...bunLockConflict.pr, [name]: null },
    }, async (r, head) => {
      await stops(r, head, `"${name}" may change how bun installs`)
      expect(r.buns()).toEqual([])
    }))
}

for (
  const [what, pkg, reason] of [
    [`a parent segment`, `{"workspaces":["../other"]}`, `has a workspace outside the repository`],
    [`an absolute path`, `{"workspaces":["/abs/pkg"]}`, `has a workspace outside the repository`],
    [`a home-relative path`, `{"workspaces":["~/pkg"]}`, `has a workspace outside the repository`],
    [
      `an object packages escape`,
      `{"workspaces":{"packages":["../other"]}}`,
      `has a workspace outside the repository`,
    ],
    [`invalid JSON`, `{not json`, `cannot be read safely`],
    [
      `duplicate workspaces keys`,
      `{"workspaces":["../outside"],"workspaces":["packages/*"]}`,
      `cannot be read safely`,
    ],
    [
      `duplicate workspaces.packages keys`,
      `{"workspaces":{"packages":["../outside"],"packages":["packages/*"]}}`,
      `cannot be read safely`,
    ],
    [
      `an escaped workspaces key`,
      `{"\\u0077orkspaces":["../outside"]}`,
      `cannot be read safely`,
    ],
  ] as const
) {
  Deno.test(`package.json with ${what} stops a settled bun merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      pr: { ...bunLockConflict.pr, "package.json": pkg },
    }, async (r, head) => {
      await stops(r, head, `"package.json" ${reason}`)
      expect(r.buns()).toEqual([])
    }))
}

Deno.test(`a symlink at bun.lock stops a settled merge before bun runs`, () =>
  diverged({
    base: { "package.json": `{"name":"shop"}`, "bun.lock": { link: `a.txt` } },
    pr: { "bun.lock": { link: `b.txt` } },
    main: { "bun.lock": { link: `deno.lock` } },
  }, async (r, head) => {
    await stops(r, head, `"bun.lock" is no regular file`)
    expect(r.buns()).toEqual([])
  }))

Deno.test(`a generated conflict with a bun run command installs frozen packages first and pushes`, () =>
  diverged({
    base: {
      [LIST]: JSON.stringify({ files: [`llms.txt`], run: [[`bun`, `run`, `llms`]] }),
      "llms.txt": `base\n`,
      "package.json": `{"name":"shop"}`,
      "bun.lock": `{}\n`,
    },
    pr: { "llms.txt": `pr\n` },
    main: { "llms.txt": `main\n` },
  }, async (r, head) => {
    r.state.generate = writes({ "llms.txt": `regenerated\n` })
    await pushed(r, head, [`llms.txt`])
    expect(await r.file(`llms.txt`)).toBe(`regenerated`)
    expect(r.buns().map((argv) => argv.slice(3))).toEqual([
      [`bun`, `install`, `--ignore-scripts`, `--frozen-lockfile`],
      [`bun`, `run`, `llms`],
    ])
  }))

Deno.test(`an unchanged base-branch symlink at a workspace node_modules stops a bun run merge`, () =>
  diverged({
    base: {
      [LIST]: JSON.stringify({ files: [`llms.txt`], run: [[`bun`, `run`, `llms`]] }),
      "llms.txt": `base\n`,
      "package.json": `{"name":"shop","workspaces":["packages/*"]}`,
      "bun.lock": `{}\n`,
      "packages/a/node_modules": { link: `../../outside` },
    },
    pr: { "llms.txt": `pr\n` },
    main: { "llms.txt": `main\n` },
  }, async (r, head) => {
    await stops(r, head, `"packages/a/node_modules" is no regular file`)
    expect(r.buns()).toEqual([])
  }))

for (
  const [what, workspaces, linkPath, linkTarget] of [
    [`explicit workspace`, [`docs/link`], `docs/link`, `../outside`],
    [`glob workspace`, [`packages/*`], `packages/a`, `../outside`],
    [`workspace ancestor`, [`packages/*`], `packages`, `../outside`],
  ] as const
) {
  Deno.test(`a base-branch symlink at ${what} stops a settled bun merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      base: {
        ...bunLockConflict.base,
        "package.json": JSON.stringify({ name: `shop`, workspaces }),
        [linkPath]: { link: linkTarget },
      },
    }, async (r, head) => {
      await stops(r, head, `"${linkPath}" is no regular file`)
      expect(r.buns()).toEqual([])
    }))
}

Deno.test(`an unrelated base-branch symlink does not stop a settled bun merge with workspaces`, () =>
  diverged({
    ...bunLockConflict,
    base: {
      ...bunLockConflict.base,
      "package.json": JSON.stringify({ name: `shop`, workspaces: [`packages/*`] }),
      "unrelated/link": { link: `../outside` },
    },
  }, async (r, head) => {
    expect(await r.merge(head)).toMatchObject({
      kind: MainMerged.Pushed,
      lock: true,
      locks: [`bun.lock`],
    })
  }))

for (
  const [what, pkg, reason] of [
    [
      `dependencies file:../outside`,
      JSON.stringify({ name: `shop`, dependencies: { ext: `file:../outside` } }),
      `"package.json" has a local dependency outside the repository`,
    ],
    [
      `dependencies link:../outside`,
      JSON.stringify({ name: `shop`, dependencies: { ext: `link:../outside` } }),
      `"package.json" has a local dependency outside the repository`,
    ],
    [
      `overrides file:///abs`,
      JSON.stringify({ name: `shop`, overrides: { ext: `file:///abs` } }),
      `"package.json" has a local dependency outside the repository`,
    ],
    [
      `dependencies file:./docs/link crossing a symlink`,
      JSON.stringify({ name: `shop`, dependencies: { ext: `file:./docs/link` } }),
      `"docs/link" is no regular file`,
    ],
  ] as const
) {
  Deno.test(`root package.json with ${what} stops a settled bun merge before bun runs`, () =>
    diverged({
      ...bunLockConflict,
      base: { ...bunLockConflict.base, "docs/link": { link: `../outside` } },
      pr: { ...bunLockConflict.pr, "package.json": pkg },
    }, async (r, head) => {
      await stops(r, head, reason)
      expect(r.buns()).toEqual([])
    }))
}

Deno.test(`workspace package.json with file:../../../outside stops a settled bun merge before bun runs`, () =>
  diverged({
    ...bunLockConflict,
    base: {
      ...bunLockConflict.base,
      "package.json": JSON.stringify({ name: `shop`, workspaces: [`packages/*`] }),
      "packages/a/package.json": JSON.stringify({ name: `a` }),
    },
    pr: {
      ...bunLockConflict.pr,
      "packages/a/package.json": JSON.stringify({
        name: `a`,
        dependencies: { ext: `file:../../../outside` },
      }),
    },
  }, async (r, head) => {
    await stops(r, head, `"packages/a/package.json" has a local dependency outside the repository`)
    expect(r.buns()).toEqual([])
  }))

Deno.test(`workspace package.json with safe in-repo file:../b settles bun.lock`, () =>
  diverged({
    ...bunLockConflict,
    base: {
      ...bunLockConflict.base,
      "package.json": JSON.stringify({ name: `shop`, workspaces: [`packages/*`] }),
      "packages/a/package.json": JSON.stringify({
        name: `a`,
        dependencies: { b: `file:../b` },
      }),
      "packages/b/package.json": JSON.stringify({ name: `b` }),
    },
  }, async (r, head) => {
    expect(await r.merge(head)).toMatchObject({
      kind: MainMerged.Pushed,
      lock: true,
      locks: [`bun.lock`],
    })
  }))

Deno.test(`both deno.lock and bun.lock conflicting with an extra changed file names both installs`, () =>
  diverged({
    base: { "bun.lock": `bun 0\n`, "package.json": `{"name":"shop"}` },
    pr: { "deno.lock": `deno branch\n`, "bun.lock": `bun branch\n` },
    main: { "deno.lock": `deno main\n`, "bun.lock": `bun main\n` },
  }, async (r, head) => {
    r.state.bunInstall = async (dir, argv) => {
      if (!argv.includes(`--frozen-lockfile`)) {
        await Deno.writeTextFile(join(dir, `extra.txt`), `surprise\n`)
      }
      return ok()
    }
    await stops(
      r,
      head,
      `deno install and bun install changed more than deno.lock and bun.lock: "extra.txt"`,
    )
  }))
