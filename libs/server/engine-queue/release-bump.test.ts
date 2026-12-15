import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import {
  type BumpPorts,
  jsrLatest,
  type Level,
  nextVersion,
  openBump,
  type QueuedRelease,
} from "./release-bump.ts"
import { MAX_ATTEMPTS, PENDING_MS } from "./release-stop.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"
import { fakeGh } from "./testing/fake-gh.ts"

/**
 * The bump of a recorded release (`release-bump.ts`), on real git in a temporary home with a bare
 * `origin`. JSR, `gh`, the recipe's bump and the saves are faked. Needs `--allow-read
 * --allow-write --allow-run=git,timeout` (`infra/scripts/test.ts`).
 */

const REPO = `acme/preact-components`
const ISSUE = `acme/ringmaster-next#9`
const SHA = `a`.repeat(40)
/** The merged pull request that asked for the release. */
const SOURCE = `${REPO}#5`
/** The merge commit of {@link SOURCE}: the fix the release ships. */
const FIX = `f`.repeat(40)
/** The compare of the tag of JSR's default latest, `1.4.2`, with {@link FIX}. */
const COMPARE = `${REPO}:v1.4.2...${FIX}`

/** {@link SOURCE} as `gh pr view` answers it, merged at {@link FIX}. */
const SOURCE_VIEW = {
  state: `MERGED`,
  headRefOid: `e`.repeat(40),
  author: { login: `acme` },
  title: `fix: a bug`,
  isDraft: false,
  mergeable: `UNKNOWN`,
  statusCheckRollup: [],
  mergeCommit: { oid: FIX },
}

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

/** A `queued` release of {@link REPO} with the real recipe's shape. */
const release = (over: Partial<QueuedRelease> = {}): QueuedRelease => ({
  id: `0193a1b2-0000-7000-8000-000000000001`,
  repo: REPO,
  issue: ISSUE,
  source: SOURCE,
  level: `patch`,
  recipe: {
    bump: [`deno`, `task`, `release:bump`, `{version}`],
    checks: [],
    tag: `v{version}`,
    jsr: [`@spy4x/preact-ui`],
  },
  version: null,
  head: null,
  attempts: 0,
  since: null,
  ...over,
})

/** The time of every pass. */
const NOW = new Date(`2026-11-29T10:00:00Z`)
/** A time `ms` before {@link NOW}. */
const before = (ms: number) => new Date(NOW.getTime() - ms)

/** A JSR answer of `body` with `status`. */
const answer = (body: string, status = 200) => () => Promise.resolve(new Response(body, { status }))

/**
 * A main checkout of {@link REPO} under a temporary home with a bare `origin` holding `main`. Git
 * is real, with a test identity. The recipe's bump, run under `timeout`, runs `state.bump` in its
 * folder, by default writing the version into `version.txt`; JSR answers `state.jsr`, by default
 * `1.4.2`. Every command and save is recorded in `state.log`, in order; `state.queued` false makes
 * every save find the row moved.
 */
