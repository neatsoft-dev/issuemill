import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import {
  baseTagOf,
  bumpBody,
  type BumpPorts,
  deleteReleaseBranch,
  type Floor,
  jsrLatest,
  nextVersion,
  openBump,
  parseFloors,
  type QueuedRelease,
} from "./release-bump.ts"
import type { Level } from "./release-level.ts"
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
  headRefName: `fix/a-bug`,
  baseRefName: `main`,
  author: { login: `acme` },
  title: `fix: a bug`,
  isDraft: false,
  mergeable: `UNKNOWN`,
  statusCheckRollup: [],
  mergeCommit: { oid: FIX },
  comments: [],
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
  others: [],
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
    now: NOW,
    /** A command whose text contains this fails, as a broken `git` would. */
    failOn: null as string | null,
    jsr: answer(`{"latest":"1.4.2"}`) as (url: string) => Promise<Response>,
    bump: (dir: string, version: string): Promise<RunCommandResult> =>
      Deno.writeTextFile(join(dir, `version.txt`), `${version}\n`).then(() => ok()),
  }
  const run: ScratchRun = (argv, options) => {
    state.log.push(argv.join(` `))
    if (state.failOn && argv.join(` `).includes(state.failOn)) {
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `boom` })
    }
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
      unclock: (id) => save(`unclock`)(id),
    },
    held: () => Promise.resolve(null),
    now: () => state.now,
  }
  return {
    gh,
    state,
    bare,
    main,
    open: (over: Partial<QueuedRelease> = {}) => openBump(ports, release(over)),
    /**
     * Another queued row of {@link REPO} at `level`, merged by pull request `n` at its own commit,
     * which the tag of `1.4.2` answers `compare` for.
     */
    waiting(level: Level, n: number, compare = `ahead`): QueuedRelease[`others`][number] {
      const source = `${REPO}#${n}`
      const commit = String(n).repeat(40)
      gh.bumpViews.set(source, { ...SOURCE_VIEW, mergeCommit: { oid: commit } })
      gh.compares.set(`${REPO}:v1.4.2...${commit}`, compare)
      return { source, level, repo: REPO, recipe: release().recipe }
    },
    /** The pull requests whose view `gh` was asked for. */
    viewed: () => gh.calls.filter((call) => call[2] === `view`).map((call) => call[3]),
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

/**
 * Pushes a commit with `subject` on top of main to `branch` on origin: what the default bump to
 * 1.4.3 makes, plus the file `extra` when given. Answers its id.
 */
async function pushBranch(
  main: string,
  branch: string,
  subject: string,
  extra?: string,
): Promise<string> {
  await git(main, `checkout`, `-q`, `-b`, branch)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.3\n`)
  if (extra) await Deno.writeTextFile(join(main, extra), `export {}\n`)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, subject)
  await git(main, `push`, `-q`, `origin`, branch)
  const head = await git(main, `rev-parse`, `HEAD`)
  await git(main, `checkout`, `-q`, `main`)
  return head
}

/** Commits `manifest` as `deno.jsonc` on main, pushes it and tags it `v1.4.2` on origin. */
async function tagReleased(main: string, manifest: string): Promise<void> {
  await Deno.writeTextFile(join(main, `deno.jsonc`), manifest)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, `manifest`)
  await git(main, `push`, `-q`, `origin`, `main`)
  await git(main, `tag`, `v1.4.2`)
  await git(main, `push`, `-q`, `origin`, `v1.4.2`)
}

/** A `deno.jsonc` whose import `ws` is at `version`. */
const manifestOf = (version: string) => `{\n  "imports": {\n    "ws": "npm:ws@${version}"\n  }\n}\n`

/** A bump that writes the version and moves the manifest's `ws` to 8.23.1. */
const bumpWithManifest = async (dir: string, version: string): Promise<RunCommandResult> => {
  await Deno.writeTextFile(join(dir, `version.txt`), `${version}\n`)
  await Deno.writeTextFile(join(dir, `deno.jsonc`), manifestOf(`8.23.1`))
  return ok()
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
  const yanked = answer(`{"latest":"1.2.5","versions":{"1.2.6":{"yanked":true}}}`)
  expect(await read(yanked)).toBe(`1.2.5`)
  expect(await read(answer(`Not Found`, 404))).toBeNull()
  expect(await read(answer(`<html>`))).toBeNull()
  expect(await read(answer(`{"versions":{}}`))).toBeNull()
  expect(await read(answer(`{"latest":"16.7.0-rc.1"}`))).toBeNull()
  expect(await read(() => Promise.reject(new DOMException(`timed out`, `TimeoutError`))))
    .toBeNull()
})

const corrections = [
  [{ "1.2.6": { yanked: true } }, `1.2.7`],
  [{ "1.3.0": { yanked: true } }, `1.3.1`],
  [{ "1.2.10": {}, "2.0.0-rc.1": {}, "9.x": {}, "1.2.9": {} }, `1.2.11`],
  [{}, `1.2.6`],
] as const
for (const [versions, next] of corrections) {
  Deno.test(`a corrective patch after 1.2.5 reserves used JSR numbers and opens ${next}`, () =>
    onRig(async (r) => {
      r.state.jsr = answer(JSON.stringify({ latest: `1.2.5`, versions }))
      r.gh.compares.set(`${REPO}:v1.2.5...${FIX}`, `ahead`)
      await r.open()
      expect(r.state.saved.version).toBe(next)
      expect(r.gh.createdPulls).toHaveLength(1)
      expect(r.state.log.filter((line) => line.startsWith(`fetch `))).toHaveLength(1)
    }))
}

Deno.test(`a computed patch exceeding nine digits fails before saving the version or pushing`, () =>
  onRig(async (r) => {
    r.state.jsr = answer(`{"latest":"1.4.2","versions":{"1.4.999999999":{}}}`)
    await r.open()
    expect(r.state.saved).toEqual({
      failed: `the queued step stopped: the next version is no x.y.z`,
    })
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
  }))

Deno.test(`a malformed JSR versions map waits before saving a number or running git`, () =>
  onRig(async (r) => {
    for (const versions of [[], null, `bad`]) {
      r.state.jsr = answer(JSON.stringify({ latest: `1.4.2`, versions }))
      await r.open()
      expect(r.state.log).toEqual([
        `fetch https://jsr.io/@spy4x/preact-ui/meta.json`,
        `save clock `,
      ])
      r.state.log = []
    }
  }))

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
      body:
        `<!-- agent -->\nThe tick's release in code for ${ISSUE}: the recipe's version bump.\n\n` +
        `Dependency floors: could not be read (no earlier release tag).`,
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

