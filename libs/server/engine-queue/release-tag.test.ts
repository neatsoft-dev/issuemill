import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { stub } from "@std/testing/mock"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import { type CheckRule, MERGING_OFF, NO_CI, NO_RULE } from "./merge-green.ts"
import { MAX_ATTEMPTS, PENDING_MS, QUEUE_MS } from "./release-stop.ts"
import {
  checkAndTag,
  checksStarted,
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
 * --allow-write --allow-run=git,timeout --allow-env=PATH` (`infra/scripts/test.ts`).
 */

const REPO = `acme/preact-components`
const PR = `${REPO}#7`
const SOURCE = `${REPO}#5`
const FIX = `a`.repeat(40)
const LATE = `${REPO}#6`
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

const GATED = { ...RECIPE, readiness: [`ci`, `--sha={commit}`] }

/** The rule of a project with no required check whose merging on green is on. */
const MERGING: CheckRule = { ...NO_RULE, merging: true }

/**
 * A release of {@link REPO} 1.4.3 with its bump PR {@link PR} at {@link HEAD}, in a project that
 * merges on green.
 */
const release = (over: Partial<MergingRelease> = {}): MergingRelease => ({
  id: `0193a1b2-0000-7000-8000-000000000001`,
  repo: REPO,
  source: SOURCE,
  issue: `acme/ringmaster-next#9`,
  recipe: RECIPE,
  version: `1.4.3`,
  pr: PR,
  head: HEAD,
  mergeCommit: null,
  error: null,
  attempts: 0,
  since: null,
  checks: MERGING,
  ...over,
})

/** The checks' start, as a row holds it. */
const STARTED = checksStarted(new Date(`2026-11-29T09:00:00Z`))

/** The time of every pass. */
const NOW = new Date(`2026-11-29T10:00:00Z`)
/** A time `ms` before {@link NOW}. */
const before = (ms: number) => new Date(NOW.getTime() - ms)

/** The bump PR as `gh pr view` shows it: open, mergeable and green at {@link HEAD}. */
const view = (over: Record<string, unknown> = {}) => ({
  state: `OPEN`,
  headRefOid: HEAD,
  headRefName: `release/v1.4.3`,
  baseRefName: `main`,
  author: { login: `acme` },
  title: `chore: release 1.4.3`,
  isDraft: false,
  mergeable: `MERGEABLE`,
  statusCheckRollup: [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
  mergeCommit: null,
  comments: [],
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
  setInstall({
    ...TEST_INSTALL,
    codeRoot: join(home, `sync`, `code`),
    memoryDir: join(home, `sync`, `code`, `memory`),
  })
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
  // Present `origin` as a GitHub SSH remote served locally from `bare`, with a fake `gh` on `PATH`
  // so the dotfiles git guard allows fetching `refs/pull/7/head` without touching the network.
  const bin = join(home, `bin`)
  await Deno.mkdir(bin, { recursive: true })
  const ghShim = join(bin, `gh`)
  await Deno.writeTextFile(
    ghShim,
    `#!/bin/sh
if [ "$1" = "api" ] && [ "$2" = "repos/${REPO}/pulls/7" ]; then
  echo true
  exit 0
fi
echo "unexpected gh call: $*" >&2
exit 1
`,
  )
  await Deno.chmod(ghShim, 0o755)
  const sshShim = join(home, `ssh`)
  const bareQuoted = bare.replaceAll(`'`, `'\\''`)
  await Deno.writeTextFile(
    sshShim,
    `#!/bin/sh
if [ "$#" -ne 2 ] || [ "$1" != "git@github.com" ]; then
  echo "unexpected ssh call: $*" >&2
  exit 1
fi
case "$2" in
  "git-upload-pack '${REPO}.git'" | "git-upload-pack ${REPO}.git")
    exec git-upload-pack '${bareQuoted}'
    ;;
  "git-receive-pack '${REPO}.git'" | "git-receive-pack ${REPO}.git")
    exec git-receive-pack '${bareQuoted}'
    ;;
  *)
    echo "unexpected ssh command: $2" >&2
    exit 1
    ;;
esac
`,
  )
  await Deno.chmod(sshShim, 0o755)
  const sshQuoted = sshShim.replaceAll(`'`, `'\\''`)
  await git(main, `remote`, `set-url`, `origin`, `git@github.com:${REPO}.git`)
  await git(main, `config`, `ssh.variant`, `simple`)
  await git(main, `config`, `core.sshCommand`, `'${sshQuoted}'`)
  const gh = fakeGh()
  gh.bumpViews.set(SOURCE, view({ state: `MERGED`, mergeCommit: { oid: FIX } }))
  gh.bumpViews.set(LATE, view({ state: `MERGED`, mergeCommit: { oid: OTHER } }))
  gh.compares.set(`${REPO}:${squash}...${FIX}`, `behind`)
  gh.compares.set(`${REPO}:${branch}...${FIX}`, `behind`)
  gh.compares.set(`${REPO}:v1.4.2...${OTHER}`, `ahead`)
  const queued: { source: string; level: `major` | `patch` }[] = []
  const state = {
    log: [] as string[],
    saved: {} as Record<string, string>,
    manualOnly: false,
    inStage: true,
    lost: ``,
    /** A git subcommand that fails, as a network or disk fault would. */
    broken: ``,
    latest: `1.4.2`,
    check: (_argv: string[]): Promise<RunCommandResult> => Promise.resolve(ok()),
    /** The recipe's bump, by default a changelog holding the version. */
    bump: async (dir: string, version: string): Promise<RunCommandResult> => {
      await Deno.writeTextFile(join(dir, `CHANGELOG.md`), `${version}\n`)
      return ok()
    },
    /** Why the release is held, as a stopped project holds it. */
    stopped: null as string | null,
  }
  const withBin = () => {
    const existing = Deno.env.get(`PATH`)
    return { PATH: existing ? `${bin}:${existing}` : bin }
  }
  const run: ScratchRun = (argv, options) => {
    state.log.push(argv.join(` `))
    if (state.broken && argv[0] === `git` && argv[3] === state.broken) {
      return Promise.resolve(failed(128, `fatal: ${state.broken} broke`))
    }
    if (argv[0] === `timeout` && argv[3] !== `git`) {
      state.log.push(`in ${options.cwd}`)
      if (argv.includes(`release:bump`)) return state.bump(options.cwd!, argv.at(-1)!)
      return state.check(argv.slice(3))
    }
    if (argv[0] !== `git`) return runCommand(argv, { ...options, env: withBin() })
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], {
      ...options,
      env: withBin(),
    })
  }
  const save = (key: string) => (_id: string, ...values: unknown[]) => {
    state.log.push(`save ${key} ${values.join(` `)}`)
    const kept = state.inStage && state.lost !== key
    if (kept) state.saved[key] = values.join(` `)
    return Promise.resolve(kept)
  }
  // As on the table: the checks' start sets the error and counts an attempt, the tag's save clears
  // both. A retry keeps its error and count apart; a failure saves its error as `failed`.
  const ports: TagPorts = {
    scratch: { run, files: runtimeScratchFiles, home },
    github: ghCli(gh.exec),
    manualOnly: (project) => Promise.resolve(project === `preact-components` && state.manualOnly),
    queued: () => Promise.resolve(queued),
    fetch: () => Promise.resolve(Response.json({ latest: state.latest })),
    saves: {
      merged: save(`merged`),
      recut: save(`recut`),
      tagged: async (id, tag) => {
        const kept = await save(`tagged`)(id, tag)
        if (kept) {
          delete state.saved.error
          delete state.saved.attempts
        }
        return kept
      },
      checking: async (id, attempts) =>
        await save(`error`)(id, STARTED) && await save(`attempts`)(id, attempts),
      retry: async (id, _stage, error, attempts) =>
        await save(`error`)(id, error) && await save(`attempts`)(id, attempts),
      fail: (id, _stage, error) => save(`failed`)(id, error),
      clock: (id) => save(`clock`)(id),
    },
    held: () => Promise.resolve(state.stopped),
    now: () => NOW,
    refused: new Map(),
  }
  return {
    gh,
    queued,
    saves: ports.saves,
    state,
    home,
    bare,
    main,
    squash,
    branch,
    merge: (over: Partial<MergingRelease> = {}) => mergeBump(ports, release(over)),
    tag: (over: Partial<MergingRelease> = {}) =>
      checkAndTag(ports, release({ mergeCommit: squash, ...over })),
    /** The runs of the recipe's bump. */
    bumps: () => state.log.filter((line) => line.startsWith(`timeout`) && line.includes(`bump`)),
    /**
     * Pushes the followed PR's head, a commit on main writing `files`, to `refs/pull/7/head` on
     * origin; answers its id.
     */
    async pushPr(files: Record<string, string>): Promise<string> {
      await git(main, `checkout`, `-q`, `-B`, `pr`, `main`)
      for (const [name, text] of Object.entries(files)) {
        await Deno.writeTextFile(join(main, name), text)
      }
      await git(main, `add`, `.`)
      await git(main, `commit`, `-q`, `-m`, `chore: release 1.4.3`)
      const head = await git(main, `rev-parse`, `HEAD`)
      await git(main, `push`, `-q`, `-f`, `origin`, `pr:refs/pull/7/head`)
      await git(main, `checkout`, `-q`, `main`)
      return head
    },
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
      const pins = join(home, `.local`, `state`, `issuemill`, `pins`)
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

Deno.test(`a late major change on main prevents a green patch merge`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.queued.push({ source: LATE, level: `major` })
    r.gh.compares.set(`${REPO}:main...${OTHER}`, `behind`)
    await r.merge()
    expect(r.merges()).toEqual([])
    expect(r.state.saved).toEqual({ clock: `` })
  }))

for (const fault of [`unknown comparison`, `registry failure`, `GitHub error`]) {
  Deno.test(`a queued major change waits on ${fault}`, () =>
    withRig(async (r) => {
      r.gh.bumpViews.set(PR, view())
      r.queued.push({ source: LATE, level: `major` })
      const key = `${REPO}:main...${OTHER}`
      if (fault === `GitHub error`) r.gh.failing.add(key)
      if (fault === `registry failure`) {
        r.gh.compares.set(key, `behind`)
        r.state.latest = ``
      }
      await r.merge()
      expect(r.merges()).toEqual([])
      expect(r.state.saved).toEqual({ clock: `` })
    }))
}

Deno.test(`a major change that reaches main during the merge blocks the squash before checks`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.squashes.set(PR, r.squash)
    r.queued.push({ source: LATE, level: `major` })
    r.gh.compares.set(`${REPO}:main...${OTHER}`, `ahead`)
    r.gh.compares.set(`${REPO}:${r.squash}...${OTHER}`, `behind`)
    await r.merge()
    expect(r.state.saved.merged).toBe(r.squash)
    await r.tag()
    expect(r.checks()).toEqual([])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

function queueMajorDuringChecks(r: Rig) {
  r.state.check = () => {
    r.queued.push({ source: LATE, level: `major` })
    return Promise.resolve(ok())
  }
  r.gh.compares.set(`${REPO}:${r.squash}...${OTHER}`, `behind`)
}

Deno.test(`a major change queued during checks blocks the patch tag without spending an attempt`, () =>
  withRig(async (r) => {
    queueMajorDuringChecks(r)
    const why = `${r.squash} includes ${LATE}, which needs a major release`
    const since = before(PENDING_MS - 1)
    const first = await r.tag({ attempts: 2, since })
    expect(first).toEqual([`${NAME} waits: ${why}`])
    const { attempts, error } = r.state.saved
    expect(await r.tag({ attempts: Number(attempts), error, since })).toEqual(first)
    expect(r.state.saved).toEqual({ attempts: `2`, error: why })
    expect(r.checks().length).toBe(2)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

Deno.test(`a major change queued during checks cannot start a wait after the stage changes`, () =>
  withRig(async (r) => {
    queueMajorDuringChecks(r)
    r.saves.retry = () => Promise.resolve(false)
    expect(await r.tag()).toEqual([`${NAME} left checks meanwhile`])
    expect(r.state.saved).toEqual({ attempts: `1`, error: STARTED })
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

Deno.test(`a major change queued during checks reports an unsaved wait without leaking the error`, () =>
  withRig(async (r) => {
    queueMajorDuringChecks(r)
    r.saves.retry = () => Promise.reject(new Error(`private database error`))
    expect(await r.tag({ attempts: 2 })).toEqual([`${NAME} could not save the wait at checks`])
    expect(r.state.saved).toEqual({ attempts: `3`, error: STARTED })
  }))

Deno.test(`a retained merged bump missing the requesting fix stays pending`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    r.gh.compares.set(`${REPO}:${r.squash}...${FIX}`, `ahead`)
    await r.merge()
    expect(r.state.saved).toEqual({ clock: `` })
  }))

Deno.test(`an existing tag missing the requesting fix cannot be adopted`, () =>
  withRig(async (r) => {
    await git(r.bare, `tag`, `v1.4.3`, r.squash)
    r.gh.compares.set(`${REPO}:${r.squash}...${FIX}`, `ahead`)
    await r.tag()
    expect(r.state.saved).toEqual({ clock: `` })
  }))

Deno.test(`an unreadable squash comparison waits before tagging`, () =>
  withRig(async (r) => {
    r.gh.compares.delete(`${REPO}:${r.squash}...${FIX}`)
    await r.tag()
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.checks()).toEqual([])
  }))

for (const reason of [`absent`, `shipped`, `patch`]) {
  Deno.test(`a queued change allows a patch when it is ${reason}`, () =>
    withRig(async (r) => {
      r.queued.push({ source: LATE, level: reason === `patch` ? `patch` : `major` })
      r.gh.compares.set(`${REPO}:${r.squash}...${OTHER}`, reason === `absent` ? `ahead` : `behind`)
      if (reason === `shipped`) r.gh.compares.set(`${REPO}:v1.4.2...${OTHER}`, `behind`)
      await r.tag()
      expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
    }))
}

Deno.test(`an unreadable bump PR is a line and a wait that starts the release's clock`, () =>
  withRig(async (r) => {
    expect(await r.merge()).toEqual([`${NAME}: could not read ${PR}`])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.merges()).toEqual([])
    r.state.saved = {}
    expect(await r.merge({ since: before(PENDING_MS - 1) })).toEqual([
      `${NAME}: could not read ${PR}`,
    ])
    expect(r.state.saved).toEqual({})
  }))

Deno.test(`a bump PR GitHub gives a settled hold for fails after 2 hours`, () =>
  withRig(async (r) => {
    const since = before(PENDING_MS)
    r.gh.bumpViews.set(PR, view({ mergeable: `CONFLICTING` }))
    await r.merge({ since })
    expect(r.state.saved).toEqual({
      failed: `the bump-pr step stopped: GitHub says ${PR} is CONFLICTING after 2 hours`,
    })
    r.gh.bumpViews.set(PR, view({ statusCheckRollup: [] }))
    await r.merge({ since })
    expect(r.state.saved.failed).toBe(`the bump-pr step stopped: ${NO_CI} after 2 hours`)
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR GitHub gives no settled answer for waits 24 hours, as its checks may`, () =>
  withRig(async (r) => {
    const running = [{ context: `ci/woodpecker/pr/woodpecker`, state: `PENDING` }]
    const unread = `is merged, but GitHub gives no merge commit yet`
    const cases = [
      { answer: null, line: `${NAME}: could not read ${PR}`, why: `could not read ${PR}` },
      ...[{ mergeable: `UNKNOWN` }, { mergeable: `UNKNOWN`, statusCheckRollup: running }].map(
        (answer) => ({
          answer,
          line: `${NAME} waits: GitHub says ${PR} is UNKNOWN`,
          why: `GitHub says ${PR} is UNKNOWN`,
        }),
      ),
      { answer: { state: `MERGED` }, line: `${NAME}: ${PR} ${unread}`, why: `${PR} ${unread}` },
    ]
    for (const { answer, line, why } of cases) {
      r.state.saved = {}
      r.gh.bumpViews.delete(PR)
      if (answer) r.gh.bumpViews.set(PR, view(answer))
      for (const ms of [PENDING_MS, QUEUE_MS - 1]) {
        expect(await r.merge({ since: before(ms) })).toEqual([line])
      }
      expect(r.state.saved).toEqual({})
      await r.merge({ since: before(QUEUE_MS) })
      expect(r.state.saved.failed).toBe(`the bump-pr step stopped: ${why} after 24 hours`)
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose check still runs waits 24 hours, and a check that never came 2`, () =>
  withRig(async (r) => {
    const own = `ci/woodpecker/pr/woodpecker`
    const checks: CheckRule = { ...MERGING, required: [own] }
    r.gh.bumpViews.set(PR, view({ statusCheckRollup: [{ context: own, state: `PENDING` }] }))
    for (const ms of [PENDING_MS, QUEUE_MS - 1]) {
      expect(await r.merge({ checks, since: before(ms) })).toEqual([
        `${NAME} waits: 1 check(s) are not green`,
      ])
    }
    expect(r.state.saved).toEqual({})
    await r.merge({ checks, since: before(QUEUE_MS) })
    expect(r.state.saved.failed).toBe(
      `the bump-pr step stopped: 1 check(s) are not green after 24 hours`,
    )
    r.gh.bumpViews.set(PR, view())
    await r.merge({ checks, since: before(PENDING_MS) })
    expect(r.state.saved.failed).toBe(`the bump-pr step stopped: ${own} not green after 2 hours`)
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
    expect(r.state.saved).toEqual({ clock: `` })
  }))

Deno.test(`a bump PR closed unmerged fails the release at once`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ state: `CLOSED` }))
    expect(await r.merge()).toEqual([
      `release of ${REPO} failed at bump-pr: ${PR} was closed unmerged`,
    ])
    expect(r.state.saved).toEqual({
      failed: `the bump-pr step stopped: ${PR} was closed unmerged`,
    })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose head moved from the pushed one fails the release and is not merged, open or merged`, () =>
  withRig(async (r) => {
    const why = `the bump-pr step stopped: the head of ${PR} moved from ${HEAD} to ${OTHER}`
    for (const state of [`OPEN`, `MERGED`]) {
      r.gh.bumpViews.set(PR, view({ state, headRefOid: OTHER, mergeCommit: { oid: r.squash } }))
      await r.merge()
      expect({ state, saved: r.state.saved }).toEqual({ state, saved: { failed: why } })
      r.state.saved = {}
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR by someone else, a draft or a [WIP] title fails the release and is not merged`, () =>
  withRig(async (r) => {
    const cases: [Record<string, unknown>, string][] = [
      [{ author: { login: `stranger` } }, `the author of ${PR} is not acme`],
      [{ author: null }, `the author of ${PR} is not acme`],
      [{ isDraft: true }, `${PR} is a draft`],
      [{ title: `[WIP] chore: release 1.4.3` }, `the title of ${PR} starts with [WIP]`],
    ]
    for (const [over, why] of cases) {
      r.gh.bumpViews.set(PR, view(over))
      await r.merge()
      expect(r.state.saved).toEqual({ failed: `the bump-pr step stopped: ${why}` })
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
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose cancelled Actions run a newer green run replaced is merged`, () =>
  withRig(async (r) => {
    const statusCheckRollup = [[1, `CANCELLED`], [2, `SUCCESS`]].map(([run, conclusion]) => ({
      name: `test`,
      workflowName: `CI`,
      status: `COMPLETED`,
      conclusion,
      detailsUrl: `https://github.com/${REPO}/actions/runs/${run}/job/1`,
    }))
    r.gh.bumpViews.set(PR, view({ statusCheckRollup }))
    await r.merge()
    expect(r.merges()).toHaveLength(1)
  }))

Deno.test(`a bump PR with a red check fails the release, naming it, and is not merged`, () =>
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
      `release of ${REPO} failed at bump-pr: red checks on ${PR}: ${url}`,
    ])
    expect(r.state.saved).toEqual({
      failed: `the bump-pr step stopped: red checks on ${PR}: ${url}`,
    })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR whose checks are unfinished, missing or required and not green waits with no error`, () =>
  withRig(async (r) => {
    const required: CheckRule = {
      required: [`ci/woodpecker/pr/ci`, `ci/woodpecker/pr/ci-browser`],
      withoutCi: false,
      merging: true,
    }
    const cases: [CheckRule, unknown, string][] = [
      [MERGING, [{ name: `ci`, state: `PENDING` }], `1 check(s) are not green`],
      [MERGING, [], NO_CI],
      [MERGING, null, NO_CI],
      [required, [], `its head has no checks`],
      [
        required,
        [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
        `ci/woodpecker/pr/ci-browser not green`,
      ],
    ]
    for (const [checks, statusCheckRollup, why] of cases) {
      r.gh.bumpViews.set(PR, view({ statusCheckRollup }))
      expect(await r.merge({ checks })).toEqual([`release of ${REPO} 1.4.3 waits: ${why}`])
    }
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a bump PR GraphQL calls UNKNOWN but REST calls mergeable is merged`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ mergeable: `UNKNOWN` }))
    r.gh.restMergeable.set(PR, true)
    r.gh.squashes.set(PR, r.squash)
    await r.merge()
    expect(r.merges().length).toBe(1)
  }))

