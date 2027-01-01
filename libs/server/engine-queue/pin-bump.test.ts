import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  compareVersions,
  LOCK_ROUNDS,
  pinBumper,
  type PinRun,
  resolvePinConflict,
  runtimePinFiles,
  safeBranch,
} from "./pin-bump.ts"
import type { PrPushPorts } from "./scratch-tree.ts"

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
  baseRefName: `main`,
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
async function rig(
  pushMs?: number,
  withoutCi: PrPushPorts[`withoutCi`] = () => Promise.resolve(false),
) {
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
    // An install comes behind `timeout`, as a push does.
    const inner = argv[0] === `timeout` ? argv.slice(3) : argv
    if (inner[0] === `deno`) return state.install(options.cwd!, inner.includes(`--frozen`))
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const bump = pinBumper({
    run,
    files: runtimePinFiles,
    home,
    withoutCi,
    ...(pushMs ? { pushMs } : {}),
  })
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
      const pins = join(home, `.local`, `state`, `issuemill`, `pins`)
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
    // The bump's push skips the hook, so 5 minutes are enough.
    const push = r.state.calls.find((argv) => argv.includes(`push`))!
    expect(push.slice(0, 3)).toEqual([`timeout`, `--kill-after=5s`, `300s`])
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

Deno.test(`a deno install ended by its deadline commits nothing and names its step`, async () => {
  for (const [late, step] of [[false, `refreshing the lock`], [true, `checking the lock`]]) {
    const r = await rig()
    r.state.install = (_dir, frozen) =>
      Promise.resolve(frozen === late ? { ...ok(), success: false, code: 124 } : ok())
    try {
      const reason = await r.bump(ISSUE, [X])
      expect(reason).toContain(`stopped: ${step} did not finish by its deadline.`)
      expect(await r.commits()).toBe(1)
    } finally {
      await r.cleanup()
    }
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
    expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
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
    expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
    expect(await r.commits()).toBe(2)
  } finally {
    await r.cleanup()
  }
})

type Rig = Awaited<ReturnType<typeof rig>>

/** Commits what `change` stages on `branch` of the main checkout, and pushes it. */
async function commitOn(r: Rig, branch: string, change: () => Promise<unknown>) {
  await git(r.main, `checkout`, `-q`, branch)
  await change()
  await git(r.main, `commit`, `-q`, `-m`, `change`)
  await git(r.main, `push`, `-q`, `origin`, branch)
  await git(r.main, `checkout`, `-q`, `main`)
}

/** Commits one symlink at `path` on each of `branches`; on the base too, the base holds it. */
async function link(r: Rig, path: string, ...branches: string[]) {
  // `git` writes the link: `Deno.symlink` needs a grant the group does not have.
  const blob = join(r.home, `link`)
  await Deno.writeTextFile(blob, join(r.home, `elsewhere`))
  for (const branch of branches) {
    await commitOn(r, branch, async () => {
      const id = await git(r.main, `hash-object`, `-w`, blob)
      await git(r.main, `update-index`, `--add`, `--cacheinfo`, `120000,${id},${path}`)
      await git(r.main, `checkout`, `--`, path)
    })
  }
}

/** Sets the `lock` setting of the branch's root manifest. */
const setLock = (r: Rig, lock: unknown) =>
  commitOn(r, BRANCH, async () => {
    const text = JSON.stringify({ ...JSON.parse(ROOT), lock }, null, 2)
    await Deno.writeTextFile(join(r.main, `deno.jsonc`), text)
    await git(r.main, `add`, `deno.jsonc`)
  })

/** Bumps after `arrange`; expects the stop `why`, no `deno` command and nothing left behind. */
function stopsBump(what: string, arrange: (r: Rig) => Promise<unknown>, why: string) {
  Deno.test(`${what} stops the bump before any deno command`, async () => {
    const r = await rig()
    try {
      await arrange(r)
      const before = await r.commits()
      expect(await r.bump(ISSUE, [X])).toBe(
        `The pin bump to ${X} stopped: ${why}. The lead must bump them itself.`,
      )
      expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
      expect(await r.commits()).toBe(before)
      expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
    } finally {
      await r.cleanup()
    }
  })
}

for (const path of [`node_modules`, `vendor`, `libs/b`]) {
  stopsBump(
    `a symlink the branch adds at ${path}`,
    (r) => link(r, path, BRANCH),
    `"${path}" is no regular file`,
  )
}

for (const path of [`node_modules`, `vendor`, `libs/a/node_modules`]) {
  stopsBump(
    `main's own symlink at ${path}`,
    (r) => link(r, path, `main`, BRANCH),
    `"${path}" is no regular file`,
  )
}

for (const lock of [`../elsewhere.lock`, { path: `../elsewhere.lock` }]) {
  stopsBump(
    `a root manifest whose lock is ${JSON.stringify(lock)}`,
    (r) => setLock(r, lock),
    `"deno.jsonc" may keep its lock outside deno.lock`,
  )
}

for (
  const [what, arrange] of [
    [`main's own symlink elsewhere`, (r: Rig) => link(r, `fixtures/link`, `main`, BRANCH)],
    [`a root manifest whose lock is true`, (r: Rig) => setLock(r, true)],
    [`a root manifest whose lock names no path`, (r: Rig) => setLock(r, { frozen: false })],
    [`a symlink that another base branch holds`, async (r: Rig) => {
      await git(r.main, `branch`, `next`, `main`)
      await link(r, `fixtures/link`, `next`, BRANCH)
      r.state.pulls = [{ ...pull(), baseRefName: `next` }]
    }],
  ] as const
) {
  Deno.test(`${what} lets the bump push`, async () => {
    const r = await rig()
    try {
      await arrange(r)
      expect(await r.bump(ISSUE, [X])).toMatch(/^The tick bumped @spy4x\/x@1\.2\.3 /)
      expect(await r.remote(`deno.jsonc`)).toContain(`jsr:@spy4x/x@1.2.3`)
      expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
    } finally {
      await r.cleanup()
    }
  })
}

Deno.test(`a branch with nothing to move says so, whatever links it holds`, async () => {
  const r = await rig()
  try {
    await link(r, `node_modules`, BRANCH)
    expect(await r.bump(ISSUE, [`jsr:@spy4x/y@2.0.0`])).toBe(`No pin to move on the branch of #12.`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`an unsafe base branch name, or the head's own, stops the bump before any git command`, async () => {
  for (const base of [`--upload-pack=touch /tmp/x`, BRANCH]) {
    const r = await rig()
    r.state.pulls = [{ ...pull(), baseRefName: base }]
    try {
      expect(await r.bump(ISSUE, [X])).toBe(
        `The pin bump to ${X} stopped: pull request #12 has a base branch the tick does not ` +
          `compare with. The lead must bump them itself.`,
      )
      expect(r.state.calls.map((argv) => argv[0])).toEqual([`gh`])
    } finally {
      await r.cleanup()
    }
  }
})

for (
  const [what, baseRefName, why] of [
    [`no base branch`, undefined, `gh pr list answered an unexpected shape:`],
    [`a base branch the remote lacks`, `${BRANCH}-gone`, `fetching the branch failed:`],
  ] as const
) {
  Deno.test(`a pull request with ${what} stops the bump`, async () => {
    const r = await rig()
    r.state.pulls = [{ ...pull(), baseRefName }]
    try {
      const reason = await r.bump(ISSUE, [X])
      expect(reason).toContain(`stopped: ${why}`)
      // The head's name is a prefix of the base's: neither may leave a rest behind.
      expect(reason).not.toContain(`gone`)
      expect(r.state.calls.some((argv) => argv.includes(`deno`))).toBe(false)
      expect(await r.commits()).toBe(1)
      expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
    } finally {
      await r.cleanup()
    }
  })
}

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

Deno.test(`a failing pre-push hook does not stop the bump's push`, async () => {
  const r = await rig()
  try {
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    expect(await r.bump(ISSUE, [X])).toContain(`pushed commit`)
    expect(await r.commits()).toBe(2)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failing pre-push hook stops the bump's push without CI`, async () => {
  const asked: string[] = []
  const r = await rig(undefined, (project) => {
    asked.push(project)
    return Promise.resolve(true)
  })
  try {
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    expect(await r.bump(ISSUE, [X])).toContain(`stopped: pushing the bump failed:`)
    expect(await r.commits()).toBe(1)
    expect(await r.leftovers()).toEqual({ trees: 1, kept: 0, refs: `` })
    expect(asked).toEqual([`shop`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a remote hook that outlives the push's deadline is killed, and the bump answers on time`, async () => {
  // Long enough for a busy machine to start the hook before the deadline.
  const r = await rig(10_000)
  const pidFile = join(r.home, `hook.pid`)
  const hook = join(r.bare, `hooks`, `pre-receive`)
  // The sleep outlasts the deadline and the wait for it to be gone below.
  await Deno.writeTextFile(hook, `#!/bin/sh\nsleep 120 &\necho $! > "${pidFile}"\nwait\n`)
  await Deno.chmod(hook, 0o755)
  try {
    const reason = await r.bump(ISSUE, [X])
    expect(reason).toContain(`stopped: pushing the bump did not finish by its deadline.`)
    expect(await r.commits()).toBe(1)
    const pid = (await Deno.readTextFile(pidFile)).trim()
    let alive = true
    for (const end = Date.now() + 30_000; alive && Date.now() < end;) {
      // Deno refuses to read /proc without `--allow-all`, so `timeout`, which may run, reads it.
      const stat = await runCommand([`timeout`, `30`, `cat`, `/proc/${pid}/stat`])
      // `cat` exits 1 once the process is gone; a killed one nobody has reaped is in state Z.
      alive = stat.success ? !/\) [ZX] /.test(stat.stdout) : stat.code !== 1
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
  expect(compareVersions(`1.0.0-9007199254740993`, `1.0.0-9007199254740992`)).toBeGreaterThan(0)
})

/** A `diff3` conflict block of the manifest lines `ours`, `base` and `theirs`. */
const block = (ours: string, base: string, theirs: string) =>
  `<<<<<<< ours\n${ours}\n||||||| base\n${base}\n=======\n${theirs}\n>>>>>>> theirs\n`
const pin = (version: string, name = `@a/b`) => `    "${name}": "jsr:${name}@${version}",`
/** `body` as the entries of a manifest's import map. */
const imports = (body: string) => `{\n  "imports": {\n${body}  }\n}\n`

Deno.test(`each pin of a conflict block takes the higher version, in every block`, () => {
  const text = imports(
    block(pin(`1.3.0`), pin(`1.2.0`), pin(`1.2.1`)) + `  "x": "./x.ts",\n` +
      block(
        `${pin(`2.0.0`, `@a/c`)}\n    "d": "npm:d@=1.0.1/sub",`,
        `${pin(`2.0.0`, `@a/c`)}\n    "d": "npm:d@=1.0.0/sub",`,
        `${pin(`2.1.0`, `@a/c`)}\n    "d": "npm:d@=1.0.0/sub",`,
      ),
  )
  expect(resolvePinConflict(text)).toBe(imports(
    `${pin(`1.3.0`)}\n  "x": "./x.ts",\n${pin(`2.1.0`, `@a/c`)}\n    "d": "npm:d@=1.0.1/sub",\n`,
  ))
})

Deno.test(`a pre-release pin is below its release`, () => {
  const text = imports(block(pin(`1.0.0-rc.2`), pin(`1.0.0-rc.1`), pin(`1.0.0`)))
  expect(resolvePinConflict(text)).toBe(imports(`${pin(`1.0.0`)}\n`))
})

Deno.test(`a pin in a scope's value is resolved`, () => {
  const scoped = (body: string) => `{\n  "scopes": {\n    "./a/": {\n${body}    }\n  }\n}\n`
  const text = scoped(block(pin(`1.1.0`), pin(`1.0.0`), pin(`1.2.0`)))
  expect(resolvePinConflict(text)).toBe(scoped(`${pin(`1.2.0`)}\n`))
})

Deno.test(`a pin next to an unchanged key that holds a version is resolved`, () => {
  const keyed = (version: string) => `    "npm:lib@1.0.0" /* ours */: "npm:lib@${version}",`
  const text = imports(block(keyed(`1.1.0`), keyed(`1.0.0`), keyed(`1.2.0`)))
  expect(resolvePinConflict(text)).toBe(imports(`${keyed(`1.2.0`)}\n`))
})

/** One conflict block of a line made from a version, in ours, base and theirs order. */
const bumps = (line: (version: string) => string) =>
  block(line(`1.1.0`), line(`1.0.0`), line(`1.2.0`))

for (
  const [what, text] of [
    [`an import map key changed`, imports(bumps((v) => `    "npm:lib@${v}": "./local.ts"`))],
    [
      `an import map key with a comment before its colon changed`,
      imports(bumps((v) => `    "npm:lib@${v}" /* local */ : "./local.ts"`)),
    ],
    [
      `an import map key with its colon on the next line changed`,
      imports(bumps((v) => `    "npm:lib@${v}" // local\n      : "./local.ts"`)),
    ],
    [
      `a scope key with a comment before its colon changed`,
      `{\n  "scopes": {\n${bumps((v) => `    "npm:lib@${v}/" /* s */: {}`)}  }\n}\n`,
    ],
    [
      `a pin in a comment changed`,
      imports(bumps((v) => `${pin(v)} // was "npm:lib@${v}"`)),
    ],
    [
      `a pin under a repeated key changed`,
      imports(bumps(pin) + `${pin(`1.0.0`)}\n`),
    ],
    [
      `a pin in a repeated imports object changed`,
      `{\n  "imports": {\n${bumps(pin)}  },\n  "imports": {}\n}\n`,
    ],
    [
      `an escaped pin stands in for one changed in a comment`,
      imports(`    "a": "npm:lib\\u00401.0.0",\n` + bumps((v) => `    // "npm:lib@${v}"`)),
    ],
    [
      `an escaped pin stands in for an unchanged one in a comment`,
      imports(`    // "npm:lib@1.0.0"\n    "a": "npm:lib\\u00401.0.0",\n` + bumps(pin)),
    ],
    [
      `a key repeats without a pin`,
      imports(`    "x": "./local.ts",\n${bumps(pin)}    "x": "./other.ts",\n`),
    ],
    [
      `a pin's subpath holds an escape`,
      imports(bumps((v) => `    "a": "npm:lib@${v}/\\u0061",`)),
    ],
    [
      `a lone carriage return ends a comment for one parser only`,
      `{\n  "tasks": { //\r }, "imports": {\n${bumps(pin)}  }\n}\n`,
    ],
    [
      `a pin inside a longer value changed`,
      imports(bumps((v) => `    "a": "data:,\\"npm:lib@${v}/x\\"",`)),
    ],
    [
      `a scope key changed`,
      `{\n  "scopes": {\n${bumps((v) => `    "npm:lib@${v}/": { "a": "./a.ts" }`)}  }\n}\n`,
    ],
    [
      `a pin-like string outside imports and scopes changed`,
      `{\n${bumps((v) => `  "description": "npm:lib@${v}"`)}}\n`,
    ],
    [`the manifest does not parse`, `{\n${bumps((v) => pin(v))}\n`],
  ]
) {
  Deno.test(`a manifest conflict where ${what} is not resolved`, () => {
    expect(resolvePinConflict(text)).toBeNull()
  })
}

Deno.test(`a comment without a pin, quotes in it included, does not stop a pin`, () => {
  const text = (body: string) => imports(`    // it's "x", see https://a.b\n    /* " */\n${body}`)
  expect(resolvePinConflict(text(block(pin(`1.1.0`), pin(`1.0.0`), pin(`1.2.0`)))))
    .toBe(text(`${pin(`1.2.0`)}\n`))
})

for (
  const [what, text] of [
    [`ours lowers a pin`, block(pin(`1.0.0`), pin(`1.2.0`), pin(`1.3.0`))],
    [`theirs lowers a pin`, block(pin(`1.3.0`), pin(`1.2.0`), pin(`1.0.0`))],
    [`a side changes a range`, block(pin(`^2.0.0`), pin(`^1.0.0`), pin(`^1.0.0`))],
    [`a side edits something else`, block(pin(`1.3.0`) + `\n"a": 1,`, pin(`1.2.0`), pin(`1.2.1`))],
    [`the package differs`, block(pin(`1.3.0`, `@a/c`), pin(`1.2.0`), pin(`1.2.1`))],
    [`no line holds a pin`, block(`"a": 2,`, `"a": 1,`, `"a": 3,`)],
    [`a version is no specifier's`, block(`"v": "1.3.0",`, `"v": "1.2.0",`, `"v": "1.2.1",`)],
    [`there is no block`, `{}\n`],
    [`a block has no base`, `<<<<<<< ours\n${pin(`1.0.0`)}\n=======\nx\n>>>>>>> theirs\n`],
    [`a block never ends`, `<<<<<<< ours\n${pin(`1.0.0`)}\n||||||| base\n`],
    [`a marker stands alone`, block(pin(`1.3.0`), pin(`1.2.0`), pin(`1.2.1`)) + `>>>>>>> x\n`],
  ]
) {
  Deno.test(`a manifest conflict where ${what} is not resolved`, () => {
    expect(resolvePinConflict(text)).toBeNull()
  })
}