Deno.test(`a saved version yanked before the push is replaced with the next unused patch`, () =>
  onRig(async (r) => {
    r.state.jsr = answer(`{"latest":"1.2.5","versions":{"1.2.6":{"yanked":true}}}`)
    await r.open({ version: `1.2.6` })
    expect(r.state.saved.version).toBe(`1.2.7`)
    expect(await r.tip(`release/v1.2.6`)).toBeNull()
    expect(await r.tip(`release/v1.2.7`)).toBe(r.state.saved.head)
    expect(r.gh.createdPulls[0].title).toBe(`chore: release 1.2.7`)
  }))

Deno.test(`a saved version equal to latest is replaced even without a version map`, () =>
  onRig(async (r) => {
    await r.open({ version: `1.4.2` })
    expect(r.state.saved.version).toBe(`1.4.3`)
    expect(await r.tip(`release/v1.4.3`)).toBe(r.state.saved.head)
  }))

Deno.test(`a saved version waits before a fresh push when JSR cannot be read`, async () => {
  for (const jsr of [answer(`down`, 503), answer(`{"latest":"1.4.2","versions":[]}`)]) {
    await onRig(async (r) => {
      r.state.jsr = jsr
      await r.open({ version: `1.4.3` })
      expect(r.state.saved).toEqual({ clock: `` })
      expect(await r.tip(`release/v1.4.3`)).toBeNull()
      expect(r.gh.createdPulls).toEqual([])
    })
  }
})

Deno.test(`a saved version that is still free is checked and kept even above the next patch`, async () => {
  const r = await rig()
  try {
    expect(await r.open({ version: `3.0.0` })).toEqual([
      `release of ${REPO} 3.0.0: opened ${REPO}#1`,
    ])
    expect(r.state.log.filter((line) => line.startsWith(`fetch`))).toHaveLength(1)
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
    r.state.jsr = answer(`{"latest":"1.4.2","versions":{"1.4.3":{"yanked":true}}}`)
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

Deno.test(`a rerun after a crash between the push and the head's save adopts the branch tip and pushes nothing`, async () => {
  const r = await rig()
  try {
    r.state.jsr = answer(`down`, 503)
    const head = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#1`,
    ])
    expect(r.state.saved).toEqual({ head, opened: `${REPO}#1 ${head}` })
    expect(r.state.log.some((line) => line.startsWith(`fetch`))).toBe(false)
    expect(r.state.log.some((line) => line.includes(` commit `) || line.includes(` push `)))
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

Deno.test(`a failing pre-push hook stops the release bump's push`, async () => {
  const r = await rig()
  try {
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    await r.open({ version: `1.4.3` })
    expect(r.state.saved.error).toMatch(/^the queued step stopped: pushing the bump failed: /)
    expect(r.state.log.some((line) => line.startsWith(`save head`))).toBe(false)
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
  } finally {
    await r.cleanup()
  }
})

/** A pull request on the release branch as `gh pr list` gives it. */
const pull = (number: number, headRefOid: string, state: `OPEN` | `MERGED` | `CLOSED`) => ({
  number,
  headRefOid,
  isCrossRepository: false,
  state,
})

Deno.test(`a rerun after the PR opened adopts an open or merged PR at the saved head, over a closed one`, async () => {
  for (const state of [`OPEN`, `MERGED`] as const) {
    const r = await rig()
    try {
      r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
        pull(7, `b`.repeat(40), `OPEN`),
        pull(8, SHA, `CLOSED`),
        pull(9, SHA, state),
      ])
      expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
        `release of ${REPO} 1.4.3: opened ${REPO}#9`,
      ])
      expect(r.gh.createdPulls).toEqual([])
      expect(r.state.saved).toEqual({ opened: `${REPO}#9 ${SHA}` })
      expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
    } finally {
      await r.cleanup()
    }
  }
})

