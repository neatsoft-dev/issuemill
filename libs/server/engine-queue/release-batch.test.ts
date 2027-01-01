import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { batchGate, commitLevel, parseCommits, readBatch, RELEASE_TITLE } from "./release-batch.ts"
import type { Recipe } from "./recipe.ts"

/**
 * What a batched release reads (`release-batch.ts`): the parsing and the gate, and the log reader
 * on real git in a temporary home with a bare `origin`. Needs `--allow-read --allow-write
 * --allow-run=git,timeout` (`infra/scripts/test.ts`).
 */

Deno.test(`a commit's level comes from its first line and its footer`, () => {
  const cases: [string, ReturnType<typeof commitLevel>][] = [
    [`feat: a`, `minor`],
    [`feat(ui): a (#2)`, `minor`],
    [`fix(ci): a`, `patch`],
    [`perf: a`, `patch`],
    [`chore!: a`, `major`],
    [`refactor(api)!: a`, `major`],
    [`docs: a\n\nBREAKING CHANGE: x`, `major`],
    [`fix: a\n\nBREAKING-CHANGE: x`, `major`],
    [`chore: a`, null],
    [`chore: release 1.2.3`, null],
    [`docs: a\n\nnot a BREAKING CHANGE: x`, null],
    [`merge\n\nfeat: a`, null],
    [`--upload-pack=x feat: a`, null],
  ]
  for (const [message, level] of cases) {
    expect([message, commitLevel(message)]).toEqual([message, level])
  }
})

Deno.test(`a commit's PR number is the one that ends its first line`, () => {
  const out = [`a\nfeat: x (#1) y\n`, `b\nfix: z (#1) (#23)\n\nbody (#4)\n`, `c\nchore: q (#5)\n`]
    .join(`\0`)
  expect(parseCommits(out)).toEqual([
    { sha: `a`, pr: null, level: `minor` },
    { sha: `b`, pr: 23, level: `patch` },
  ])
})

Deno.test(`the gate waits for another release, then follows its own, then waits for the time`, () => {
  const taggedAt = new Date(`2027-01-01T00:00:00Z`)
  const read = { taggedAt, level: `patch` as const, commits: [], untagged: false }
  const pull = (title: string) => ({ number: 7, title, headRefName: `x`, headRefOid: `y` })
  const early = new Date(`2027-01-01T02:59:00Z`)
  const late = new Date(`2027-01-01T03:00:00Z`)
  const gate = (open: string[], now: Date, untagged = false) =>
    batchGate(open.map(pull), { ...read, untagged }, 3, `1.4.3`, now)
  expect(gate([], early)).toEqual({ wait: `its batch opens at 2027-01-01T03:00:00.000Z` })
  expect(gate([], late)).toEqual({ follow: false })
  expect(gate([`[WIP] chore: release 1.4.3`], early)).toEqual({ follow: true })
  expect(gate([`chore: release 1.5.0`], late)).toEqual({
    wait: `#7 already releases another version`,
  })
  expect(gate([`chore: release 1.4.3`], late, true)).toEqual({
    wait: `main holds a release commit with no tag`,
  })
  expect(RELEASE_TITLE.test(`[WIP] chore: release 1.2.3`)).toBe(true)
  expect(RELEASE_TITLE.test(`chore: release 1.2.3 notes`)).toBe(false)
})

const REPO = `acme/preact-components`
const RECIPE: Recipe = {
  bump: [`true`],
  checks: [],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
  batch: { everyHours: 3, ignore: [`infra`, `deno.lock`, `a b`, `*`, `-x`, `:y`] },
}

const run = (argv: string[], { signal }: { signal: AbortSignal }) => runCommand(argv, { signal })

/** A main checkout of {@link REPO} under a temporary home with a bare `origin`. */
async function rig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `preact-components`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  const git = async (...args: string[]) => {
    const out = await runCommand([
      ...[`git`, `-C`, main, `-c`, `user.name=Test`, `-c`, `user.email=test@example.com`],
      ...[`-c`, `commit.gpgsign=false`, `-c`, `tag.gpgsign=false`, ...args],
    ])
    if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
    return out.stdout.trim()
  }
  const commit = async (message: string, file: string) => {
    await Deno.mkdir(join(main, file, `..`), { recursive: true })
    await Deno.writeTextFile(join(main, file), `${message}\n`, { append: true })
    await git(`--literal-pathspecs`, `add`, `--`, file)
    await git(`commit`, `-q`, `-m`, message)
    return await git(`rev-parse`, `HEAD`)
  }
  await runCommand([`git`, `init`, `-q`, `--bare`, `-b`, `main`, bare])
  await git(`init`, `-q`, `-b`, `main`)
  await git(`remote`, `add`, `origin`, bare)
  await commit(`chore: first`, `src/a`)
  const push = () => git(`push`, `-q`, `--tags`, `origin`, `main`)
  return { home, git, commit, push }
}

Deno.test(`the reader takes the commits since the last tag, outside the ignored paths`, async () => {
  const t = await rig()
  try {
    await t.git(`tag`, `v1.0.0`)
    await t.commit(`feat: before the last tag`, `src/a`)
    await t.git(`tag`, `-a`, `v1.0.1`, `-m`, `v1.0.1`)
    const fix = await t.commit(`fix: kept (#3)`, `src/a`)
    for (const file of [`infra/x`, `deno.lock`, `a b/x`, `*/x`, `-x/x`, `:y/x`]) {
      await t.commit(`feat!: only ignored`, file)
    }
    await t.push()
    expect(await readBatch(run, { repo: REPO, recipe: RECIPE }, `main`)).toMatchObject({
      level: `patch`,
      commits: [{ sha: fix, pr: 3, level: `patch` }],
      untagged: false,
    })
    // A bump may touch only ignored files, and its release commit still counts.
    const bump = await t.commit(`chore: release 1.0.2 (#9)`, `deno.lock`)
    const feat = await t.commit(`feat: later`, `src/b`)
    await t.push()
    const read = await readBatch(run, { repo: REPO, recipe: RECIPE }, `main`)
    expect([read?.level, read?.untagged]).toEqual([`minor`, true])
    expect(read?.commits.map((commit) => commit.sha)).toEqual([feat, fix])
    // To a commit, and below a version.
    expect((await readBatch(run, { repo: REPO, recipe: RECIPE }, bump))?.level).toBe(`patch`)
    const below = await readBatch(run, { repo: REPO, recipe: RECIPE }, `main`, `1.0.1`)
    expect(below?.commits.length).toBe(3)
    expect(await t.git(`for-each-ref`, `refs/ringmaster-next`)).toBe(``)
  } finally {
    await Deno.remove(t.home, { recursive: true })
  }
})

Deno.test(`the reader answers null with no tag and throws when a step fails`, async () => {
  const t = await rig()
  try {
    await t.push()
    expect(await readBatch(run, { repo: REPO, recipe: RECIPE }, `main`)).toBeNull()
    await t.git(`tag`, `v1.0.0`)
    await t.push()
    const missing = readBatch(run, { repo: REPO, recipe: RECIPE }, `0`.repeat(40))
    await expect(missing).rejects.toThrow(`reading the unreleased commits failed`)
    expect(await t.git(`for-each-ref`, `refs/ringmaster-next`)).toBe(``)
  } finally {
    await Deno.remove(t.home, { recursive: true })
  }
})
