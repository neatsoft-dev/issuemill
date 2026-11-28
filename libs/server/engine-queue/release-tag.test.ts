/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import {
  checkAndTag,
  fill,
  mergeBump,
  type MergingRelease,
  remoteTag,
  type TagPorts,
} from "./release-tag.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"
import { fakeGh } from "./testing/fake-gh.ts"

/**
 * The merge of a release's bump PR and its tag (`release-tag.ts`), on real git in a temporary home
 * with a bare `origin`. `gh`, the recipe's checks and the saves are faked. Needs `--allow-read
 * --allow-write --allow-run=git,timeout` (`infra/scripts/test.ts`).
 */

const REPO = `spy4x/preact-components`
const PR = `${REPO}#7`
const HEAD = `c`.repeat(40)
const OTHER = `d`.repeat(40)

/** The options `git` needs for a commit on any machine. */
const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=test@example.com`,
  `-c`,
  `commit.gpgsign=false`,
  `-c`,
  `tag.gpgsign=false`,
]

/** Runs real git in `dir`; its trimmed stdout, or a throw with its stderr. */
async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })
const failed = (code: number, stderr = ``): RunCommandResult => ({
  success: false,
  code,
  stdout: ``,
  stderr,
})

/** The recipe of preact-components as its `.ringmaster/release.json` has it. */
const RECIPE = {
  bump: [`deno`, `task`, `release:bump`, `{version}`],
  checks: [
    [`deno`, `task`, `check`],
    [`deno`, `task`, `private-names`, `{privateNames}`],
  ],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
}

/** A release of {@link REPO} 1.4.3 with its bump PR {@link PR} at {@link HEAD}. */
const release = (over: Partial<MergingRelease> = {}): MergingRelease => ({
  id: `0193a1b2-0000-7000-8000-000000000001`,
  repo: REPO,
  issue: `spy4x/ringmaster-next#9`,
  recipe: RECIPE,
  version: `1.4.3`,
  pr: PR,
  head: HEAD,
  mergeCommit: null,
  error: null,
  ...over,
})

/** The checks' start, as the fake saves keep it. */
const STARTED = `started`