Deno.test(`a closed PR at the saved head fails the release instead of being adopted`, async () => {
  const r = await rig()
  try {
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(8, SHA, `CLOSED`)])
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} failed at queued: ${REPO}#8 was closed unmerged`,
    ])
    expect(r.gh.createdPulls).toEqual([])
    expect(Object.keys(r.state.saved)).toEqual([`failed`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved version abandoned by a closed PR is rechecked before a fresh push`, () =>
  onRig(async (r) => {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(7, old, `CLOSED`)])
    r.state.jsr = answer(`{"latest":"1.4.2","versions":{"1.4.3":{}}}`)
    await r.open({ version: `1.4.3` })
    expect(r.state.saved.version).toBe(`1.4.4`)
    expect(await r.tip(`release/v1.4.4`)).toBe(r.state.saved.head)
  }))

Deno.test(`a release branch left by a closed PR is deleted and the version bumped afresh`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `later`)
    await git(r.main, `push`, `-q`, `origin`, `main`)
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(7, old, `CLOSED`)])
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#8`,
    ])
    const fresh = await r.tip(`release/v1.4.3`)
    expect(fresh).not.toBe(old)
    expect(await git(r.bare, `rev-parse`, `${fresh}^`)).toBe(await r.tip(`main`))
    expect(r.state.saved).toEqual({ head: fresh!, opened: `${REPO}#8 ${fresh}` })
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pushed branch with an open or merged PR at its tip is adopted`, async () => {
  for (const state of [`OPEN`, `MERGED`] as const) {
    const r = await rig()
    try {
      const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
      r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
        pull(6, old, `CLOSED`),
        pull(7, old, state),
      ])
      expect(await r.open({ version: `1.4.3` })).toEqual([
        `release of ${REPO} 1.4.3: opened ${REPO}#7`,
      ])
      expect(await r.tip(`release/v1.4.3`)).toBe(old)
    } finally {
      await r.cleanup()
    }
  }
})

