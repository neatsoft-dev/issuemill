/// <reference lib="deno.ns" />
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  compareVersions,
  LOCK_ROUNDS,
  pinBumper,
  type PinRun,
  runtimePinFiles,
  safeBranch,
} from "./pin-bump.ts"

/**
 * The pin bump before a release wake (`pin-bump.ts`), on real git in a temporary home with a bare
 * `origin`. `gh` and `deno` are faked. Needs `--allow-read --allow-write --allow-run=git`
 * (`infra/scripts/test.ts`).
 */

const ISSUE = `acme/shop#7`
const BRANCH = `feat/use-x`
const X = `jsr:@spy4x/x@1.2.3`
const Y = `jsr:@spy4x/y@1.2.3`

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

/** The root manifest of the branch: every form of pin, a range and a longer name. */
const ROOT = JSON.stringify(
  {
    imports: {
      "@spy4x/x": `jsr:@spy4x/x@1.2.0`,
      "@spy4x/x/sub": `jsr:@spy4x/x@1.2.0/sub`,
      "@jsr/spy4x__x": `npm:@jsr/spy4x__x@1.1.0`,
      "@spy4x/x-range": `jsr:@spy4x/x@^1.0.0`,
      "@spy4x/xy": `jsr:@spy4x/xy@1.0.0`,
      "@spy4x/y": `jsr:@spy4x/y@2.0.0`,
    },
  },
  null,
  2,
)
/** A workspace member's manifest with an older pin of its own. */
const MEMBER = JSON.stringify({ imports: { "@spy4x/x": `jsr:@spy4x/x@1.0.0` } }, null, 2)

/** An open pull request of the owner that closes {@link ISSUE} from `branch`. */
const pull = (branch = BRANCH, login = `acme`) => ({
  number: 12,
  headRefName: branch,
  author: { login },
  isCrossRepository: false,
  closingIssuesReferences: [{
    number: 7,
    repository: { name: `shop`, owner: { login: `acme` } },
  }],
})

/**
 * A main checkout of `shop` under a temporary home with a bare `origin`, whose branch
 * {@link BRANCH} holds {@link ROOT}, {@link MEMBER} and a lock. Git is real, with a test identity;
 * `gh pr list` answers `pulls`, and `deno install` runs `install`, by default a lock that settles
 * at once. Every command is recorded; `pushMs` shortens the push's deadline.
 */
async function rig(pushMs?: number) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(join(main, `libs`, `a`), { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `first`)
  await git(main, `remote`, `add`, `origin`, bare)
  await git(main, `push`, `-q`, `origin`, `main`)
  await git(main, `checkout`, `-q`, `-b`, BRANCH)
  await Deno.writeTextFile(join(main, `deno.jsonc`), ROOT)
  await Deno.writeTextFile(join(main, `libs`, `a`, `deno.json`), MEMBER)
  await Deno.writeTextFile(join(main, `deno.lock`), `lock 0`)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, `use x`)
  await git(main, `push`, `-q`, `origin`, BRANCH)
  await git(main, `checkout`, `-q`, `main`)
  const state = {
    calls: [] as string[][],
    pulls: [pull()] as unknown[],
    install: (_dir: string, _frozen: boolean): Promise<RunCommandResult> => Promise.resolve(ok()),
  }
  const run: PinRun = (argv, options) => {
    state.calls.push(argv)
    if (argv[0] === `gh`) return Promise.resolve(ok(JSON.stringify(state.pulls)))
    if (argv[0] === `deno`) return state.install(options.cwd!, argv.includes(`--frozen`))
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const bump = pinBumper({ run, files: runtimePinFiles, home, ...(pushMs ? { pushMs } : {}) })
  return {
    home,
    main,
    bare,
    state,
    bump,
    /** The file `path` on the remote branch. */
    remote: (path: string) => git(bare, `show`, `refs/heads/${BRANCH}:${path}`),
    /** How many commits the remote branch has past `main`. */
    commits: async () => Number(await git(bare, `rev-list`, `--count`, `main..${BRANCH}`)),
    /** The worktrees of the main checkout and what the pins folder still holds. */
    async leftovers() {
      const trees = (await git(main, `worktree`, `list`, `--porcelain`)).split(`\n`)
        .filter((line) => line.startsWith(`worktree `))
      const pins = join(home, `.local`, `state`, `ringmaster-next`, `pins`)
      const kept = await Array.fromAsync(Deno.readDir(pins)).catch(() => [])
      const refs = await git(main, `for-each-ref`, `refs/ringmaster-next`)
      return { trees: trees.length, kept: kept.length, refs }
    },
    cleanup: () => Deno.remove(home, { recursive: true }),
  }
}