Deno.test(`a bump PR with no checks merges when its project allows merging without CI`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ statusCheckRollup: [] }))
    r.gh.squashes.set(PR, r.squash)
    await r.merge({ checks: { required: [], withoutCi: true, merging: true } })
    expect(r.merges().length).toBe(1)
  }))

Deno.test(`a queued bump rechecks manual-only, waits without retries and adopts a human merge`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.state.manualOnly = true
    expect(await r.merge()).toEqual([`${NAME}: ${PR} held: manual merge only`])
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
    r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    await r.merge({ checks: { ...MERGING, manualOnly: true } })
    expect(r.state.saved).toEqual({ merged: r.squash })
  }))

Deno.test(`a green bump PR of a project whose merging on green is off is held for the person, unmerged and never failed`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.squashes.set(PR, r.squash)
    for (const since of [null, before(PENDING_MS * 10)]) {
      expect(await r.merge({ checks: NO_RULE, since })).toEqual([
        `${NAME}: ${PR} held: ${MERGING_OFF}`,
      ])
    }
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

Deno.test(`while the project's merging on green is off, a bump PR merged by hand is adopted and a closed one fails`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    expect(await r.merge({ checks: NO_RULE })).toEqual([
      `${NAME}: adopted the merge of ${PR} as ${r.squash}`,
    ])
    expect(r.state.saved).toEqual({ merged: r.squash })
    r.state.saved = {}
    r.gh.bumpViews.set(PR, view({ state: `CLOSED` }))
    await r.merge({ checks: NO_RULE })
    expect(r.state.saved).toEqual({ failed: `the bump-pr step stopped: ${PR} was closed unmerged` })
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
    // The engine's own PR is at the head it pushed: no comparison.
    expect(r.bumps()).toEqual([])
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

Deno.test(`a merge GitHub refuses saves gh's message as one attempt and stays at bump-pr`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, view())
    r.gh.mergeErrors.set(PR, `GraphQL: Head branch was modified`)
    const why = `gh pr merge failed: GraphQL: Head branch was modified`
    expect(await r.merge()).toEqual([
      `release of ${REPO} stopped at bump-pr (attempt 1 of 3): ${why}`,
    ])
    expect(r.state.saved).toEqual({ error: `the bump-pr step stopped: ${why}`, attempts: `1` })
    r.state.saved = {}
    expect(await r.merge({ attempts: MAX_ATTEMPTS - 1 })).toEqual([
      `release of ${REPO} failed at bump-pr: ${why}`,
    ])
    expect(r.state.saved).toEqual({ failed: `the bump-pr step stopped: ${why}` })
  }))