Deno.test(`a pushed branch waits, untouched, while its PR list cannot be read`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    // A row of another shape: only the branch's own list fails, not the open PRs read first.
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [{ number: `x` }])
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: could not list its pull requests`,
    ])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(await r.tip(`release/v1.4.3`)).toBe(old)
  } finally {
    await r.cleanup()
  }
})

const EXTRA_REFUSED =
  `the queued step stopped: release/v1.4.3 exists on origin with changes the bump does not make`

Deno.test(`a pushed branch holding a change the bump does not make is refused, with no PR or an open one`, async () => {
  for (const open of [false, true]) {
    const r = await rig()
    try {
      const old = await pushBranch(
        r.main,
        `release/v1.4.3`,
        `chore: release 1.4.3`,
        `src.ts`,
      )
      if (open) r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(7, old, `OPEN`)])
      await r.open({ version: `1.4.3` })
      expect(r.state.saved).toEqual({ failed: EXTRA_REFUSED })
      expect(r.gh.createdPulls).toEqual([])
      expect(await r.tip(`release/v1.4.3`)).toBe(old)
      expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
    } finally {
      await r.cleanup()
    }
  }
})

Deno.test(`a pushed branch holding an extra change whose PRs are all closed is deleted and bumped afresh`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`, `src.ts`)
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(7, old, `CLOSED`)])
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#8`,
    ])
    expect(await r.tip(`release/v1.4.3`)).not.toBe(old)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pushed branch with a merged PR at its tip is adopted with no comparison`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`, `src.ts`)
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [pull(7, old, `MERGED`)])
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#7`,
    ])
    expect(r.state.log.some((line) => line.includes(`release:bump`))).toBe(false)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pushed branch cut before main moved on is compared with the bump of its merge base and adopted`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    await Deno.writeTextFile(join(r.main, `later.ts`), `export {}\n`)
    await git(r.main, `add`, `.`)
    await git(r.main, `commit`, `-q`, `-m`, `later`)
    await git(r.main, `push`, `-q`, `origin`, `main`)
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#1`,
    ])
    expect(r.state.saved.head).toBe(old)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pushed branch whose comparison bump fails is one attempt, untouched`, async () => {
  const r = await rig()
  try {
    const old = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    r.state.bump = () => Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `boom` })
    await r.open({ version: `1.4.3` })
    expect(r.state.saved).toEqual({
      error: `the queued step stopped: running the bump failed: boom`,
      attempts: `1`,
    })
    expect(await r.tip(`release/v1.4.3`)).toBe(old)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

/** The ports {@link deleteReleaseBranch} takes, on real git, with `before` run ahead of each push. */
const scratchOf = (main: string, before: () => Promise<unknown> = () => Promise.resolve()) => ({
  home: join(main, `..`, `..`, `..`),
  files: runtimeScratchFiles,
  run: (async (argv, options) => {
    if (argv.includes(`push`)) await before()
    if (argv[0] !== `git`) return await runCommand(argv, options)
    return await runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }) as ScratchRun,
})

Deno.test(`the release branch is deleted at the expected commit, and an absent one is left be`, async () => {
  const r = await rig()
  try {
    const head = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    await deleteReleaseBranch(scratchOf(r.main), REPO, `1.4.3`, head)
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
    await deleteReleaseBranch(scratchOf(r.main), REPO, `1.4.3`, head)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release branch at another commit is not deleted`, async () => {
  const r = await rig()
  try {
    const head = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    await deleteReleaseBranch(scratchOf(r.main), REPO, `1.4.3`, SHA)
    expect(await r.tip(`release/v1.4.3`)).toBe(head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a release branch that moves just before the delete is kept and the delete fails`, async () => {
  const r = await rig()
  try {
    const head = await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    const main = await r.tip(`main`)
    const move = () => git(r.bare, `update-ref`, `refs/heads/release/v1.4.3`, main!)
    await expect(deleteReleaseBranch(scratchOf(r.main, move), REPO, `1.4.3`, head)).rejects
      .toThrow(`deleting the release branch failed`)
    expect(await r.tip(`release/v1.4.3`)).toBe(main)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved head with no PR at it on the branch opens one`, async () => {
  const r = await rig()
  try {
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
      { number: 7, headRefOid: `b`.repeat(40), isCrossRepository: false, state: `OPEN` },
      { number: 9, headRefOid: SHA, isCrossRepository: true, state: `OPEN` },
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

/** The lines of a manifest diff of `file`, each `[side, key, spec]` a floor line. */
const diffOf = (file: string, ...lines: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -1,3 +1,3 @@`, ...lines]
    .join(`\n`)

const floor = (over: Partial<Floor>): Floor => ({
  file: `deno.jsonc`,
  key: `ws`,
  before: `npm:ws@8.22.1`,
  after: `npm:ws@8.23.1`,
  major: false,
  ...over,
})

Deno.test(`the floors of a manifest diff are paired by file and key and flagged major`, () => {
  const cases: [string, string, Floor[]][] = [
    [`no change`, ``, []],
    [`a change outside npm and jsr`, diffOf(`deno.jsonc`, `-  "a": "1"`, `+  "a": "2"`), []],
    [
      `a minor change`,
      diffOf(`deno.jsonc`, `-    "ws": "npm:ws@8.22.1",`, `+    "ws": "npm:ws@8.23.1",`),
      [floor({})],
    ],
    [
      `a major change, a caret and a jsr scope`,
      diffOf(
        `deno.jsonc`,
        `-    "hono": "jsr:@hono/hono@^4.13.8",`,
        `+    "hono": "jsr:@hono/hono@~5.0.0",`,
      ),
      [floor({
        key: `hono`,
        before: `jsr:@hono/hono@^4.13.8`,
        after: `jsr:@hono/hono@~5.0.0`,
        major: true,
      })],
    ],
    [
      `a 0.x minor change is major`,
      diffOf(`deno.jsonc`, `-    "x": "npm:x@0.3.1",`, `+    "x": "npm:x@0.4.0",`),
      [floor({ key: `x`, before: `npm:x@0.3.1`, after: `npm:x@0.4.0`, major: true })],
    ],
    [
      `a 0.x patch change is not major`,
      diffOf(`deno.jsonc`, `-    "x": "npm:x@0.3.1",`, `+    "x": "npm:x@0.3.2",`),
      [floor({ key: `x`, before: `npm:x@0.3.1`, after: `npm:x@0.3.2` })],
    ],
    [
      `a removed entry`,
      diffOf(`deno.jsonc`, `-    "bar": "npm:bar@2.0.0",`),
      [floor({ key: `bar`, before: `npm:bar@2.0.0`, after: null })],
    ],
    [
      `an added entry`,
      diffOf(`x/deno.json`, `+    "foo": "npm:foo@1.0.0",`),
      [floor({ file: `x/deno.json`, key: `foo`, before: null, after: `npm:foo@1.0.0` })],
    ],
    [
      `a moved line`,
      diffOf(`deno.jsonc`, `-    "ws": "npm:ws@8.22.1",`, `+    "ws": "npm:ws@8.22.1",`),
      [],
    ],
    [
      `the same key in two files`,
      diffOf(`a/deno.json`, `-    "ws": "npm:ws@1.0.0",`, `+    "ws": "npm:ws@1.1.0",`) + `\n` +
      diffOf(`b/deno.json`, `+    "ws": "npm:ws@2.0.0",`),
      [
        floor({ file: `a/deno.json`, before: `npm:ws@1.0.0`, after: `npm:ws@1.1.0` }),
        floor({ file: `b/deno.json`, before: null, after: `npm:ws@2.0.0` }),
      ],
    ],
    [
      `an unparsable version`,
      diffOf(`deno.jsonc`, `-    "x": "npm:x@latest",`, `+    "x": "npm:x@next",`),
      [floor({ key: `x`, before: `npm:x@latest`, after: `npm:x@next` })],
    ],
    [
      `majors first, then by file and key`,
      diffOf(
        `deno.jsonc`,
        `-    "b": "npm:b@1.0.0",`,
        `+    "b": "npm:b@1.1.0",`,
        `-    "z": "npm:z@1.0.0",`,
        `+    "z": "npm:z@2.0.0",`,
        `-    "a": "npm:a@1.0.0",`,
        `+    "a": "npm:a@1.0.1",`,
      ),
      [
        floor({ key: `z`, before: `npm:z@1.0.0`, after: `npm:z@2.0.0`, major: true }),
        floor({ key: `a`, before: `npm:a@1.0.0`, after: `npm:a@1.0.1` }),
        floor({ key: `b`, before: `npm:b@1.0.0`, after: `npm:b@1.1.0` }),
      ],
    ],
  ]
  for (const [name, diff, expected] of cases) expect(parseFloors(diff), name).toEqual(expected)
})

// `git diff v1.141.0 v1.147.0 -- deno.jsonc '*/deno.json'` of ts-libs, its deno.jsonc hunks.
const TS_LIBS_DIFF = `diff --git a/deno.jsonc b/deno.jsonc
index 0ade7334..71568970 100644
--- a/deno.jsonc
+++ b/deno.jsonc
@@ -207,7 +215,7 @@
     "hono": "jsr:@hono/hono@4.13.8",

     // Postgres driver for \`server/db\` (#15).
-    "postgres": "npm:postgres@3.4.7",
+    "postgres": "npm:postgres@4.2.0",

     // Authenticator-app codes (TOTP) and their enrolment QR code for the sign-in set (#75).
     // Both are on the house "keep" list; the template uses the same two packages.
@@ -248,7 +256,7 @@

     // WebSocket server for \`platform/server/serve\` on Node (#833): Node has none built in. Loaded
     // only on Node, and a literal specifier so a \`deno bundle\` of the app carries it.
-    "ws": "npm:ws@8.22.1",
+    "ws": "npm:ws@8.23.1",

     // PDF text with positions for \`bank-statements/pdf\` (#820): a serverless build of Mozilla's
     // pdf.js with the worker inlined, no dependencies of its own. Only the text layer is read;
`

Deno.test(`the ts-libs diff v1.141.0..v1.147.0 names postgres 3.4.7 to 4.2.0 as a major change, first`, () => {
  expect(parseFloors(TS_LIBS_DIFF)).toEqual([
    floor({
      key: `postgres`,
      before: `npm:postgres@3.4.7`,
      after: `npm:postgres@4.2.0`,
      major: true,
    }),
    floor({}),
  ])
})

Deno.test(`the last release tag is the highest one below the version, from the tags origin lists`, () => {
  const sha = `a`.repeat(40)
  const listed = [
    `v1.4.0`,
    `v1.10.0`,
    `v1.4.2`,
    `v1.4.3`,
    `v1.5.0`,
    `v1.4.1^{}`,
    `vx.1.2`,
    `other-1.9.9`,
  ]
    .map((name) => `${sha}\trefs/tags/${name}`).join(`\n`)
  expect(baseTagOf(listed, `v{version}`, `1.5.0`)).toBe(`v1.4.3`)
  expect(baseTagOf(listed, `v{version}`, `1.4.0`)).toBeNull()
  expect(baseTagOf(listed, `v{version}`, `9.0.0`)).toBe(`v1.10.0`)
  expect(baseTagOf(listed, `other-{version}`, `9.0.0`)).toBe(`other-1.9.9`)
})

const BODY =
  `<!-- agent -->\nThe tick's release in code for ${ISSUE}: the recipe's version bump.\n\n`

Deno.test(`the body lists each floor with majors marked, strips backticks and caps the list at 50`, () => {
  const floors = [
    floor({
      key: `postgres\``,
      before: `npm:postgres@3.4.7`,
      after: `npm:postgres@4.2.0`,
      major: true,
    }),
    floor({}),
    floor({ file: `x/deno.json`, key: `foo`, before: null, after: `npm:foo@1.0.0` }),
    floor({ file: `x/deno.json`, key: `bar`, before: `npm:bar@2.0.0`, after: null }),
  ]
  expect(bumpBody(ISSUE, { base: `v1.4.2`, floors })).toBe(
    BODY + `Dependency floors since v1.4.2:\n\n` +
      `- **Major:** \`postgres\` in \`deno.jsonc\`: \`npm:postgres@3.4.7\` → \`npm:postgres@4.2.0\`\n` +
      `- \`ws\` in \`deno.jsonc\`: \`npm:ws@8.22.1\` → \`npm:ws@8.23.1\`\n` +
      `- \`foo\` in \`x/deno.json\`: added \`npm:foo@1.0.0\`\n` +
      `- \`bar\` in \`x/deno.json\`: removed \`npm:bar@2.0.0\``,
  )
  expect(bumpBody(ISSUE, { base: `v1.4.2`, floors: [] })).toBe(
    BODY + `Dependency floors since v1.4.2: none.`,
  )
  const many = Array.from({ length: 60 }, (_, i) => floor({ key: `k${i}` }))
  const lines = bumpBody(ISSUE, { base: `v1.4.2`, floors: many }).split(`\n`)
  expect(lines.filter((line) => line.startsWith(`- \``)).length).toBe(50)
  expect(lines.at(-1)).toBe(`- and 10 more`)
})

Deno.test(`a bump PR's body lists the floors the bump changed since the last release tag`, async () => {
  const r = await rig()
  try {
    await tagReleased(r.main, manifestOf(`8.22.1`))
    r.state.bump = bumpWithManifest
    await r.open()
    expect(r.gh.createdPulls[0].body).toBe(
      BODY + `Dependency floors since v1.4.2:\n\n` +
        `- \`ws\` in \`deno.jsonc\`: \`npm:ws@8.22.1\` → \`npm:ws@8.23.1\``,
    )
    expect(r.state.log).toContain(`git -C ${r.main} ls-remote --tags origin`)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a bump that changes no floor says none`, async () => {
  const r = await rig()
  try {
    await tagReleased(r.main, manifestOf(`8.22.1`))
    await r.open()
    expect(r.gh.createdPulls[0].body).toBe(BODY + `Dependency floors since v1.4.2: none.`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a floors diff that fails still opens the PR, says why and leaves nothing behind`, async () => {
  const r = await rig()
  try {
    await tagReleased(r.main, manifestOf(`8.22.1`))
    r.state.failOn = `refs/tags/v1.4.2:`
    expect(await r.open()).toEqual([`release of ${REPO} 1.4.3: opened ${REPO}#1`])
    expect(r.gh.createdPulls[0].body).toBe(
      BODY + `Dependency floors: could not be read (fetching the floors failed: boom).`,
    )
    r.state.failOn = `ls-remote --tags`
    await r.open({ version: `1.4.3`, head: SHA })
    expect(r.gh.createdPulls[1].body).toContain(
      `could not be read (reading the release tags failed`,
    )
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a saved head that is not the branch tip leaves the floors unread, and the PR opens`, async () => {
  const r = await rig()
  try {
    await tagReleased(r.main, manifestOf(`8.22.1`))
    await pushBranch(r.main, `release/v1.4.3`, `chore: release 1.4.3`)
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#1`,
    ])
    expect(r.gh.createdPulls[0].body).toBe(
      BODY + `Dependency floors: could not be read (the branch tip is not the saved head).`,
    )
  } finally {
    await r.cleanup()
  }
})

// --- another open bump PR of the same version ---

/** An open PR into main as `gh pr list` answers it: the owner's bump of 1.4.3 on a branch of its own. */
const titled = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: `chore: release 1.4.3`,
  author: { login: `acme` },
  headRefName: `chore/release-1-4-3`,
  headRefOid: `b`.repeat(40),
  isCrossRepository: false,
  ...over,
})