Deno.test(`a wake on a published version moves every older exact pin and pushes one commit`, async () => {
  const r = await rig()
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toMatch(/^The tick bumped @spy4x\/x@1\.2\.3 on the branch of #12 and pushed/)
    expect(await r.commits()).toBe(2)
    const root = JSON.parse(await r.remote(`deno.jsonc`)).imports
    expect(root).toEqual({
      "@spy4x/x": `jsr:@spy4x/x@1.2.3`,
      "@spy4x/x/sub": `jsr:@spy4x/x@1.2.3/sub`,
      "@jsr/spy4x__x": `npm:@jsr/spy4x__x@1.2.3`,
      "@spy4x/x-range": `jsr:@spy4x/x@^1.0.0`,
      "@spy4x/xy": `jsr:@spy4x/xy@1.0.0`,
      "@spy4x/y": `jsr:@spy4x/y@2.0.0`,
    })
    expect(JSON.parse(await r.remote(`libs/a/deno.json`)).imports[`@spy4x/x`]).toBe(
      `jsr:@spy4x/x@1.2.3`,
    )
    expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a package the branch pins above the awaited version stays and is named`, async () => {
  const r = await rig()
  try {
    const reason = await r.bump(ISSUE, [X, Y])
    expect(reason).toContain(`bumped @spy4x/x@1.2.3 on`)
    expect(reason).toContain(`The branch pins @spy4x/y@1.2.3 above that version, so they stay.`)
    expect(JSON.parse(await r.remote(`deno.jsonc`)).imports[`@spy4x/y`]).toBe(`jsr:@spy4x/y@2.0.0`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a lock that never settles commits nothing and the reason names it`, async () => {
  const r = await rig()
  let round = 0
  r.state.install = async (dir, frozen) => {
    if (!frozen) await Deno.writeTextFile(join(dir, `deno.lock`), `lock ${++round}`)
    return ok()
  }
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toBe(
      `The pin bump to ${X} stopped: the lock did not settle after ${LOCK_ROUNDS} runs of ` +
        `deno install. The lead must bump them itself.`,
    )
    expect(round).toBe(LOCK_ROUNDS)
    expect(await r.commits()).toBe(1)
    expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a lock the frozen install refuses commits nothing`, async () => {
  const r = await rig()
  r.state.install = (_dir, frozen) =>
    Promise.resolve(
      frozen ? { ...ok(), success: false, code: 1, stderr: `lock out of date` } : ok(),
    )
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(`stopped: checking the lock failed: lock out of date.`)
    expect(await r.commits()).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`an older pin that survives the bump refuses the commit and names the version left`, async () => {
  const r = await rig()
  r.state.install = async (dir) => {
    await Deno.writeTextFile(join(dir, `libs`, `a`, `deno.json`), MEMBER)
    return ok()
  }
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(
      `older pins remain, so nothing was committed: @spy4x/x@1.0.0 in libs/a/deno.json`,
    )
    expect(await r.commits()).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a branch already at the awaited version is left alone`, async () => {
  const r = await rig()
  try {
    expect(await r.bump(ISSUE, [`jsr:@spy4x/y@2.0.0`])).toBe(`No pin to move on the branch of #12.`)
    expect(r.state.calls.some((argv) => argv[0] === `deno`)).toBe(false)
    expect(await r.commits()).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`an unsafe head branch name stops the bump before any git command`, async () => {
  const r = await rig()
  r.state.pulls = [pull(`--upload-pack=touch /tmp/x`)]
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(`pull request #12 has a head branch the tick does not push to`)
    expect(reason).not.toContain(`upload-pack`)
    expect(r.state.calls.map((argv) => argv[0])).toEqual([`gh`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`no open pull request of the owner that closes the issue moves nothing`, async () => {
  const r = await rig()
  r.state.pulls = [pull(BRANCH, `someone-else`)]
  try {
    expect(await r.bump(ISSUE, [X])).toBe(
      `No open pull request of acme closes it, so no pin moved.`,
    )
    expect(r.state.calls.map((argv) => argv[0])).toEqual([`gh`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pull request from a fork moves nothing, even one the owner opened`, async () => {
  const r = await rig()
  r.state.pulls = [{ ...pull(), isCrossRepository: true }]
  try {
    expect(await r.bump(ISSUE, [X])).toBe(
      `No open pull request of acme closes it, so no pin moved.`,
    )
    expect(r.state.calls.map((argv) => argv[0])).toEqual([`gh`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pull request whose head is main or master stops the bump before any git command`, async () => {
  for (const branch of [`main`, `master`]) {
    const r = await rig()
    r.state.pulls = [pull(branch)]
    try {
      expect(await r.bump(ISSUE, [X])).toContain(
        `pull request #12 has a head branch the tick does not push to`,
      )
      expect(r.state.calls.map((argv) => argv[0])).toEqual([`gh`])
    } finally {
      await r.cleanup()
    }
  }
})

Deno.test(`a manifest tracked as a symlink stops the bump before any pin moves`, async () => {
  const r = await rig()
  await git(r.main, `checkout`, `-q`, BRANCH)
  await Deno.remove(join(r.main, `libs`, `a`, `deno.json`))
  await Deno.symlink(`../../deno.jsonc`, join(r.main, `libs`, `a`, `deno.json`))
  await git(r.main, `commit`, `-q`, `-am`, `link the member manifest`)
  await git(r.main, `push`, `-q`, `origin`, BRANCH)
  await git(r.main, `checkout`, `-q`, `main`)
  try {
    expect(await r.bump(ISSUE, [X])).toContain(
      `stopped: a tracked manifest or lock is no regular file (mode 120000)`,
    )
    expect(r.state.calls.some((argv) => argv[0] === `deno`)).toBe(false)
    expect(await r.commits()).toBe(2)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a branch that moved on the remote during the bump is never overwritten`, async () => {
  const r = await rig()
  let moved = false
  r.state.install = async () => {
    if (!moved) {
      moved = true
      await git(r.main, `checkout`, `-q`, BRANCH)
      await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `meanwhile`)
      await git(r.main, `push`, `-q`, `origin`, BRANCH)
      await git(r.main, `checkout`, `-q`, `main`)
    }
    return ok()
  }
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(`stopped: pushing the bump failed:`)
    expect(reason).not.toContain(BRANCH)
    expect(await git(r.bare, `log`, `-1`, `--format=%s`, BRANCH)).toBe(`meanwhile`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failed fetch keeps the head branch's name out of the reason`, async () => {
  const r = await rig()
  r.state.pulls = [pull(`feat/gone`)]
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(`stopped: fetching the branch failed:`)
    expect(reason).toContain(`<branch>`)
    expect(reason).not.toContain(`feat/gone`)
    expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pre-push hook that outlives the push's deadline is killed, and the bump answers on time`, async () => {
  const r = await rig(1_000)
  const pidFile = join(r.home, `hook.pid`)
  const hook = join(r.main, `.git`, `hooks`, `pre-push`)
  await Deno.writeTextFile(hook, `#!/bin/sh\nsleep 30 &\necho $! > "${pidFile}"\nwait\n`)
  await Deno.chmod(hook, 0o755)
  try {
    const started = Date.now()
    const reason = await r.bump(ISSUE, [X])
    expect(Date.now() - started).toBeLessThan(8_000)
    expect(reason).toContain(`stopped: pushing the bump did not finish by its deadline.`)
    expect(await r.commits()).toBe(1)
    const pid = (await Deno.readTextFile(pidFile)).trim()
    let alive = true
    for (let i = 0; i < 20 && alive; i++) {
      alive = await Deno.stat(`/proc/${pid}`).then(() => true, () => false)
      if (alive) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    expect(alive).toBe(false)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a branch name git would read as an option, a range or a lock is unsafe`, () => {
  for (const name of [`feat/a`, `fix/b-c_1.2`, `release/v1+build`]) {
    expect(safeBranch(name)).toBe(true)
  }
  for (const name of [`-x`, `a..b`, `a//b`, `a/.b`, `a.lock`, `a/`, `a@{1}`, `a b`, `a\nb`, ``]) {
    expect(safeBranch(name)).toBe(false)
  }
})

Deno.test(`versions compare by semver precedence, a pre-release below its release`, () => {
  const order = [
    `1.0.0-alpha`,
    `1.0.0-alpha.1`,
    `1.0.0-alpha.beta`,
    `1.0.0-beta.2`,
    `1.0.0-beta.11`,
  ]
  const sorted = [...order, `1.0.0`, `1.2.0`, `1.10.0`, `2.0.0`]
  expect([...sorted].reverse().sort(compareVersions)).toEqual(sorted)
  expect(compareVersions(`1.2.3`, `1.2.3`)).toBe(0)
})