async function rig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `preact-components`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.2\n`)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, `first`)
  await git(main, `remote`, `add`, `origin`, bare)
  await git(main, `push`, `-q`, `origin`, `main`)
  const gh = fakeGh()
  // By default the fix is newer than the latest published version, so the bump opens.
  gh.bumpViews.set(SOURCE, SOURCE_VIEW)
  gh.compares.set(COMPARE, `ahead`)
  const state = {
    log: [] as string[],
    saved: {} as Record<string, string>,
    queued: true,
    jsr: answer(`{"latest":"1.4.2"}`) as (url: string) => Promise<Response>,
    bump: (dir: string, version: string): Promise<RunCommandResult> =>
      Deno.writeTextFile(join(dir, `version.txt`), `${version}\n`).then(() => ok()),
  }
  const run: ScratchRun = (argv, options) => {
    state.log.push(argv.join(` `))
    if (argv[0] === `timeout` && argv[3] === `deno`) return state.bump(options.cwd!, argv.at(-1)!)
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const save = (key: string) => (_id: string, ...values: unknown[]) => {
    state.log.push(`save ${key} ${values.join(` `)}`)
    if (state.queued) state.saved[key] = values.join(` `)
    return Promise.resolve(state.queued)
  }
  // A retry keeps its error and count apart; a failure saves its error as `failed`.
  const ports: BumpPorts = {
    scratch: { run, files: runtimeScratchFiles, home },
    github: ghCli(gh.exec),
    fetch: (url) => {
      state.log.push(`fetch ${url}`)
      return state.jsr(url)
    },
    saves: {
      version: save(`version`),
      head: save(`head`),
      opened: save(`opened`),
      published: save(`published`),
      retry: async (id, _stage, error, attempts) =>
        await save(`error`)(id, error) && await save(`attempts`)(id, attempts),
      fail: (id, _stage, error) => save(`failed`)(id, error),
      clock: (id) => save(`clock`)(id),
    },
    now: () => NOW,
  }
  return {
    gh,
    state,
    bare,
    main,
    open: (over: Partial<QueuedRelease> = {}) => openBump(ports, release(over)),
    /** The tip of `branch` on origin, or `null` when it does not exist. */
    tip: (branch: string) =>
      git(bare, `rev-parse`, `--verify`, `-q`, `refs/heads/${branch}`).catch(() => null),
    /** The worktrees of the main checkout, what the pins folder holds and the engine's refs. */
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

/** Pushes a commit with `subject` on top of main to `branch` on origin; answers its id. */
async function pushBranch(main: string, branch: string, subject: string): Promise<string> {
  await git(main, `checkout`, `-q`, `-b`, branch)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.3\n`)
  await git(main, `commit`, `-q`, `-am`, subject)
  await git(main, `push`, `-q`, `origin`, branch)
  const head = await git(main, `rev-parse`, `HEAD`)
  await git(main, `checkout`, `-q`, `main`)
  return head
}

const NO_LEFTOVERS = { trees: 1, kept: 0, refs: `` }

Deno.test(`the next version raises the patch, the minor or the major number`, () => {
  const cases: [Level, string][] = [[`patch`, `1.4.3`], [`minor`, `1.5.0`], [`major`, `2.0.0`]]
  for (const [level, next] of cases) expect(nextVersion(`1.4.2`, level)).toBe(next)
})

Deno.test(`JSR's latest is read from the package's meta.json, and an unreadable one is none`, async () => {
  const urls: string[] = []
  const read = (respond: () => Promise<Response>) =>
    jsrLatest((url) => {
      urls.push(url)
      return respond()
    }, `@spy4x/preact-ui`)
  expect(await read(answer(`{"latest":"16.7.0","versions":{}}`))).toBe(`16.7.0`)
  expect(urls).toEqual([`https://jsr.io/@spy4x/preact-ui/meta.json`])
  expect(await read(answer(`Not Found`, 404))).toBeNull()
  expect(await read(answer(`<html>`))).toBeNull()
  expect(await read(answer(`{"versions":{}}`))).toBeNull()
  expect(await read(answer(`{"latest":"16.7.0-rc.1"}`))).toBeNull()
  expect(await read(() => Promise.reject(new DOMException(`timed out`, `TimeoutError`))))
    .toBeNull()
})