/** Runs `body` on a fresh {@link rig} whose repository holds `open`, removed afterwards. */
async function withOpen(
  open: unknown[],
  body: (r: Awaited<ReturnType<typeof rig>>) => Promise<void>,
): Promise<void> {
  const r = await rig()
  try {
    r.gh.titledPulls.set(REPO, open)
    await body(r)
  } finally {
    await r.cleanup()
  }
}

/** The answer of a release that follows the owner's PR `number`. */
const follows = (number: number) => [`release of ${REPO} 1.4.3: follows ${REPO}#${number}`]

Deno.test(`an open bump PR of the version on another branch is followed, with no bump and no second PR`, () =>
  withOpen([titled()], async (r) => {
    expect(await r.open()).toEqual(follows(7))
    expect(r.state.saved).toEqual({ version: `1.4.3`, opened: `${REPO}#7 ${`b`.repeat(40)}` })
    expect(r.state.log.some((line) => line.startsWith(`git`) || line.startsWith(`timeout`)))
      .toBe(false)
    expect(r.gh.createdPulls).toEqual([])
  }))

Deno.test(`a saved version follows a matching PR without asking JSR or pushing`, () =>
  withOpen([titled()], async (r) => {
    r.state.jsr = answer(`down`, 503)
    expect(await r.open({ version: `1.4.3` })).toEqual(follows(7))
    expect(r.state.log).toEqual([`save opened ${REPO}#7 ${`b`.repeat(40)}`])
    expect(r.gh.createdPulls).toEqual([])
  }))