Deno.test(`a release with no saved PR or head fails before any gh call`, () =>
  withRig(async (r) => {
    await r.merge({ pr: null })
    await r.merge({ head: `x` })
    expect(r.gh.calls).toEqual([])
    expect(r.state.saved.failed).toBe(
      `the bump-pr step stopped: the saved PR or head is unreadable`,
    )
  }))

// --- checks → tag-build ---

Deno.test(`a recipe command gets the version and the owner's private-names file filled in`, () => {
  setInstall(TEST_INSTALL)
  expect(
    fill([`deno`, `task`, `private-names`, `{privateNames}`, `v{version}`], `1.4.3`),
  )
    .toEqual([
      `deno`,
      `task`,
      `private-names`,
      `/home/u/sync/code/memory/private-names.txt`,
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

Deno.test(`pending readiness resumes checks at the saved merge on a later pass`, () =>
  withRig(async (r) => {
    const probe = `timeout --kill-after=5s 30s ci --sha=${r.squash}`
    r.state.check = () => Promise.resolve(ok(` pending\n`))
    await r.tag({ recipe: GATED, attempts: 1, since: NOW })
    expect(r.checks()).toEqual([probe])
    expect(r.state.saved).toEqual({ error: `release readiness pending`, attempts: `1` })
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)

    await git(r.main, `commit`, `--allow-empty`, `-m`, `later change`)
    await git(r.main, `push`, r.bare, `main`)
    r.state.check = () => Promise.resolve(ok(`ready\n`))
    await r.tag({ recipe: GATED, attempts: 1, since: NOW, error: r.state.saved.error })
    expect(r.checks().slice(0, 3)).toEqual([
      probe,
      probe,
      `timeout --kill-after=5s 600s deno task check`,
    ])
    expect(r.state.log).toContain(`save attempts 2`)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
  }))

Deno.test(`readiness skips a stopped project and restarts the wait clock on resume`, () =>
  withRig(async (r) => {
    r.state.stopped = `paused`
    await r.tag({ recipe: GATED, since: before(PENDING_MS) })
    expect(r.checks()).toEqual([])
    expect(r.state.saved).toEqual({})
    r.state.stopped = null
    r.state.check = () => Promise.resolve(ok(`pending`))
    await r.tag({ recipe: GATED })
    expect(r.state.saved).toEqual({ clock: ``, error: `release readiness pending`, attempts: `0` })
  }))

Deno.test(`expired readiness fails even when CI is ready`, () =>
  withRig(async (r) => {
    r.state.check = () => Promise.resolve(ok(`ready`))
    await r.tag({ recipe: GATED, since: before(PENDING_MS) })
    expect(r.state.saved.failed).toContain(`after 2 hours`)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

for (
  const [kind, result] of Object.entries({
    malformed: ok(`ready\npending`),
    failure: ok(`failed`),
    nonzero: { ...failed(1), stdout: `ready` },
    timeout: failed(124),
  })
) {
  Deno.test(`readiness ${kind} fails without checking or tagging`, () =>
    withRig(async (r) => {
      r.state.check = () => Promise.resolve(result)
      await r.tag({ recipe: GATED, since: NOW })
      expect(r.state.saved.failed).toContain(`readiness`)
      expect(r.checks()).toHaveLength(1)
      expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    }))
}

Deno.test(`passing checks tag the squash commit, push the tag and move the release to tag-build`, () =>
  withRig(async (r) => {
    expect(await r.tag()).toEqual([`${NAME}: checked and pushed v1.4.3 at ${r.squash}`])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    const names = join(r.home, `sync`, `code`, `memory`, `private-names.txt`)
    expect(r.checks()).toEqual([
      `timeout --kill-after=5s 600s deno task check`,
      `timeout --kill-after=5s 600s deno task private-names ${names}`,
    ])
    const dirs = r.state.log.filter((line) => line.startsWith(`in `))
    expect(dirs.length).toBe(2)
    expect(dirs[0]).toContain(join(r.home, `.local`, `state`, `issuemill`, `pins`))
    const order = r.state.log.map((line) => line.split(` `).slice(0, 2).join(` `))
    expect(order.indexOf(`save tagged`)).toBe(order.length - 1)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`the checks' start is saved as the error and one attempt before the first check, and the tag's save clears both`, () =>
  withRig(async (r) => {
    const seen: (string | undefined)[] = []
    r.state.check = () => {
      seen.push(`${r.state.saved.error} ${r.state.saved.attempts}`)
      return Promise.resolve(ok())
    }
    await r.tag({ attempts: 1 })
    expect(seen).toEqual([`${STARTED} 2`, `${STARTED} 2`])
    const first = r.state.log.indexOf(r.checks()[0])
    expect(r.state.log.slice(first - 2, first)).toEqual([
      `save error ${STARTED}`,
      `save attempts 2`,
    ])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
  }))

Deno.test(`a release whose checks started and did not finish runs them again while it has attempts left`, () =>
  withRig(async (r) => {
    expect(await r.tag({ error: STARTED, attempts: MAX_ATTEMPTS - 1 })).toEqual([
      `${NAME}: checked and pushed v1.4.3 at ${r.squash}`,
    ])
    expect(r.checks().length).toBe(2)
    expect(r.state.log).toContain(`save attempts ${MAX_ATTEMPTS}`)
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
  }))

Deno.test(`a release whose checks did not finish three times fails, unless origin has its tag at the squash commit`, () =>
  withRig(async (r) => {
    const why = `the checks did not finish ${MAX_ATTEMPTS} times`
    expect(await r.tag({ error: STARTED, attempts: MAX_ATTEMPTS })).toEqual([
      `release of ${REPO} failed at checks: ${why}`,
    ])
    expect(r.state.saved).toEqual({ failed: `the checks step stopped: ${why}` })
    expect(r.checks()).toEqual([])
    r.state.saved = {}
    await git(r.main, `tag`, `-f`, `v1.4.3`, r.squash)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    expect(await r.tag({ error: STARTED, attempts: MAX_ATTEMPTS })).toEqual([
      `${NAME}: adopted v1.4.3 at ${r.squash}`,
    ])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    expect(r.checks()).toEqual([])
  }))

Deno.test(`a tag origin already has at the squash commit is adopted with no check and no push`, () =>
  withRig(async (r) => {
    await git(r.main, `tag`, `-a`, `-m`, `release`, `v1.4.3`, r.squash)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    r.state.stopped = `paused`
    expect(await r.tag({ recipe: GATED })).toEqual([`${NAME}: adopted v1.4.3 at ${r.squash}`])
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
    expect(r.state.saved).toEqual({ error: STARTED, attempts: `1` })
    r.state.lost = ``
    expect(await r.tag({ error: STARTED })).toEqual([`${NAME}: adopted v1.4.3 at ${r.squash}`])
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
    expect(r.checks().length).toBe(2)
  }))

Deno.test(`a tag on origin at another commit fails the release and runs no check`, () =>
  withRig(async (r) => {
    await git(r.main, `tag`, `v1.4.3`, r.branch)
    await git(r.main, `push`, `-q`, `origin`, `refs/tags/v1.4.3`)
    await r.tag({ recipe: GATED })
    expect(r.state.saved).toEqual({
      failed: `the checks step stopped: v1.4.3 exists on origin at ${r.branch}, not at ${r.squash}`,
    })
    expect(r.checks()).toEqual([])
    // A pass that died during the checks fails on it as well.
    r.state.saved = {}
    await r.tag({ error: STARTED, attempts: 1 })
    expect(Object.keys(r.state.saved)).toEqual([`failed`])
  }))

Deno.test(`a merge commit that is not on origin's main fails the release and runs no check`, () =>
  withRig(async (r) => {
    await r.tag({ mergeCommit: r.branch, recipe: GATED })
    expect(r.state.saved).toEqual({
      failed: `the checks step stopped: ${r.branch} is not on origin's main`,
    })
    expect(r.checks()).toEqual([])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

// https://github.com/spy4x/issuemill/issues/2803
Deno.test(`a cold check timeout retries every check on the saved merge next pass before tagging`, () =>
  withRig(async (r) => {
    r.state.check = (argv) =>
      Promise.resolve(argv.includes(`private-names`) ? failed(124, `private output`) : ok())
    const why = `check 2 did not finish by its deadline`
    expect(await r.tag()).toEqual([`release of ${REPO} stopped at checks (attempt 1 of 3): ${why}`])
    expect(r.state.saved).toEqual({ error: `the checks step stopped: ${why}`, attempts: `1` })
    const first = r.checks()
    expect(first.length).toBe(2)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)

    await git(r.main, `commit`, `--allow-empty`, `-m`, `later change`)
    await git(r.main, `push`, r.bare, `main`)
    r.state.check = () => Promise.resolve(ok())
    await r.tag({ attempts: Number(r.state.saved.attempts), error: r.state.saved.error })
    expect(r.checks()).toEqual([...first, ...first])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
    expect(r.state.saved).toEqual({ tagged: `v1.4.3` })
  }))

for (const deadline of [137, `outer deadline`]) {
  Deno.test(`a check stopped by ${deadline} leaves one attempt for the next pass`, () =>
    withRig(async (r) => {
      const timeout = AbortSignal.timeout.bind(AbortSignal)
      using _ = stub(
        AbortSignal,
        `timeout`,
        (ms: number) => deadline !== 137 && ms === 610_000 ? AbortSignal.abort() : timeout(ms),
      )
      r.state.check = () => Promise.resolve(failed(137))
      await r.tag({ attempts: 1 })
      expect(r.state.saved).toEqual({
        error: `the checks step stopped: check 1 did not finish by its deadline`,
        attempts: `2`,
      })
      expect(r.checks().length).toBe(deadline === 137 ? 1 : 0)
      expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    }))
}

Deno.test(`a check timeout on the last attempt fails without a tag`, () =>
  withRig(async (r) => {
    r.state.check = () => Promise.resolve(failed(124))
    await r.tag({ attempts: MAX_ATTEMPTS - 1 })
    expect(r.state.saved.failed).toBe(
      `the checks step stopped: check 1 did not finish by its deadline`,
    )
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

for (const failure of [`nonzero exit`, `runner error`]) {
  Deno.test(`a check's ${failure} fails immediately without exposing its command or output`, () =>
    withRig(async (r) => {
      r.state.check = (argv) => {
        if (!argv.includes(`private-names`)) return Promise.resolve(ok())
        const message = `private output: did not finish by its deadline`
        if (failure === `runner error`) throw new Error(message)
        return Promise.resolve(failed(1, message))
      }
      expect(await r.tag()).toEqual([`release of ${REPO} failed at checks: check 2 failed`])
      expect(r.state.saved.failed).toBe(`the checks step stopped: check 2 failed`)
      expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
      expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
    }))
}

Deno.test(`a recipe with no checks tags the saved merge`, () =>
  withRig(async (r) => {
    await r.tag({ recipe: { ...RECIPE, checks: [] } })
    expect(r.checks()).toEqual([])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBe(r.squash)
  }))

Deno.test(`a lost start save or a stop during retried checks prevents the push`, () =>
  withRig(async (r) => {
    r.state.lost = `error`
    expect(await r.tag({ attempts: 1 })).toEqual([`${NAME} left checks meanwhile`])
    expect(r.checks()).toEqual([])
    r.state.lost = ``
    r.state.check = () => {
      r.state.stopped = `broken CI`
      return Promise.resolve(ok())
    }
    expect(await r.tag({ attempts: 1 })).toEqual([`${NAME} held: broken CI`])
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

Deno.test(`a tag push origin refuses counts the started checks as the one attempt and stays at checks`, () =>
  withRig(async (r) => {
    const hook = join(r.bare, `hooks`, `pre-receive`)
    await Deno.writeTextFile(hook, `#!/bin/sh\necho refused by policy >&2\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    const lines = await r.tag()
    expect(lines[0]).toMatch(
      /^release of \S+ stopped at checks \(attempt 1 of 3\): pushing the tag/,
    )
    expect(Object.keys(r.state.saved)).toEqual([`error`, `attempts`])
    expect(r.state.saved.error).toMatch(/^the checks step stopped: pushing the tag failed: /)
    expect(r.state.saved.attempts).toBe(`1`)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    // On the third start, the same refusal fails the release.
    r.state.saved = {}
    await r.tag({ attempts: MAX_ATTEMPTS - 1 })
    expect(r.state.saved.failed).toMatch(/^the checks step stopped: pushing the tag failed: /)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`a failing pre-push hook stops the release tag's push`, () =>
  withRig(async (r) => {
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    await r.tag()
    expect(r.state.saved.error).toMatch(/^the checks step stopped: pushing the tag failed: /)
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
  }))

Deno.test(`a fetch that fails before the checks start is retried, and the third one fails the release`, () =>
  withRig(async (r) => {
    r.state.broken = `fetch`
    const why = `fetching main failed: fatal: fetch broke`
    expect(await r.tag()).toEqual([`release of ${REPO} stopped at checks (attempt 1 of 3): ${why}`])
    expect(r.state.saved).toEqual({ error: `the checks step stopped: ${why}`, attempts: `1` })
    r.state.saved = {}
    expect(await r.tag({ attempts: MAX_ATTEMPTS - 1 })).toEqual([
      `release of ${REPO} failed at checks: ${why}`,
    ])
    expect(r.checks()).toEqual([])
  }))

Deno.test(`unreadable tags on origin are a line and a wait, which fails the release after 2 hours`, () =>
  withRig(async (r) => {
    await git(r.main, `remote`, `set-url`, `origin`, join(r.home, `missing.git`))
    expect(await r.tag()).toEqual([`${NAME}: could not read its tags on origin`])
    expect(r.state.saved).toEqual({ clock: `` })
    expect(r.checks()).toEqual([])
    r.state.saved = {}
    expect(await r.tag({ since: before(PENDING_MS) })).toEqual([
      `release of ${REPO} failed at checks: could not read its tags on origin after 2 hours`,
    ])
  }))

Deno.test(`a malformed merge commit, version, tag or repository fails the release before any command`, () =>
  withRig(async (r) => {
    const cases: [Partial<MergingRelease>, string][] = [
      [{ mergeCommit: null }, `the saved merge commit is no commit id`],
      [{ mergeCommit: `--upload-pack=x` }, `the saved merge commit is no commit id`],
      [{ version: null }, `the saved version is no x.y.z`],
      [{ recipe: { ...RECIPE, tag: `x..{version}` } }, `x..1.4.3 is no tag name`],
      [{ repo: `acme/..` }, `acme/.. is no owner/repo`],
    ]
    for (const [over, why] of cases) {
      await r.tag(over)
      expect(r.state.saved).toEqual({ failed: `the checks step stopped: ${why}` })
      r.state.saved = {}
    }
    expect(r.state.log.filter((line) => !line.startsWith(`save`))).toEqual([])
  }))

// --- bump-pr → checks, a followed bump PR on another branch ---

/** {@link view} of a bump PR a session opened on its own branch, since pushed to. */
const followed = (over: Record<string, unknown> = {}) =>
  view({ headRefName: `chore/release-1-4-3`, headRefOid: OTHER, ...over })

/** What the followed PR's head holds: exactly what the rig's bump writes. */
const PURE = { "CHANGELOG.md": `1.4.3\n` }
/** {@link PURE} with a source file the bump does not make. */
const EXTRA = { ...PURE, "src.ts": `export {}\n` }

/** A comment holding the review marker for `commit`, by `login`. */
const passed = (commit: string, login = `acme`) => ({
  author: { login },
  body: `<!-- agent -->\n<!-- gate-passed ${commit} -->`,
})

/** The line of a followed PR neither proof clears at `head`. */
const unproven = (head: string) =>
  `${NAME} waits: ${PR} changes more than the version bump and has no review marker on ${head}`

Deno.test(`a followed bump PR whose head moved is merged once it is exactly the version bump`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(PURE)
    r.gh.bumpViews.set(PR, followed({ headRefOid: head }))
    r.gh.squashes.set(PR, r.squash)
    expect(await r.merge()).toEqual([`${NAME}: merged ${PR} as ${r.squash}`])
    expect(r.merges()[0].slice(-2)).toEqual([`--match-head-commit`, head])
    expect(r.state.saved).toEqual({ merged: r.squash })
    expect(r.bumps().length).toBe(1)
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`a followed bump PR with the review marker on its head merges without running the bump`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(EXTRA)
    r.gh.bumpViews.set(PR, followed({ headRefOid: head, comments: [passed(head)] }))
    r.gh.squashes.set(PR, r.squash)
    expect(await r.merge()).toEqual([`${NAME}: merged ${PR} as ${r.squash}`])
    expect(r.bumps()).toEqual([])
  }))

Deno.test(`a followed bump PR cut before main moved on is compared with the bump of its merge base`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(PURE)
    await Deno.writeTextFile(join(r.main, `later.ts`), `export {}\n`)
    await git(r.main, `add`, `.`)
    await git(r.main, `commit`, `-q`, `-m`, `later`)
    await git(r.main, `push`, `-q`, r.bare, `main`)
    r.gh.bumpViews.set(PR, followed({ headRefOid: head }))
    r.gh.squashes.set(PR, r.squash)
    expect(await r.merge()).toEqual([`${NAME}: merged ${PR} as ${r.squash}`])
  }))

Deno.test(`an unreviewed followed bump PR with an extra change waits, compares each head once and fails after 24 hours`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(EXTRA)
    r.gh.bumpViews.set(PR, followed({ headRefOid: head }))
    expect(await r.merge()).toEqual([unproven(head)])
    expect(await r.merge()).toEqual([unproven(head)])
    expect(r.bumps().length).toBe(1)
    const next = await r.pushPr({ ...EXTRA, "other.ts": `export {}\n` })
    r.gh.bumpViews.set(PR, followed({ headRefOid: next }))
    expect(await r.merge({ since: before(QUEUE_MS - 1) })).toEqual([unproven(next)])
    expect(r.bumps().length).toBe(2)
    await r.merge({ since: before(QUEUE_MS) })
    expect(r.state.saved.failed).toBe(
      `the bump-pr step stopped: ${unproven(next).replace(`${NAME} waits: `, ``)} after 24 hours`,
    )
    expect(r.merges()).toEqual([])
    expect(await r.leftovers()).toEqual(NO_LEFTOVERS)
  }))

Deno.test(`a review marker on an older commit does not merge a newer commit with a source change`, () =>
  withRig(async (r) => {
    const old = await r.pushPr(PURE)
    const head = await r.pushPr(EXTRA)
    r.gh.bumpViews.set(PR, followed({ headRefOid: head, comments: [passed(old)] }))
    expect(await r.merge()).toEqual([unproven(head)])
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR with no comments, or a marker from another account, is not merged`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(EXTRA)
    for (const comments of [null, [passed(head, `mallory`)]]) {
      r.gh.bumpViews.set(PR, followed({ headRefOid: head, comments }))
      expect(await r.merge()).toEqual([unproven(head)])
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR whose comparison cannot finish is a retry, unmerged, and compared again`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(PURE)
    r.gh.squashes.set(PR, r.squash)
    const bump = r.state.bump
    r.state.bump = () => Promise.resolve(failed(1, `boom`))
    // A failed bump, then a view whose head is not what origin holds for the PR.
    const cases = [[head, `running the bump failed: boom`], [OTHER, `is not at ${OTHER}`]]
    for (const [at, why] of cases) {
      r.state.saved = {}
      r.gh.bumpViews.set(PR, followed({ headRefOid: at }))
      await r.merge()
      expect(r.state.saved.error).toContain(why)
      expect(r.state.saved.attempts).toBe(`1`)
    }
    expect(r.merges()).toEqual([])
    r.state.bump = bump
    r.gh.bumpViews.set(PR, followed({ headRefOid: head }))
    expect(await r.merge()).toEqual([`${NAME}: merged ${PR} as ${r.squash}`])
  }))

Deno.test(`a followed bump PR stopped or changed while its diff was compared is not merged`, () =>
  withRig(async (r) => {
    const head = await r.pushPr(PURE)
    const bump = r.state.bump
    const changed = `${NAME} waits: ${PR} changed or could not be read while its diff was compared`
    const set = (over: Record<string, unknown>) => () =>
      r.gh.bumpViews.set(PR, followed({ headRefOid: head, ...over }))
    const cases: [() => unknown, string][] = [
      [() => r.state.stopped = `broken CI`, `${NAME} held: broken CI`],
      [set({ state: `CLOSED` }), changed],
      [set({ title: `chore: release 1.5.0` }), changed],
      [set({ baseRefName: `maintenance` }), changed],
      [set({ headRefOid: OTHER }), changed],
      [set({ isDraft: true }), changed],
      [() => r.gh.bumpViews.delete(PR), changed],
    ]
    for (const [change, line] of cases) {
      r.state.stopped = null
      set({})()
      r.state.bump = (dir, version) => {
        change()
        return bump(dir, version)
      }
      expect(await r.merge()).toEqual([line])
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR merged at another head is adopted with its squash commit`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, followed({ state: `MERGED`, mergeCommit: { oid: r.squash } }))
    expect(await r.merge()).toEqual([`${NAME}: adopted the merge of ${PR} as ${r.squash}`])
    expect(r.state.saved).toEqual({ merged: r.squash })
  }))

Deno.test(`a followed bump PR still [WIP] or a draft waits, 24 hours at most`, () =>
  withRig(async (r) => {
    const cases = [
      [{ title: `[WIP] chore: release 1.4.3` }, `the title of ${PR} starts with [WIP]`],
      [{ isDraft: true }, `${PR} is a draft`],
    ] as const
    for (const [over, why] of cases) {
      r.gh.bumpViews.set(PR, followed(over))
      r.state.saved = {}
      expect(await r.merge({ since: before(PENDING_MS + 3_600_000) })).toEqual([
        `${NAME} waits: ${why}`,
      ])
      expect(r.state.saved).toEqual({})
      await r.merge({ since: before(QUEUE_MS) })
      expect(r.state.saved).toEqual({
        failed: `the bump-pr step stopped: ${why} after 24 hours`,
      })
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR GitHub holds for a settled reason still waits 24 hours`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, followed({ mergeable: `CONFLICTING` }))
    await r.merge({ since: before(PENDING_MS) })
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR retitled to another version fails the release, open or merged`, () =>
  withRig(async (r) => {
    for (const state of [`OPEN`, `MERGED`]) {
      r.state.saved = {}
      r.gh.bumpViews.set(
        PR,
        followed({ state, title: `chore: release 1.5.0`, mergeCommit: { oid: r.squash } }),
      )
      await r.merge()
      expect(r.state.saved).toEqual({
        failed: `the bump-pr step stopped: the title of ${PR} is no longer chore: release 1.4.3`,
      })
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR moved to a target other than main fails the release, open or merged`, () =>
  withRig(async (r) => {
    for (const state of [`OPEN`, `MERGED`]) {
      r.state.saved = {}
      r.gh.bumpViews.set(
        PR,
        followed({ state, baseRefName: `maintenance`, mergeCommit: { oid: r.squash } }),
      )
      await r.merge()
      expect(r.state.saved).toEqual({
        failed: `the bump-pr step stopped: ${PR} no longer targets main`,
      })
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR that is closed, an outsider's or red fails the release`, () =>
  withRig(async (r) => {
    const cases = [
      [{ state: `CLOSED` }, `${PR} was closed unmerged`],
      [{ author: { login: `mallory` } }, `the author of ${PR} is not acme`],
      [
        { statusCheckRollup: [{ name: `ci`, conclusion: `FAILURE` }] },
        `red checks on ${PR}: 1 check(s)`,
      ],
    ] as const
    for (const [over, why] of cases) {
      r.state.saved = {}
      r.gh.bumpViews.set(PR, followed(over))
      await r.merge()
      expect(r.state.saved).toEqual({ failed: `the bump-pr step stopped: ${why}` })
    }
    expect(r.merges()).toEqual([])
  }))

Deno.test(`a followed bump PR is held while the project's merging on green is off`, () =>
  withRig(async (r) => {
    r.gh.bumpViews.set(PR, followed())
    expect(await r.merge({ checks: NO_RULE })).toEqual([`${NAME}: ${PR} held: ${MERGING_OFF}`])
    expect(r.state.saved).toEqual({})
    expect(r.merges()).toEqual([])
  }))

/** A recipe released in batches. */
const BATCHED = { ...RECIPE, batch: { everyHours: 3, ignore: [`infra`] } }

/** Tags origin's first commit `v1.4.2`, then lands a commit titled `subject` on origin's main. */
async function landSinceTag(r: Rig, subject: string): Promise<string> {
  const first = await git(r.main, `rev-list`, `--max-parents=0`, `main`)
  await git(r.main, `push`, `-q`, `origin`, `${first}:refs/tags/v1.4.2`)
  await Deno.writeTextFile(join(r.main, `feature.txt`), `${subject}\n`)
  await git(r.main, `add`, `.`)
  await git(r.main, `commit`, `-q`, `-m`, subject)
  await git(r.main, `push`, `-q`, r.bare, `main`)
  return await git(r.main, `rev-parse`, `HEAD`)
}

const onBranch = (r: Rig) => git(r.bare, `rev-parse`, `-q`, `--verify`, `release/v1.4.3`)

Deno.test(`a batched bump that needs a higher version loses its branch and is queued again`, () =>
  withRig(async (r) => {
    await landSinceTag(r, `feat: a panel (#8)`)
    r.gh.bumpViews.set(PR, view({ headRefOid: r.branch }))
    const lines = await r.merge({ recipe: BATCHED, head: r.branch })
    expect(r.merges()).toEqual([])
    expect(r.state.saved).toEqual({ recut: `` })
    expect(await onBranch(r).catch(() => null)).toBeNull()
    expect(lines.join()).toContain(`queued it again`)
  }))

Deno.test(`a batched bump PR whose branch moved is not queued again`, () =>
  withRig(async (r) => {
    await landSinceTag(r, `feat: a panel (#8)`)
    r.gh.bumpViews.set(PR, view())
    await r.merge({ recipe: BATCHED })
    expect(r.state.saved).toEqual({ clock: `` })
    expect(await onBranch(r)).toBe(r.branch)
  }))

Deno.test(`a followed PR, a checks row and a recipe without batch are never recut`, () =>
  withRig(async (r) => {
    await landSinceTag(r, `feat: a panel (#8)`)
    r.gh.bumpViews.set(PR, view({ headRefOid: r.branch, headRefName: `lead/branch` }))
    await r.merge({ recipe: BATCHED, head: r.branch })
    expect(r.state.saved.recut).toBeUndefined()
    r.gh.bumpViews.set(PR, view({ headRefOid: r.branch }))
    await r.merge({ head: r.branch })
    await r.tag({ recipe: BATCHED, mergeCommit: await git(r.main, `rev-parse`, `main`) })
    expect(r.state.saved.recut).toBeUndefined()
    expect(await onBranch(r)).toBe(r.branch)
  }))

Deno.test(`a batched squash holding a higher change is not tagged`, () =>
  withRig(async (r) => {
    const squash = await landSinceTag(r, `feat!: drop a prop (#8)`)
    r.gh.compares.set(`${REPO}:${squash}...${FIX}`, `behind`)
    const lines = await r.tag({ recipe: BATCHED, mergeCommit: squash })
    expect(await r.tagOnOrigin(`v1.4.3`)).toBeNull()
    expect(r.state.saved.tagged).toBeUndefined()
    expect(lines.join()).toContain(`need a major release`)
  }))