Deno.test(`a queued release pushes its bump, saves the head before the PR, opens it and moves to bump-pr`, async () => {
  const r = await rig()
  try {
    const lines = await r.open({ level: `minor` })
    expect(lines).toEqual([`release of ${REPO} 1.5.0: opened ${REPO}#1`])
    const head = await r.tip(`release/v1.5.0`)
    expect(head).toMatch(/^[0-9a-f]{40}$/)
    expect(await git(r.bare, `log`, `-1`, `--format=%s`, `release/v1.5.0`)).toBe(
      `chore: release 1.5.0`,
    )
    expect(await git(r.bare, `show`, `release/v1.5.0:version.txt`)).toBe(`1.5.0`)
    expect(r.state.saved).toEqual({
      version: `1.5.0`,
      head: head!,
      opened: `${REPO}#1 ${head}`,
    })
    const order = r.state.log.map((line) => line.split(` `).slice(0, 2).join(` `))
    expect(order.indexOf(`save version`)).toBeLessThan(order.indexOf(`git -C`))
    expect(order.indexOf(`save head`)).toBeLessThan(order.indexOf(`save opened`))
    expect(r.state.log).toContain(
      `timeout --kill-after=5s 600s deno task release:bump 1.5.0`,
    )
    expect(r.gh.createdPulls).toEqual([{
      repo: REPO,
      base: `main`,
      head: `release/v1.5.0`,
      title: `chore: release 1.5.0`,
      body: `<!-- agent -->\nThe tick's release in code for ${ISSUE}: the recipe's version bump.`,
      number: 1,
    }])
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a JSR that gives no latest version waits, starts the release's clock and runs no git`, async () => {
  const r = await rig()
  try {
    r.state.jsr = answer(`Not Found`, 404)
    expect(await r.open()).toEqual([
      `release of ${REPO} waits: JSR gives no latest version of @spy4x/preact-ui`,
    ])
    expect(r.state.log).toEqual([`fetch https://jsr.io/@spy4x/preact-ui/meta.json`, `save clock `])
    r.state.log = []
    // A clock already started is kept, within the limit.
    await r.open({ since: before(PENDING_MS - 1) })
    expect(r.state.log).toEqual([`fetch https://jsr.io/@spy4x/preact-ui/meta.json`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a JSR that gives no latest version for 2 hours fails the release`, async () => {
  const r = await rig()
  try {
    r.state.jsr = answer(`Not Found`, 404)
    const why = `JSR gives no latest version of @spy4x/preact-ui after 2 hours`
    expect(await r.open({ since: before(PENDING_MS) })).toEqual([
      `release of ${REPO} failed at queued: ${why}`,
    ])
    expect(r.state.saved).toEqual({ failed: `the queued step stopped: ${why}` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved version is used without asking JSR`, async () => {
  const r = await rig()
  try {
    expect(await r.open({ version: `3.0.0` })).toEqual([
      `release of ${REPO} 3.0.0: opened ${REPO}#1`,
    ])
    expect(r.state.log.some((line) => line.startsWith(`fetch`))).toBe(false)
    expect(r.state.saved.version).toBeUndefined()
    expect(await r.tip(`release/v3.0.0`)).toMatch(/^[0-9a-f]{40}$/)
    // The published check ran on the pass that saved the version, so this one reads no GitHub.
    expect(r.gh.calls.filter((call) => call[1] === `api` || call[2] === `view`)).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release whose fix the latest published version holds settles done with no bump, push or PR`, async () => {
  const r = await rig()
  try {
    r.gh.compares.set(COMPARE, `behind`)
    expect(await r.open()).toEqual([
      `release of ${REPO}: ${SOURCE} already shipped in 1.4.2, settled done without a bump`,
    ])
    expect(r.state.saved).toEqual({ published: `1.4.2` })
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
    expect(r.gh.createdPulls).toEqual([])
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
    r.state.saved = {}
    r.gh.compares.set(COMPARE, `identical`)
    await r.open()
    expect(r.state.saved).toEqual({ published: `1.4.2` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release whose fix is newer than the latest published version opens its bump as before`, async () => {
  const r = await rig()
  try {
    for (const status of [`ahead`, `diverged`]) {
      r.gh.compares.set(COMPARE, status)
      const version = status === `ahead` ? `1.4.3` : `1.5.0`
      expect(await r.open({ level: status === `ahead` ? `patch` : `minor` })).toEqual([
        `release of ${REPO} ${version}: opened ${REPO}#${status === `ahead` ? 1 : 2}`,
      ])
      expect(r.state.saved.version).toBe(version)
      expect(r.state.saved.published).toBeUndefined()
    }
    expect(r.gh.calls).toContainEqual([
      `gh`,
      `api`,
      `repos/${REPO}/compare/v1.4.2...${FIX}`,
      `--jq`,
      `.status`,
    ])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a latest version whose tag GitHub does not have, or a source with no merge commit, opens the bump`, async () => {
  const r = await rig()
  try {
    r.gh.compares.clear()
    expect(await r.open()).toEqual([`release of ${REPO} 1.4.3: opened ${REPO}#1`])
    r.gh.bumpViews.set(SOURCE, { ...SOURCE_VIEW, mergeCommit: null })
    r.gh.calls.length = 0
    expect(await r.open({ level: `minor` })).toEqual([
      `release of ${REPO} 1.5.0: opened ${REPO}#2`,
    ])
    expect(r.gh.calls.some((call) => String(call[2]).includes(`/compare/`))).toBe(false)
    expect(r.state.saved.published).toBeUndefined()
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a source merge commit or a compare GitHub cannot read waits on the release's clock and runs no git`, async () => {
  const r = await rig()
  try {
    r.gh.failing.add(SOURCE)
    expect(await r.open()).toEqual([
      `release of ${REPO} waits: could not read the merge commit of ${SOURCE}`,
    ])
    expect(r.state.saved).toEqual({ clock: `` })
    r.state.saved = {}
    r.gh.failing.delete(SOURCE)
    r.gh.failing.add(COMPARE)
    expect(await r.open()).toEqual([
      `release of ${REPO} waits: could not compare v1.4.2 with the merge commit of ${SOURCE}`,
    ])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
    r.state.saved = {}
    const why = `could not compare v1.4.2 with the merge commit of ${SOURCE} after 2 hours`
    expect(await r.open({ since: before(PENDING_MS) })).toEqual([
      `release of ${REPO} failed at queued: ${why}`,
    ])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a published release that left queued meanwhile settles nothing`, async () => {
  const r = await rig()
  try {
    r.gh.compares.set(COMPARE, `behind`)
    r.state.queued = false
    expect(await r.open()).toEqual([`release of ${REPO} left queued meanwhile, so no bump opens`])
    expect(r.state.log.filter((line) => line.startsWith(`save`))).toEqual([`save published 1.4.2`])
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a rerun after a crash between the push and the head's save adopts the branch tip and bumps nothing`, async () => {
  const r = await rig()
  try {
    const head = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#1`,
    ])
    expect(r.state.saved).toEqual({ head, opened: `${REPO}#1 ${head}` })
    expect(r.state.log.some((line) => line.includes(`release:bump`) || line.includes(` push `)))
      .toBe(false)
    expect(await r.tip(`release/v1.4.3`)).toBe(head)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release branch on origin with a commit the tick did not make fails the release at once`, async () => {
  const r = await rig()
  try {
    const head = await pushBranch(r.main, `release/v1.4.3`, `feat: something else`)
    const lines = await r.open({ version: `1.4.3` })
    expect(lines[0]).toMatch(/^release of acme\/preact-components failed at queued: /)
    expect(r.state.saved).toEqual({
      failed:
        `the queued step stopped: release/v1.4.3 exists on origin with a commit the tick did not make`,
    })
    expect(await r.tip(`release/v1.4.3`)).toBe(head)
    expect(r.state.log.some((line) => line.includes(`release:bump`))).toBe(false)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a bump that fails or runs out of time saves its error as one attempt, and nothing is pushed`, async () => {
  const r = await rig()
  try {
    r.state.bump = () => Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `bad tag` })
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} stopped at queued (attempt 1 of 3): running the bump failed: bad tag`,
    ])
    expect(r.state.saved).toEqual({
      error: `the queued step stopped: running the bump failed: bad tag`,
      attempts: `1`,
    })
    r.state.saved = {}
    r.state.bump = () => Promise.resolve({ success: false, code: 124, stdout: ``, stderr: `` })
    await r.open({ version: `1.4.3`, attempts: 1 })
    expect(r.state.saved).toEqual({
      error: `the queued step stopped: running the bump did not finish by its deadline`,
      attempts: `2`,
    })
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a bump that changes no file stops as one attempt`, async () => {
  const r = await rig()
  try {
    r.state.bump = () => Promise.resolve(ok())
    await r.open({ version: `1.4.3` })
    expect(r.state.saved).toEqual({
      error: `the queued step stopped: the bump changed no file`,
      attempts: `1`,
    })
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
  } finally {
    await r.cleanup()
  }
})

Deno.test(`the third stop a retry could fix fails the release, and its bump tree is removed`, async () => {
  const r = await rig()
  try {
    r.state.bump = () => Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `bad tag` })
    expect(await r.open({ version: `1.4.3`, attempts: MAX_ATTEMPTS - 1 })).toEqual([
      `release of ${REPO} failed at queued: running the bump failed: bad tag`,
    ])
    expect(r.state.saved).toEqual({
      failed: `the queued step stopped: running the bump failed: bad tag`,
    })
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a push origin refuses stops the bump with no head saved`, async () => {
  const r = await rig()
  try {
    const hook = join(r.bare, `hooks`, `pre-receive`)
    await Deno.writeTextFile(hook, `#!/bin/sh\necho refused by policy >&2\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    await r.open({ version: `1.4.3` })
    expect(Object.keys(r.state.saved)).toEqual([`error`, `attempts`])
    expect(r.state.saved.error).toMatch(/^the queued step stopped: pushing the bump failed: /)
    expect(r.state.log.some((line) => line.startsWith(`save head`))).toBe(false)
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a rerun after the PR opened adopts the PR on the branch at the saved head, closed or open`, async () => {
  const r = await rig()
  try {
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
      { number: 7, headRefOid: `b`.repeat(40), isCrossRepository: false },
      { number: 8, headRefOid: SHA, isCrossRepository: false },
    ])
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#8`,
    ])
    expect(r.gh.createdPulls).toEqual([])
    expect(r.state.saved).toEqual({ opened: `${REPO}#8 ${SHA}` })
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved head with no PR at it on the branch opens one`, async () => {
  const r = await rig()
  try {
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
      { number: 7, headRefOid: `b`.repeat(40), isCrossRepository: false },
      { number: 9, headRefOid: SHA, isCrossRepository: true },
    ])
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#10`,
    ])
    expect(r.gh.createdPulls.length).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`an unreadable PR list keeps the release queued with its head and waits on its clock`, async () => {
  const r = await rig()
  try {
    r.gh.failing.add(REPO)
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} 1.4.3: could not list its pull requests`,
    ])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.gh.createdPulls).toEqual([])
    r.state.saved = {}
    expect(await r.open({ version: `1.4.3`, head: SHA, since: before(PENDING_MS) })).toEqual([
      `release of ${REPO} failed at queued: could not list its pull requests after 2 hours`,
    ])
    expect(r.state.saved).toEqual({
      failed: `the queued step stopped: could not list its pull requests after 2 hours`,
    })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved version clears the clock of the JSR wait, so a PR list wait in the same pass starts anew`, async () => {
  const r = await rig()
  try {
    r.gh.failing.add(REPO)
    const lines = await r.open({ since: before(PENDING_MS), head: SHA })
    expect(lines).toEqual([`release of ${REPO} 1.4.3: could not list its pull requests`])
    expect(r.state.saved).toEqual({ version: `1.4.3`, clock: `` })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a PR create that fails or prints no address saves its error as one attempt`, async () => {
  const r = await rig()
  try {
    r.gh.noPullUrl.add(REPO)
    await r.open({ version: `1.4.3`, head: SHA })
    expect(r.state.saved).toEqual({
      error: `the queued step stopped: gh pr create printed no pull request address`,
      attempts: `1`,
    })
    r.gh.refused.add(`create-pull ${REPO}`)
    await r.open({ version: `1.4.3`, head: SHA })
    expect(r.state.saved.error).toBe(
      `the queued step stopped: gh pr create failed: GitHub refused the pull request`,
    )
    expect(r.state.saved.opened).toBeUndefined()
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release that left queued meanwhile stops at the first save and pushes nothing`, async () => {
  const r = await rig()
  try {
    r.state.queued = false
    expect(await r.open()).toEqual([
      `release of ${REPO} left queued meanwhile, so no bump opens`,
    ])
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} left queued meanwhile, so no bump opens`,
    ])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a malformed repository or saved version fails the release before any command`, async () => {
  const r = await rig()
  try {
    await r.open({ repo: `acme/..`, version: `1.4.3` })
    expect(r.state.saved.failed).toBe(`the queued step stopped: acme/.. is no owner/repo`)
    await r.open({ version: `1.4.3; rm` })
    expect(r.state.saved.failed).toBe(`the queued step stopped: the saved version is no x.y.z`)
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
  } finally {
    await r.cleanup()
  }
})