Deno.test(`a [WIP] bump PR of the version is followed`, () =>
  withOpen([titled({ title: `[WIP] chore: release 1.4.3` })], async (r) => {
    expect(await r.open()).toEqual(follows(7))
    expect(r.gh.createdPulls).toEqual([])
  }))

Deno.test(`an outsider's, a fork's or another version's PR is not followed: the engine opens its own`, async () => {
  const others = [
    { author: { login: `mallory` } },
    { isCrossRepository: true, state: `OPEN` },
    { title: `chore: release 1.4.4` },
    { title: `chore: release 1.4.30` },
  ]
  for (const over of others) {
    await withOpen([titled(over)], async (r) => {
      await r.open()
      expect(r.gh.createdPulls.map((pull) => pull.head)).toEqual([`release/v1.4.3`])
    })
  }
})

Deno.test(`a listed PR on the engine's own branch is left to the saved head's rules`, () =>
  withOpen([titled({ headRefName: `release/v1.4.3` })], async (r) => {
    expect(await r.open()).toEqual([`release of ${REPO} 1.4.3: opened ${REPO}#1`])
  }))

Deno.test(`an unreadable list of open PRs waits on the release's clock and runs no bump`, () =>
  withOpen([], async (r) => {
    r.gh.failing.add(REPO)
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} 1.4.3: could not list its pull requests`,
    ])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.state.log.some((line) => line.startsWith(`git`) || line.startsWith(`timeout`)))
      .toBe(false)
  }))

Deno.test(`of two other bump PRs of the version the oldest is followed`, () =>
  withOpen([titled({ number: 12 }), titled({ number: 9 })], async (r) => {
    expect(await r.open()).toEqual(follows(9))
  }))

Deno.test(`a release that left queued meanwhile follows no PR`, () =>
  withOpen([titled()], async (r) => {
    r.state.queued = false
    expect(await r.open({ version: `1.4.3` })).toEqual([
      `release of ${REPO} left queued meanwhile, so no bump opens`,
    ])
  }))

Deno.test(`a saved head with no PR of its own follows the open bump PR on another branch`, () =>
  withOpen([titled()], async (r) => {
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual(follows(7))
    expect(r.gh.createdPulls).toEqual([])
  }))

Deno.test(`a PR on the engine's branch at the saved head is adopted even with another one open`, () =>
  withOpen([titled()], async (r) => {
    r.gh.branchPulls.set(`${REPO}:release/v1.4.3`, [
      { number: 8, headRefOid: SHA, isCrossRepository: false, state: `OPEN` },
    ])
    expect(await r.open({ version: `1.4.3`, head: SHA })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#8`,
    ])
  }))