/** The bump PR as `gh pr view` shows it: open, mergeable and green at {@link HEAD}. */
const view = (over: Record<string, unknown> = {}) => ({
  state: `OPEN`,
  headRefOid: HEAD,
  author: { login: `spy4x` },
  title: `chore: release 1.4.3`,
  isDraft: false,
  mergeable: `MERGEABLE`,
  statusCheckRollup: [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
  mergeCommit: null,
  ...over,
})

/**
 * A main checkout of {@link REPO} under a temporary home with a bare `origin`. Origin's main holds
 * the bump's squash commit (`squash`), and the branch `release/v1.4.3` a commit not on main
 * (`branch`). A recipe check, run under `timeout`, runs `state.check`, by default passing; every
 * command and save is recorded in `state.log`, in order, and `state.inStage` false makes every
 * save find the row moved, `state.lost` only the save of that name.
 */
async function rig() {
  const home = await Deno.makeTempDir()
  const main = join(home, `sync`, `code`, `preact-components`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.2\n`)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, `first`)
  await git(main, `remote`, `add`, `origin`, bare)
  await git(main, `checkout`, `-q`, `-b`, `release/v1.4.3`)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.3-branch\n`)
  await git(main, `commit`, `-q`, `-am`, `chore: release 1.4.3`)
  const branch = await git(main, `rev-parse`, `HEAD`)
  await git(main, `checkout`, `-q`, `main`)
  await Deno.writeTextFile(join(main, `version.txt`), `1.4.3\n`)
  await git(main, `commit`, `-q`, `-am`, `chore: release 1.4.3 (#7)`)
  const squash = await git(main, `rev-parse`, `HEAD`)
  await git(main, `push`, `-q`, `origin`, `main`, `release/v1.4.3`)
  const gh = fakeGh()
  const state = {
    log: [] as string[],
    saved: {} as Record<string, string>,
    inStage: true,
    lost: ``,
    check: (_argv: string[]): Promise<RunCommandResult> => Promise.resolve(ok()),
  }
  const run: ScratchRun = (argv, options) => {
    state.log.push(argv.join(` `))
    if (argv[0] === `timeout` && argv[3] !== `git`) {
      state.log.push(`in ${options.cwd}`)
      return state.check(argv.slice(3))
    }
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const save = (key: string) => (_id: string, ...values: string[]) => {
    state.log.push(`save ${key} ${values.join(` `)}`)
    const kept = state.inStage && state.lost !== key
    if (kept) state.saved[key] = values.join(` `)
    return Promise.resolve(kept)
  }
  const ports: TagPorts = {
    scratch: { run, files: runtimeScratchFiles, home },
    github: ghCli(gh.exec),
    // As on the table: the checks' start sets the error, the tag's save clears it.
    saves: {
      merged: save(`merged`),
      tagged: async (id, tag) => {
        const kept = await save(`tagged`)(id, tag)
        if (kept) delete state.saved.error
        return kept
      },
      checking: (id) => save(`error`)(id, `checks`, STARTED),
      error: save(`error`),
    },
  }
  return {
    gh,
    state,
    home,
    bare,
    main,
    squash,
    branch,
    merge: (over: Partial<MergingRelease> = {}) => mergeBump(ports, release(over)),
    tag: (over: Partial<MergingRelease> = {}) =>
      checkAndTag(ports, release({ mergeCommit: squash, ...over })),
    /** The `gh pr merge` calls. */
    merges: () => gh.calls.filter((argv) => argv[2] === `merge`),
    /** The recipe checks run. */
    checks: () => state.log.filter((line) => line.startsWith(`timeout`) && !line.includes(`git`)),
    /** The commit `tag` points at on origin, or `null` when origin has no such tag. */
    tagOnOrigin: (tag: string) =>
      git(bare, `rev-parse`, `--verify`, `-q`, `refs/tags/${tag}^{commit}`).catch(() => null),
    /** The worktrees of the main checkout, what the pins folder holds and the engine's refs. */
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

type Rig = Awaited<ReturnType<typeof rig>>

/** Runs `body` on a fresh {@link rig}, removed afterwards. */
async function withRig(body: (r: Rig) => Promise<void>): Promise<void> {
  const r = await rig()
  try {
    await body(r)
  } finally {
    await r.cleanup()
  }
}

const NO_LEFTOVERS = { trees: 1, kept: 0, refs: `` }
const NAME = `release of ${REPO} 1.4.3`

// --- bump-pr → checks ---

Deno.test(`an unreadable bump PR is a line and leaves the release untouched`, () =>
  withRig(async (r) => {
    expect(await r.merge()).toEqual([`${NAME}: could not read ${PR}`])
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR already merged at the saved head is adopted with its squash commit, with no merge call`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    expect(await r.merge()).toEqual([`${NAME}: adopted the merge of ${PR} as ${r.squash}`])
    expect(r.state.saved).toEqual({ merged: r.squash })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a merged bump PR with no merge commit id is a line and leaves the release untouched`, () =>
  withRig(async (r) => {
    for (const mergeCommit of [null, { oid: `not-a-sha` }]) {
      r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit }))
      expect(await r.merge()).toEqual([
        `${NAME}: ${PR} is merged, but GitHub gives no merge commit yet`,
      ])
    }
    expect(r.state.saved).toEqual({})
  }))

Deno.test(`a bump PR closed unmerged saves the error and stays at bump-pr`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ state: `CLOSED` }))
    expect(await r.merge()).toEqual([
      `release of ${REPO} stopped at bump-pr: ${PR} was closed unmerged`,
    ])
    expect(r.state.saved).toEqual({
      error: `bump-pr the bump-pr step stopped: ${PR} was closed unmerged`,
    })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose head moved from the pushed one saves the error and is not merged, open or merged`, () =>
  withRig(async (r) => {
    const why = `the bump-pr step stopped: the head of ${PR} moved from ${HEAD} to ${OTHER}`
    for (const state of [`OPEN`, `MERGED`]) {
      r.gh.bumpViews.set(PR, view({ state, headRefOid: OTHER, mergeCommit: { oid: r.squash } }))
      await r.merge()
      expect({ state, saved: r.state.saved }).toEqual({ state, saved: { error: `bump-pr ${why}` } })
      r.state.saved = {}
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR by someone else, a draft or a [WIP] title saves the error and is not merged`, () =>
  withRig(async (r) => {
    const cases: [Record<string, unknown>, string][] = [
      [{ author: { login: `stranger` } }, `the author of ${PR} is not spy4x`],
      [{ author: null }, `the author of ${PR} is not spy4x`],
      [{ isDraft: true }, `${PR} is a draft`],
      [{ title: `[WIP] chore: release 1.4.3` }, `the title of ${PR} starts with [WIP]`],
    ]
    for (const [over, why] of cases) {
      r.gh.bumpViews.set(PR, view(over))
      await r.merge()
      expect(r.state.saved).toEqual({ error: `bump-pr the bump-pr step stopped: ${why}` })
      r.state.saved = {}
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR GitHub does not call mergeable waits with its state and is not merged`, () =>
  withRig(async (r) => {
    for (const mergeable of [`UNKNOWN`, `CONFLICTING`]) {
      r.gh.bumpViews.set(PR, view({ mergeable }))
      expect(await r.merge()).toEqual([`${NAME} waits: GitHub says ${PR} is ${mergeable}`])
    }
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR with a red check saves the error naming it and is not merged`, () =>
  withRig(async (r) => {
    const url = `https://ci.example.com/repos/1/pipeline/5`
    r.gh.bumpViews.set(
      PR,
      view({
        statusCheckRollup: [
          { name: `lint`, conclusion: `SUCCESS` },
          { context: `ci/woodpecker/pr/ci`, state: `FAILURE`, targetUrl: url },
        ],
      }),
    )
    expect(await r.merge()).toEqual([
      `release of ${REPO} stopped at bump-pr: red checks on ${PR}: ${url}`,
    ])
    expect(r.state.saved).toEqual({
      error: `bump-pr the bump-pr step stopped: red checks on ${PR}: ${url}`,
    })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose checks are unfinished, missing or required and not green waits with no error`, () =>
  withRig(async (r) => {
    const cases: [string, unknown, string][] = [
      [REPO, [{ name: `ci`, state: `PENDING` }], `1 check(s) are not green`],
      [REPO, [], `its head has no checks`],
      [REPO, null, `its head has no checks`],
      [
        `spy4x/ringmaster`,
        [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
        `ci/woodpecker/pr/ci-browser not green`,
      ],
    ]
    for (const [repo, statusCheckRollup, why] of cases) {
      const pr = `${repo}#7`
      r.gh.bumpViews.set(pr, view({ statusCheckRollup }))
      expect(await r.merge({ repo, pr })).toEqual([`release of ${repo} 1.4.3 waits: ${why}`])
    }
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a green bump PR is squash-merged at the saved head and its squash commit moves it to checks`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.squashes.set(PR, r.squash)
    expect(await r.merge()).toEqual([`${NAME}: merged ${PR} as ${r.squash}`])
    expect(r.merges()).toEqual([[
      `gh`,
      `pr`,
      `merge`,
      `7`,
      `--repo`,
      REPO,
      `--squash`,
      `--delete-branch`,
      `--match-head-commit`,
      HEAD,
    ]])
    expect(r.state.saved).toEqual({ merged: r.squash })
  }))

Deno.test(`a merge whose squash commit cannot be read back is a line, and the next pass adopts it`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    expect(await r.merge()).toEqual([
      `${NAME}: merged ${PR}; its squash commit is unread, the next pass adopts it`,
    ])
    expect(r.state.saved).toEqual({})
    r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    await r.merge()
    expect(r.state.saved).toEqual({ merged: r.squash })
    expect(r.merges().length).toBe(1)
  }))

Deno.test(`a rerun after a crash between the merge and its save adopts the merge and merges nothing twice`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.squashes.set(PR, r.squash)
    r.state.inStage = false
    expect(await r.merge()).toEqual([`${NAME} left bump-pr meanwhile`])
    expect(r.state.saved).toEqual({})
    r.state.inStage = true
    expect(await r.merge()).toEqual([`${NAME}: adopted the merge of ${PR} as ${r.squash}`])
    expect(r.state.saved).toEqual({ merged: r.squash })
    expect(r.merges().length).toBe(1)
  }))

Deno.test(`a merge GitHub refuses saves the error with gh's message and stays at bump-pr`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.mergeErrors.set(PR, `GraphQL: Head branch was modified`)
    await r.merge()
    expect(r.state.saved).toEqual({
      error:
        `bump-pr the bump-pr step stopped: gh pr merge failed: GraphQL: Head branch was modified`,
    })
  }))

Deno.test(`a release with no saved PR or head stops before any gh call`, () =>
  withRig(async (r) => {
    await r.merge({ pr: null })
    await r.merge({ head: `x` })
    expect(r.gh.calls).toEqual([])
    expect(r.state.saved.error).toBe(
      `bump-pr the bump-pr step stopped: the saved PR or head is unreadable`,
    )
  }))

// --- checks → tag-build ---

Deno.test(`a recipe command gets the version and the owner's private-names file filled in`, () => {
  expect(
    fill(`/home/x`, [`deno`, `task`, `private-names`, `{privateNames}`, `v{version}`], `1.4.3`),
  )
    .toEqual([
      `deno`,
      `task`,
      `private-names`,
      `/home/x/sync/code/ai-memory/private-names.txt`,
      `v1.4.3`,
    ])
})

Deno.test(`a tag on origin is read from its exact line, peeled when annotated`, () => {
  const a = `a`.repeat(40)
  const b = `b`.repeat(40)
  expect(remoteTag(`${a}\trefs/tags/v1.4.3\n`, `v1.4.3`)).toBe(a)
  expect(remoteTag(`${a}\trefs/tags/v1.4.3\n${b}\trefs/tags/v1.4.3^{}\n`, `v1.4.3`)).toBe(b)
  expect(remoteTag(`${a}\trefs/tags/v1.4.30\n`, `v1.4.3`)).toBeNull()
  expect(remoteTag(``, `v1.4.3`)).toBeNull()
})

Deno.test(`passing checks tag the squash commit, push the tag and move the release to tag-build`, () =>
  withRig(async (r) => {
    expect(await r.tag()).toEqual([`${NAME}: checked and pushed v1.4.3 at ${r.squash}`])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    const names = join(r.home, `sync`, `code`, `ai-memory`, `private-names.txt`)
    expect(r.checks()).toEqual([
      `timeout --kill-after=5s 600s deno task check`,
      `timeout --kill-after=5s 600s deno task private-names ${names}`,
    ])
    const dirs = r.state.log.filter((line) => line.startsWith(`in `))
    expect(dirs.length).toBe(2)
    expect(dirs[0]).toContain(join(r.home, `.local`, `state`, `ringmaster-next`, `pins`))
    const order = r.state.log.map((line) => line.split(` `).slice(0, 2).join(` `))
    expect(order.indexOf(`save tagged`)).toBe(order.length - 1)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`the checks' start is saved as the error before the first check, and the tag's save clears it`, () =>
  withRig(async (r) => {
    const seen: (string | undefined)[] = []
    r.state.check = () => {
      seen.push(r.state.saved.error)
      return Promise.resolve(ok())
    }
    await r.tag()
    expect(seen).toEqual([`checks ${STARTED}`, `checks ${STARTED}`])
    const first = r.state.log.indexOf(r.checks()[0])
    expect(r.state.log[first - 1]).toBe(`save error checks ${STARTED}`)
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
  }))

Deno.test(`a release with an error runs no check, answers no line, and only adopts its pushed tag`, () =>
  withRig(async (r) => {
    expect(await r.tag({ error: STARTED })).toEqual([])
    expect(await r.tag({ error: STARTED, version: null })).toEqual([])
    expect(r.checks()).toEqual([])
    expect(r.state.saved).toEqual({})
    await git(r.main, `tag`, `v1.4.3`, r.branch)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    expect(await r.tag({ error: STARTED })).toEqual([])
    expect(r.state.saved).toEqual({})
    await git(r.main, `push`, `-q`, `origin`, `:refs/tags/v1.4.3`)
    await git(r.main, `tag`, `-f`, `v1.4.3`, r.squash)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    expect(await r.tag({ error: STARTED })).toEqual([`${NAME}: adopted v1.4.3 at ${r.squash}`])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    expect(r.checks()).toEqual([])
  }))

Deno.test(`a tag origin already has at the squash commit is adopted with no check and no push`, () =>
  withRig(async (r) => {
    await git(r.main, `tag`, `-a`, `-m`, `release`, `v1.4.3`, r.squash)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    expect(await r.tag()).toEqual([`${NAME}: adopted v1.4.3 at ${r.squash}`])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    expect(r.checks()).toEqual([])
    expect(r.state.log.some((line) => line.includes(` push `))).toBe(false)
  }))

Deno.test(`a rerun after a crash between the tag push and its save adopts the tag and runs no check twice`, () =>
  withRig(async (r) => {
    r.state.lost = `tagged`
    expect(await r.tag()).toEqual([`${NAME} left checks meanwhile`])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
    // The crash leaves the checks' start as the row's error.
    expect(r.state.saved).toEqual({ error: `checks ${STARTED}` })
    r.state.lost = ``
    expect(await r.tag({ error: STARTED })).toEqual([`${NAME}: adopted v1.4.3 at ${r.squash}`])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    expect(r.checks().length).toBe(2)
  }))

Deno.test(`a tag on origin at another commit saves the error and runs no check`, () =>
  withRig(async (r) => {
    await git(r.main, `tag`, `v1.4.3`, r.branch)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    await r.tag()
    expect(r.state.saved).toEqual({
      error:
        `checks the checks step stopped: v1.4.3 exists on origin at ${r.branch}, not at ${r.squash}`,
    })
    expect(r.checks()).toEqual([])
  }))

Deno.test(`a merge commit that is not on origin's main saves the error and runs no check`, () =>
  withRig(async (r) => {
    await r.tag({ mergeCommit: r.branch })
    expect(r.state.saved).toEqual({
      error: `checks the checks step stopped: ${r.branch} is not on origin's main`,
    })
    expect(r.checks()).toEqual([])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`a check that fails or runs out of time saves the error naming it, and no tag is pushed`, () =>
  withRig(async (r) => {
    r.state.check = (argv) =>
      Promise.resolve(argv.includes(`private-names`) ? failed(1, `found a private name`) : ok())
    await r.tag()
    expect(r.state.saved).toEqual({
      error: `checks the checks step stopped: the check deno task private-names ${
        join(r.home, `sync`, `code`, `ai-memory`, `private-names.txt`)
      } failed: found a private name`,
    })
    r.state.saved = {}
    r.state.check = () => Promise.resolve(failed(124))
    await r.tag()
    expect(r.state.saved).toEqual({
      error:
        `checks the checks step stopped: the check deno task check did not finish by its deadline`,
    })
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`a tag push origin refuses saves the error and stays at checks`, () =>
  withRig(async (r) => {
    const hook = join(r.bare, `hooks`, `pre-receive`)
    await Deno.writeTextFile(hook, `#!/bin/sh\necho refused by policy >&2\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    await r.tag()
    expect(Object.keys(r.state.saved)).toEqual([`error`])
    expect(r.state.saved.error).toMatch(/^checks the checks step stopped: pushing the tag failed: /)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

Deno.test(`unreadable tags on origin are a line and leave the release untouched`, () =>
  withRig(async (r) => {
    await git(r.main, `remote`, `set-url`, `origin`, join(r.home, `missing.git`))
    expect(await r.tag()).toEqual([`${NAME}: could not read its tags on origin`])
    expect(r.state.saved).toEqual({})
    expect(r.checks()).toEqual([])
  }))

Deno.test(`a malformed merge commit, version, tag or repository stops before any command`, () =>
  withRig(async (r) => {
    const cases: [Partial<MergingRelease>, string][] = [
      [{ mergeCommit: null }, `the saved merge commit is no commit id`],
      [{ mergeCommit: `--upload-pack=x` }, `the saved merge commit is no commit id`],
      [{ version: null }, `the saved version is no x.y.z`],
      [{ recipe: { ...RECIPE, tag: `x..{version}` } }, `x..1.4.3 is no tag name`],
      [{ repo: `spy4x/..` }, `spy4x/.. is no owner/repo`],
    ]
    for (const [over, why] of cases) {
      await r.tag(over)
      expect(r.state.saved).toEqual({ error: `checks the checks step stopped: ${why}` })
      r.state.saved = {}
    }
    expect(r.state.log.filter((line) => !line.startsWith(`save`))).toEqual([])
  }))