Deno.test(`a bump PR opened while the bump ran is followed, and the engine opens none`, () =>
  withOpen([], async (r) => {
    const bump = r.state.bump
    r.state.bump = (dir, version) => {
      r.gh.titledPulls.set(REPO, [titled()])
      return bump(dir, version)
    }
    expect(await r.open()).toEqual(follows(7))
    expect(r.gh.createdPulls).toEqual([])
  }))

/** Runs `check` on a {@link rig} of its own. */
async function onRig(check: (r: Awaited<ReturnType<typeof rig>>) => Promise<void>) {
  const r = await rig()
  try {
    await check(r)
  } finally {
    await r.cleanup()
  }
}

Deno.test(`a waiting major raises the oldest patch release to a major version`, () =>
  onRig(async (r) => {
    expect(await r.open({ others: [r.waiting(`major`, 6)] })).toEqual([
      `release of ${REPO} 2.0.0: opened ${REPO}#1`,
    ])
    expect(r.state.saved.version).toBe(`2.0.0`)
  }))

Deno.test(`the highest waiting level decides the version`, async () => {
  await onRig(async (r) => {
    await r.open({ others: [r.waiting(`minor`, 6), r.waiting(`major`, 7)] })
    expect(r.state.saved.version).toBe(`2.0.0`)
  })
  await onRig(async (r) => {
    await r.open({ others: [r.waiting(`patch`, 6), r.waiting(`minor`, 7)] })
    expect(r.state.saved.version).toBe(`1.5.0`)
  })
})

Deno.test(`a waiting row of the same or a lower level costs no GitHub read`, () =>
  onRig(async (r) => {
    const others = [r.waiting(`patch`, 6), r.waiting(`major`, 7)]
    await r.open({ level: `major`, others })
    expect(r.state.saved.version).toBe(`2.0.0`)
    expect(r.viewed()).toEqual([`5`])
  }))

Deno.test(`a higher waiting row already in the latest version does not raise the level`, async () => {
  await onRig(async (r) => {
    r.state.jsr = answer(`{"latest":"1.4.2","versions":{"1.4.3":{"yanked":true}}}`)
    await r.open({ others: [r.waiting(`major`, 6, `behind`)] })
    expect(r.state.saved.version).toBe(`1.4.4`)
  })
  await onRig(async (r) => {
    await r.open({ others: [r.waiting(`minor`, 6), r.waiting(`major`, 7, `identical`)] })
    expect(r.state.saved.version).toBe(`1.5.0`)
  })
})

Deno.test(`a higher waiting row GitHub cannot read waits, saves no version and runs no git`, () =>
  onRig(async (r) => {
    const others = [r.waiting(`major`, 6)]
    const unread = async (failing: string, why: string) => {
      r.gh.failing.add(failing)
      r.state.saved = {}
      expect(await r.open({ others })).toEqual([`release of ${REPO} waits: ${why}`])
      expect(r.state.saved).toEqual({ clock: `` })
      r.gh.failing.delete(failing)
    }
    await unread(`${REPO}#6`, `could not read the merge commit of ${REPO}#6`)
    await unread(
      `${REPO}:v1.4.2...${`6`.repeat(40)}`,
      `could not compare v1.4.2 with the merge commit of ${REPO}#6`,
    )
    expect(r.state.log.some((line) => line.startsWith(`git`))).toBe(false)
  }))

Deno.test(`a saved version below its own promoted level is recomputed before pushing`, () =>
  onRig(async (r) => {
    await r.open({ version: `1.4.3`, level: `major` })
    expect(r.state.saved.version).toBe(`2.0.0`)
    expect(await r.tip(`release/v2.0.0`)).toMatch(/^[0-9a-f]{40}$/)
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
  }))

Deno.test(`a saved version below a waiting level is computed and saved again before the bump`, () =>
  onRig(async (r) => {
    expect(await r.open({ version: `1.4.3`, others: [r.waiting(`major`, 6)] })).toEqual([
      `release of ${REPO} 2.0.0: opened ${REPO}#1`,
    ])
    expect(r.state.saved.version).toBe(`2.0.0`)
    expect(await r.tip(`release/v2.0.0`)).toMatch(/^[0-9a-f]{40}$/)
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
  }))

Deno.test(`a saved version no waiting level exceeds is checked only until its head is saved`, async () => {
  const cases: [string, string | null, Level][] = [
    [`1.4.3`, null, `patch`],
    [`1.5.0`, null, `minor`],
    [`2.0.0`, null, `major`],
    [`1.4.3`, SHA, `major`],
  ]
  for (const [version, head, level] of cases) {
    await onRig(async (r) => {
      await r.open({ version, head, others: [r.waiting(level, 6)] })
      expect(r.state.saved.version).toBeUndefined()
      expect(r.state.log.filter((line) => line.startsWith(`fetch`))).toHaveLength(head ? 0 : 1)
      expect(r.viewed()).toEqual([])
    })
  }
})

Deno.test(`a saved version that a recompute gives again is not saved again, so its wait keeps its clock`, () =>
  onRig(async (r) => {
    await r.open({ version: `1.4.3`, others: [r.waiting(`major`, 6, `behind`)] })
    expect(r.state.saved.version).toBeUndefined()
    expect(await r.tip(`release/v1.4.3`)).toMatch(/^[0-9a-f]{40}$/)
  }))

Deno.test(`a malformed saved version fails at once even with a higher level waiting`, () =>
  onRig(async (r) => {
    expect(await r.open({ version: `v2`, others: [r.waiting(`major`, 6)] })).toEqual([
      `release of ${REPO} failed at queued: the saved version is no x.y.z`,
    ])
    expect(r.state.log.filter((line) => line.startsWith(`fetch`))).toEqual([])
  }))

/** The commit time of the tag `v1.4.2` that {@link batched} makes. */
const TAGGED = new Date()
/** A recipe that releases at most every three hours. */
const BATCHED = { ...release().recipe, batch: { everyHours: 3, ignore: [`infra`] } }

/** Tags main `v1.4.2`, then commits `subjects` and pushes; the pass runs `hours` after the tag. */
async function batched(r: Awaited<ReturnType<typeof rig>>, hours: number, ...subjects: string[]) {
  await tagReleased(r.main, manifestOf(`8.0.0`))
  for (const subject of subjects) {
    await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `empty`)
    await Deno.writeTextFile(join(r.main, `code.txt`), `${subject}\n`, { append: true })
    await git(r.main, `add`, `.`)
    await git(r.main, `commit`, `-q`, `-m`, subject)
  }
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.now = new Date(TAGGED.getTime() + hours * 3_600_000)
}

/** An open release PR of the owner's, on the branch `theirs`. */
const releasePull = (version: string) => ({
  number: 8,
  title: `[WIP] chore: release ${version}`,
  author: { login: `acme` },
  headRefName: `theirs`,
  headRefOid: SHA,
  isCrossRepository: false,
})

Deno.test(`a batched release waits for its time with no clock, version or bump`, () =>
  onRig(async (r) => {
    await batched(r, 1)
    const [line] = await r.open({ recipe: BATCHED })
    expect(line).toMatch(new RegExp(`^release of ${REPO} waits: its batch opens at `))
    expect(r.state.saved).toEqual({})
    expect(await r.tip(`release/v1.4.3`)).toBeNull()
    await r.open({ recipe: BATCHED, since: before(PENDING_MS * 2) })
    expect(Object.keys(r.state.saved)).toEqual([`unclock`])
  }))

Deno.test(`a batched release opens after its time at the level of the unreleased commits`, () =>
  onRig(async (r) => {
    await batched(r, 4, `feat(ui): a new thing`, `fix: a bug`)
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} 1.5.0: opened ${REPO}#1`,
    ])
  }))

Deno.test(`a batched release waits while another release is open or untagged on main`, () =>
  onRig(async (r) => {
    await batched(r, 4)
    r.gh.titledPulls.set(REPO, [releasePull(`1.6.0`)])
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} waits: #8 already releases another version`,
    ])
    r.gh.titledPulls.set(REPO, [])
    await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `x`)
    await Deno.writeTextFile(join(r.main, `infra.txt`), `x`)
    await git(r.main, `add`, `.`)
    await git(r.main, `commit`, `-q`, `-m`, `chore: release 1.4.3 (#4)`)
    await git(r.main, `push`, `-q`, `origin`, `main`)
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} waits: main holds a release commit with no tag`,
    ])
    expect(r.state.saved).toEqual({})
  }))

Deno.test(`an open release PR of the computed version is followed inside the batch's wait`, () =>
  onRig(async (r) => {
    await batched(r, 1)
    r.gh.titledPulls.set(REPO, [releasePull(`1.4.3`)])
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} 1.4.3: follows ${REPO}#8`,
    ])
    expect(r.state.saved.version).toBe(`1.4.3`)
  }))

Deno.test(`a batch read that fails waits with no clock, version or failure`, () =>
  onRig(async (r) => {
    await batched(r, 4)
    for (const failOn of [`ls-remote --tags`, `unreleased`, `--format=%H`]) {
      r.state.failOn = failOn === `unreleased` ? `fetch --refmap=` : failOn
      const [line] = await r.open({ recipe: BATCHED })
      expect(line).toContain(`waits: could not read its unreleased commits: `)
    }
    r.state.failOn = null
    r.gh.failing.add(REPO)
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} waits: could not list its pull requests`,
    ])
    expect(r.state.saved).toEqual({})
  }))

Deno.test(`a batched release with a saved version waits for no time and counts the commits`, () =>
  onRig(async (r) => {
    await batched(r, 1, `feat: a new thing`)
    r.state.jsr = answer(`{"latest":"1.4.2","versions":{"1.4.3":{}}}`)
    await r.open({ recipe: BATCHED, version: `1.4.3` })
    expect(r.state.saved.version).toBe(`1.5.0`)
    expect(r.state.saved.opened).toBeDefined()
  }))

Deno.test(`a batched release with no tag goes on as today, and one without batch reads none`, () =>
  onRig(async (r) => {
    expect(await r.open({ recipe: BATCHED })).toEqual([
      `release of ${REPO} 1.4.3: opened ${REPO}#1`,
    ])
    r.state.log.length = 0
    await r.open({ version: null })
    expect(r.state.log.some((line) => line.includes(`ls-remote --tags`) && line.includes(`%H`)))
      .toBe(false)
    expect(r.state.log.some((line) => line.includes(` log `) && line.includes(`%H`))).toBe(false)
  }))
