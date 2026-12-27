import { setInstall } from "@server/engine-settings/install.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { runCommand } from "@spy4x/platform/server/run-command"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { RunStatus } from "@server/engine-runs/run.ts"
import type { StartInput } from "@server/engine-runs/lifecycle.ts"
import { ANSWER } from "@server/engine-runs/testing/sample.ts"
import { batchReview } from "./batch-review.ts"
import type { StarterDeps } from "./starter.ts"
import { batchGit, MergeUnconfirmed } from "./batch-git.ts"
import {
  batchCheckout,
  batchChecks,
  MAX_REVIEW_PATCH,
  prepareBatch,
  reviewPatch,
  sourceHold,
} from "./batch.ts"
import type { Exec } from "./github.ts"
import { runtimeScratchFiles, type ScratchPorts, stepsOf } from "./scratch-tree.ts"
import { fakeCi, pipelineUrl } from "./testing/fake-ci.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const checks = [{ name: `ci`, status: `COMPLETED`, conclusion: `SUCCESS` }]
const author = { login: `acme` }
const passed = (head: string) => ({ author, body: `<!-- agent -->\n<!-- gate-passed ${head} -->` })

/** A reviewed, green head behind main. */
function view(head: string) {
  return {
    title: `fix: change`,
    author,
    state: `OPEN`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `BEHIND`,
    headRefOid: head,
    headRefName: `fix/change`,
    baseRefName: `main`,
    isCrossRepository: false,
    comments: [passed(head)],
    statusCheckRollup: checks,
    closingIssuesReferences: [],
  }
}

Deno.test(`invalid projects, missing checks and unsafe or repeated PR numbers never reach git or gh`, async () => {
  let calls = 0
  const run: Exec = () => {
    calls++
    throw new Error(`unexpected command`)
  }
  for (
    const args of [
      [`../shop`, `ci`, `1`],
      [`shop`, ``, `1`],
      [`shop`, `ci`],
      [`shop`, `ci`, `-1`],
      [`shop`, `ci`, `1`, `1`],
      [`shop`, `ci`, `1:main`],
    ]
  ) await expect(prepareBatch(args, run)).rejects.toThrow()
  expect(calls).toBe(0)
})

/** Run real git against an isolated local origin. Only the GitHub API is faked. */
async function fixture(
  test: (r: {
    git: (...args: string[]) => Promise<string>
    commit: (name: string, path: string, content?: string) => Promise<string>
    batch: (...views: Record<string, unknown>[]) => ReturnType<typeof prepareBatch>
    sized: (limit: number, ...views: Record<string, unknown>[]) => ReturnType<typeof prepareBatch>
    patch: (base: string, head: string) => Promise<string>
    open: { number: number; headRefOid: string }[]
    retargets: Map<string, string>
    failing: Set<string>
    dir: string
    base: string
  }) => Promise<void>,
) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: home })
  try {
    const dir = `${home}/shop`
    await Deno.mkdir(dir)
    const git = async (...args: string[]) => {
      const out = await runCommand([`git`, `-C`, dir, ...args])
      if (!out.success) throw new Error(out.stderr)
      return out.stdout.trim()
    }
    await git(`init`, `-b`, `main`)
    await git(`config`, `user.name`, `Test`)
    await git(`config`, `user.email`, `test@example.com`)
    await git(`config`, `commit.gpgsign`, `false`)
    await git(`remote`, `add`, `origin`, `git@github.com:acme/shop.git`)
    await git(`config`, `url.${dir}.insteadOf`, `git@github.com:acme/shop.git`)
    await git(`commit`, `--allow-empty`, `-m`, `base`)
    const base = await git(`rev-parse`, `HEAD`)
    const commit = async (name: string, path: string, content = name) => {
      await git(`checkout`, `-b`, name, base)
      await Deno.writeTextFile(`${dir}/${path}`, content)
      await git(`add`, path)
      await git(`commit`, `-m`, name)
      await git(`checkout`, `main`)
      return await git(`rev-parse`, name)
    }
    const open: { number: number; headRefOid: string }[] = []
    const retargets = new Map<string, string>()
    const failing = new Set<string>()
    const prepare = (limit: number | undefined, views: Record<string, unknown>[]) => {
      const gh = fakeGh()
      gh.baseChanges = retargets
      gh.failing = failing
      const prs = views.map((view, i) => {
        gh.mergeViews.set(`acme/shop#${i + 1}`, view)
        return String(i + 1)
      })
      const heads = views.map(({ headRefOid }, i) => ({
        number: i + 1,
        headRefOid: typeof headRefOid === `string` && headRefOid.length === 40 ? headRefOid : base,
      }))
      return prepareBatch(
        [`shop`, `ci`, ...prs],
        (argv, opts) => {
          if (argv[0] !== `gh`) return runCommand(argv, opts)
          if (argv[1] === `pr` && argv[2] === `list`) {
            expect(argv).not.toContain(`--author`)
            const stdout = JSON.stringify([...heads, ...open])
            return Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
          }
          return gh.exec(argv, opts)
        },
        limit === undefined ? 1 : 2,
        undefined,
        limit,
      )
    }
    const batch = (...views: Record<string, unknown>[]) => prepare(undefined, views)
    // With a limit, the planner runs as the dispatcher does: two changes at least.
    const sized = (limit: number, ...views: Record<string, unknown>[]) => prepare(limit, views)
    const steps = stepsOf((argv, opts) => runCommand(argv, opts))
    const patch = (from: string, to: string) => reviewPatch(steps, dir, from, to)
    await test({ git, commit, batch, sized, patch, dir, base, open, retargets, failing })
  } finally {
    setInstall(TEST_INSTALL)
    await Deno.remove(home, { recursive: true })
  }
}

Deno.test(`a conflict holds only its PR, keeping both clean heads and the dirty checkout intact`, () =>
  fixture(async ({ git, commit, batch, dir, base }) => {
    const first = await commit(`first`, `a`)
    const conflict = await commit(`conflict`, `a`)
    const last = await commit(`last`, `b`)
    await Deno.writeTextFile(`${dir}/a`, `mine`)
    await git(`add`, `a`)
    const result = await batch(view(first), view(conflict), view(last))
    expect(result.base).toBe(base)
    expect(result.included).toEqual([{ pr: 1, head: first }, { pr: 3, head: last }])
    expect(result.held).toEqual([{ pr: 2, reason: `merge conflict` }])
    const branch = result.branch!
    expect(branch).toBe(`batch/${result.head}`)
    expect(await git(`rev-parse`, branch)).toBe(result.head)
    expect(await git(`rev-parse`, `${branch}^2`)).toBe(last)
    expect(await git(`rev-parse`, `${branch}^1^2`)).toBe(first)
    expect(await git(`rev-parse`, `${branch}^1^1`)).toBe(base)
    expect(await git(`show`, `${branch}:a`)).toBe(`first`)
    expect(await git(`show`, `${branch}:b`)).toBe(`last`)
    expect(await git(`symbolic-ref`, `HEAD`)).toBe(`refs/heads/main`)
    expect(await git(`status`, `--porcelain`)).toBe(`A  a`)
    expect(await git(`show`, `:a`)).toBe(`mine`)
    expect(await git(`rev-parse`, `main`, `first`, `conflict`, `last`))
      .toBe([base, first, conflict, last].join(`\n`))
  }))

Deno.test(`an unselected open ancestor blocks its descendant until both are included in order`, () =>
  fixture(async ({ git, commit, batch, open }) => {
    const ancestor = await commit(`parent`, `a`)
    await git(`checkout`, `-b`, `child`, ancestor)
    await git(`commit`, `--allow-empty`, `-m`, `stacked`)
    const child = await git(`rev-parse`, `HEAD`)
    open.push({ number: 7, headRefOid: ancestor })
    expect((await batch(view(child))).branch).toBeNull()
    open.pop()
    expect((await batch(view(ancestor), view(child))).included.map(({ pr }) => pr)).toEqual([1, 2])
    open.push({ number: 7, headRefOid: child })
    expect((await batch(view(child))).branch).toBeNull()
    open.push({ number: 7, headRefOid: ancestor })
    await expect(batch(view(ancestor))).rejects.toThrow(`open PRs`)
  }))

/** One new file of `length` characters per PR, `a` the first. */
async function changes(
  commit: (name: string, path: string, content?: string) => Promise<string>,
  lengths: number[],
) {
  const views: ReturnType<typeof view>[] = []
  for (const [i, length] of lengths.entries()) {
    const name = String.fromCharCode(97 + i)
    views.push(view(await commit(`pr-${name}`, name, name.repeat(length))))
  }
  return views
}

const tooLarge = (...prs: number[]) => prs.map((pr) => ({ pr, reason: `combined diff too large` }))

Deno.test(`#1871 automatic batches keep tests together ahead of smaller UI and mixed changes`, () =>
  fixture(async ({ git, commit, sized, batch, dir }) => {
    const ui = { ...view(await commit(`ui`, `page.tsx`)), title: `test: add coverage` }
    const large = view(await commit(`large`, `page.test.tsx`, `t`.repeat(500)))
    await Deno.mkdir(`${dir}/tests`)
    const small = view(await commit(`small`, `tests/fixture.json`))
    await git(`checkout`, `-b`, `mixed`)
    await Deno.writeTextFile(`${dir}/api.test.ts`, `test`)
    await Deno.writeTextFile(`${dir}/api.ts`, `change`)
    await git(`add`, `.`)
    await git(`commit`, `-m`, `mixed`)
    const mixed = view(await git(`rev-parse`, `HEAD`))
    await git(`checkout`, `main`)
    const sources = [ui, large, mixed, small]
    const plan = await sized(MAX_REVIEW_PATCH, ...sources)
    expect(plan.included.map(({ pr }) => pr)).toEqual([4, 2])
    expect((await batch(...sources)).included.map(({ pr }) => pr)).toEqual([1, 2, 3, 4])
  }))

Deno.test(`a rename from production into tests stays out even when main advanced`, () =>
  fixture(async ({ git, commit, sized, dir }) => {
    const old = view(await commit(`old`, `old.test.ts`))
    const fresh = view(await commit(`fresh`, `fresh.test.ts`, `x`.repeat(100)))
    await Deno.writeTextFile(`${dir}/app.ts`, `app`)
    await git(`add`, `app.ts`)
    await git(`commit`, `-m`, `advance main`)
    await git(`checkout`, `-b`, `rename`)
    await git(`mv`, `app.ts`, `app.test.ts`)
    await git(`commit`, `-m`, `rename`)
    const rename = view(await git(`rev-parse`, `HEAD`))
    await git(`checkout`, `main`)
    const plan = await sized(MAX_REVIEW_PATCH, rename, fresh, old)
    expect(plan.included.map(({ pr }) => pr)).toEqual([3, 2])
  }))

Deno.test(`when only one test change fits, ordinary changes follow it smallest first`, () =>
  fixture(async ({ commit, sized }) => {
    const large = view(await commit(`large`, `large.ts`, `a`.repeat(100)))
    const small = view(await commit(`small`, `b.ts`))
    const test = view(await commit(`test`, `a.test.ts`, `t`.repeat(300)))
    const over = view(await commit(`over`, `b.test.ts`, `t`.repeat(2000)))
    const plan = await sized(1500, large, over, small, test)
    expect(plan.included.map(({ pr }) => pr)).toEqual([4, 3, 1])
    expect(plan.held).toEqual(tooLarge(2))
  }))

Deno.test(`#2559 clean edits of one file stay separate while a third file joins`, () =>
  fixture(async ({ git, dir, sized, batch, commit }) => {
    const third = view(await commit(`other`, `a`))
    const middle = `line\n`.repeat(20)
    await Deno.writeTextFile(`${dir}/shared`, `start\n${middle}end\n`)
    await git(`add`, `shared`)
    await git(`commit`, `-m`, `on main`)
    const edits = []
    for (const text of [`one\n${middle}end\n`, `start\n${middle}second edit\n`]) {
      await Deno.writeTextFile(`${dir}/shared`, text)
      await git(`add`, `shared`)
      const tree = await git(`write-tree`)
      edits.push(view(await git(`commit-tree`, tree, `-p`, `main`, `-m`, `edit`)))
    }
    await git(`restore`, `--staged`, `--worktree`, `shared`)
    expect((await batch(...edits)).included.map(({ pr }) => pr)).toEqual([1, 2])
    const plan = await sized(MAX_REVIEW_PATCH, ...edits, third)
    expect(plan.included.map(({ pr }) => pr)).toEqual([1, 3])
    expect(plan.held).toEqual([{ pr: 2, reason: `overlapping paths` }])
    expect((await sized(MAX_REVIEW_PATCH, ...edits)).branch).toBeNull()
  }))

Deno.test(`#2559 a rename overlaps both the old and new path before smaller edits`, () =>
  fixture(async ({ git, dir, sized, commit }) => {
    const old = view(await commit(`old`, `a`, `change`))
    const fresh = view(await commit(`fresh`, `b`, `change`))
    const rename = await changed(git, dir, [`b`], `a`)
    const plan = await sized(MAX_REVIEW_PATCH, old, fresh, rename)
    expect(plan.included.map(({ pr }) => pr)).toEqual([3])
    expect(plan.held).toEqual([1, 2].map((pr) => ({ pr, reason: `overlapping paths` })))
    expect(plan.branch).toBeNull()
  }))

Deno.test(`#2559 rejected CI changes reserve neither path`, () =>
  fixture(async ({ git, dir, sized, commit }) => {
    const rejected = await changed(git, dir, [`.woodpecker.yml`, `a`, `b`])
    const plan = await sized(MAX_REVIEW_PATCH, rejected, ...await changes(commit, [5, 10]))
    expect(plan.included.map(({ pr }) => pr)).toEqual([2, 3])
    expect(plan.held).toEqual([{ pr: 1, reason: `cannot rule out CI changes` }])
  }))

Deno.test(`#2559 migrations, lockfiles and unreadable names stay individual`, () =>
  fixture(async ({ git, dir, sized, commit, batch }) => {
    const sources = [
      await changed(git, dir, [`db/migrations/add.sql`, `api.ts`]),
      await changed(git, dir, [`migrations/rename.sql`]),
      await changed(git, dir, [`app/package-lock.json`]),
      await changed(git, dir, [`deno.lock`]),
      await changed(git, dir, [`�.ts`]),
      ...await changes(commit, [5, 10]),
    ]
    const plan = await sized(MAX_REVIEW_PATCH, ...sources)
    expect(plan.included.map(({ pr }) => pr)).toEqual([6, 7])
    expect(plan.held.map(({ pr }) => pr)).toEqual([1, 2, 3, 4, 5])
    expect(plan.held[4].reason).toBe(`unknown changed paths`)
    expect((await batch(...sources)).included.map(({ pr }) => pr)).toEqual([1, 2, 3, 4, 5, 6, 7])
  }))

Deno.test(`#1859 a binary change leaves both text changes in the automatic batch`, () =>
  fixture(async ({ git, commit, sized, batch, base }) => {
    const binary = view(await commit(`image`, `image.png`, `a\0b`))
    const text = await changes(commit, [300, 200])
    const result = await sized(MAX_REVIEW_PATCH, binary, ...text)
    expect(result.included.map(({ pr }) => pr)).toEqual([3, 2])
    expect(result.held).toEqual([{ pr: 1, reason: `unsupported diff` }])
    expect(await git(`diff`, `--name-only`, base, result.branch!)).toBe(`a\nb`)
    const manual = await batch(binary, ...text)
    expect(manual.included.map(({ pr }) => pr)).toEqual([1, 2, 3])
  }))

Deno.test(`a NUL beyond Git's binary probe leaves the two clean changes in the batch`, () =>
  fixture(async ({ commit, sized, patch, base }) => {
    const head = await commit(`late-nul`, `data`, `x`.repeat(8192) + `\0tail`)
    expect(await patch(base, head)).toContain(`\0tail`)
    const result = await sized(MAX_REVIEW_PATCH, view(head), ...await changes(commit, [100, 9000]))
    expect(result.included.map(({ pr }) => pr)).toEqual([2, 3])
    expect(result.held).toEqual([{ pr: 1, reason: `unsupported diff` }])
  }))

Deno.test(`empty, undecodable and submodule changes leave one text change to merge alone`, () =>
  fixture(async ({ git, commit, sized, base }) => {
    const empty = await git(`commit-tree`, `${base}^{tree}`, `-p`, base, `-m`, `empty`)
    const encoding = await commit(`encoding`, `text`, `�`)
    await git(`update-index`, `--add`, `--cacheinfo`, `160000,${base},module`)
    const module = await git(`commit-tree`, await git(`write-tree`), `-p`, base, `-m`, `module`)
    await git(`read-tree`, base)
    const text = await commit(`plain`, `plain`, `a`.repeat(500))
    const result = await sized(MAX_REVIEW_PATCH, ...[empty, encoding, module, text].map(view))
    expect(result.included).toEqual([{ pr: 4, head: text }])
    expect(result.held.map(({ pr }) => pr).sort()).toEqual([1, 2, 3])
    expect(result.branch).toBeNull()
  }))

Deno.test(`eight green PRs over the review limit form a batch whose combined patch fits it`, () =>
  fixture(async ({ git, commit, sized, patch, base }) => {
    const lengths = [29_000, 30_000, 59_000, 40_000, 40_000, 42_000, 40_000, 40_000]
    const result = await sized(MAX_REVIEW_PATCH, ...await changes(commit, lengths))
    expect(result.included.map(({ pr }) => pr)).toEqual([1, 2, 4])
    expect(result.held).toEqual(tooLarge(5, 7, 8, 6, 3))
    const combined = await patch(base, result.head!)
    expect(combined.length).toBeLessThanOrEqual(MAX_REVIEW_PATCH)
    expect((await git(`diff`, `--name-only`, base, result.branch!)).split(`\n`))
      .toEqual([`a`, `b`, `d`])
  }))

Deno.test(`one large change at the front does not keep the small ones out of the batch`, () =>
  fixture(async ({ commit, sized }) => {
    const result = await sized(
      MAX_REVIEW_PATCH,
      ...await changes(commit, [95_000, 3_000, 3_000, 3_000]),
    )
    expect(result.included.map(({ pr }) => pr)).toEqual([2, 3, 4])
    expect(result.held).toEqual(tooLarge(1))
  }))

Deno.test(`a combined patch of exactly the limit is included and one unit over is held`, () =>
  fixture(async ({ git, commit, sized, patch, base }) => {
    const views = await changes(commit, [100, 200])
    const tree = await git(`merge-tree`, `--write-tree`, `pr-a`, `pr-b`)
    const { length } = await patch(base, tree)
    const over = await sized(length - 1, ...views)
    expect(over.held).toEqual(tooLarge(2))
    expect(over.branch).toBeNull()
    const exact = await sized(length, ...views)
    expect(exact.included.map(({ pr }) => pr)).toEqual([1, 2])
    expect(exact.held).toEqual([])
  }))

Deno.test(`no branch is made when every PR is too large or only one fits`, () =>
  fixture(async ({ git, commit, sized }) => {
    const views = await changes(commit, [60_000, 60_000])
    const none = await sized(10, ...views)
    expect(none.included).toEqual([])
    expect(none.held).toEqual(tooLarge(1, 2))
    expect(none.branch).toBeNull()
    const one = await sized(MAX_REVIEW_PATCH, ...views)
    expect(one.included.map(({ pr }) => pr)).toEqual([1])
    expect(one.branch).toBeNull()
    expect(await git(`branch`, `--list`, `batch/*`)).toBe(``)
  }))

Deno.test(`a PR's size is its own change, not what main gained since it branched`, () =>
  fixture(async ({ git, commit, sized, dir }) => {
    const old = await commit(`old`, `a`, `a`.repeat(100))
    await Deno.writeTextFile(`${dir}/main`, `m`.repeat(5_000))
    await git(`add`, `main`)
    await git(`commit`, `-m`, `main grows`)
    await git(`checkout`, `-b`, `new`)
    await Deno.writeTextFile(`${dir}/b`, `b`.repeat(200))
    await git(`add`, `b`)
    await git(`commit`, `-m`, `new`)
    const fresh = await git(`rev-parse`, `HEAD`)
    await git(`checkout`, `main`)
    const result = await sized(MAX_REVIEW_PATCH, view(fresh), view(old))
    expect(result.included.map(({ pr }) => pr)).toEqual([2, 1])
  }))

Deno.test(`without a limit the requested order is kept and no patch is read`, () =>
  fixture(async ({ commit, batch }) => {
    const result = await batch(...await changes(commit, [120_000, 10]))
    expect(result.included.map(({ pr }) => pr)).toEqual([1, 2])
    expect(result.held).toEqual([])
  }))

Deno.test(`the dispatcher skips oversized and undecodable combined trees`, () =>
  fixture(async ({ commit, git, dir }) => {
    const gh = fakeGh()
    const views = await changes(commit, [99_000, 3_000, 4_000, 3_500])
    const undecodable = await git(`merge-tree`, `--write-tree`, `pr-b`, `pr-d`)
    views.forEach((row, i) => gh.mergeViews.set(`acme/shop#${i + 1}`, row))
    const heads = JSON.stringify(views.map((v, i) => ({ number: i + 1, ...v })))
    const exec: Exec = (argv, opts) => {
      const ok = (stdout: string) => Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
      if (argv.includes(`--no-textconv`) && argv.includes(undecodable)) {
        return ok(`diff --git a/d b/d\n+�\n`)
      }
      if (argv[0] !== `gh`) return runCommand(argv, opts)
      if (argv.includes(`.allow_merge_commit`)) return ok(`true`)
      if (argv.includes(`number,headRefOid`)) return ok(heads)
      return gh.exec(argv, opts)
    }
    const scratch = { home: dir, files: runtimeScratchFiles, run: exec }
    const plan = await batchGit(exec, scratch, fakeCi()).plan(`shop`, [`ci`], [1, 2, 3, 4])
    expect(plan!.included.map(({ pr }) => pr)).toEqual([2, 3])
  }))

Deno.test(`a diff that fails while sizing never puts its output in the error`, () =>
  fixture(async ({ commit, dir }) => {
    const views = await changes(commit, [3_000, 4_000])
    const gh = fakeGh()
    views.forEach((row, i) => gh.mergeViews.set(`acme/shop#${i + 1}`, row))
    const heads = JSON.stringify(views.map((v, i) => ({ number: i + 1, ...v })))
    const exec: Exec = (argv, opts) => {
      const ok = (stdout: string) => Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
      if (argv.includes(`--no-textconv`)) {
        return Promise.resolve({ success: false, stdout: `hunter2`, stderr: ``, code: 128 })
      }
      if (argv[0] !== `gh`) return runCommand(argv, opts)
      if (argv.includes(`.allow_merge_commit`)) return ok(`true`)
      if (argv.includes(`number,headRefOid`)) return ok(heads)
      return gh.exec(argv, opts)
    }
    const scratch = { home: dir, files: runtimeScratchFiles, run: exec }
    const error = await batchGit(exec, scratch, fakeCi()).plan(`shop`, [`ci`], [1, 2])
      .catch((error) => error)
    expect(error.message).toBe(`reading batch diff failed`)
  }))

Deno.test(`untrusted, stale, incomplete and failing PRs create no branch`, () =>
  fixture(async ({ git, commit, batch, dir }) => {
    const head = await commit(`first`, `a`)
    await Deno.mkdir(`${dir}/.github`)
    const workflow = await commit(`workflow`, `.github/change`)
    const ci = await commit(`ci`, `.woodpecker.yml`)
    const other = { login: `outsider` }
    const invalid = [
      { author: other },
      { isCrossRepository: true },
      { isDraft: true },
      { labels: [{ name: `manual` }] },
      { labels: [{ name: `needs-decision` }] },
      { state: `CLOSED` },
      { baseRefName: `other` },
      { title: `[WIP] edit` },
      { title: `[Batch] edit` },
      { mergeable: `CONFLICTING` },
      { mergeStateStatus: `UNKNOWN` },
      { headRefOid: `--help`, comments: [passed(`--help`)] },
      { comments: [] },
      { comments: [passed(`b`.repeat(40))] },
      { comments: [{ ...passed(head), author: other }] },
      { comments: Array(100).fill(passed(head)) },
      { statusCheckRollup: null },
      { statusCheckRollup: Array(100).fill(checks[0]) },
      { statusCheckRollup: [{ state: `SUCCESS`, context: `other` }] },
      { statusCheckRollup: [...checks, { context: `extra`, state: `FAILURE` }] },
      { statusCheckRollup: [...checks, { context: `ci/woodpecker/pr/wip`, state: `FAILURE` }] },
      { statusCheckRollup: [{ ...checks[0], status: `IN_PROGRESS` }] },
      { statusCheckRollup: [{ ...checks[0], conclusion: `SKIPPED` }] },
    ]
    const result = await batch(
      ...invalid.map((over) => ({ ...view(head), ...over })),
      view(workflow),
      view(ci),
      {},
    )
    expect(result.held.some(({ reason }) => reason.includes(`open PR`))).toBe(false)
    expect(result.held.map(({ pr }) => pr).toSorted((a, b) => a - b))
      .toEqual(Array.from({ length: invalid.length + 3 }, (_, i) => i + 1))
    expect(result.included).toEqual([])
    expect(result.branch).toBeNull()
    expect(await git(`branch`, `--list`, `batch/*`)).toBe(``)
  }))

Deno.test(`a source UNSTABLE only from a replaced Actions run is accepted`, async () => {
  setInstall(TEST_INSTALL)
  const statusCheckRollup = [[1, `CANCELLED`], [2, `SUCCESS`]].map(([run, conclusion]) => ({
    name: `ci`,
    workflowName: `CI`,
    status: `COMPLETED`,
    conclusion: String(conclusion),
    detailsUrl: `https://github.com/acme/shop/actions/runs/${run}/job/1`,
  }))
  const source = { ...view(`a`.repeat(40)), mergeStateStatus: `UNSTABLE`, statusCheckRollup }
  expect(await sourceHold(source, [`ci`])).toBeNull()
})

Deno.test(`required Woodpecker results must identify one trusted pipeline`, () => {
  const required = [`ci/woodpecker/pr/ci`, `ci/woodpecker/pr/ci-browser`]
  const check = (second: string) =>
    batchChecks({
      ...view(`a`.repeat(40)),
      statusCheckRollup: required.map((context, i) => ({
        context,
        state: `SUCCESS`,
        targetUrl: i ? second : `https://ci.example.com/repos/3/pipeline/20`,
      })),
    }, required)
  expect(check(`https://ci.example.com/repos/3/pipeline/20`)).toBeNull()
  expect(check(`https://ci.example.com/repos/3/pipeline/21`)).not.toBeNull()
  expect(check(`https://ci.example.com/repos/4/pipeline/20`)).not.toBeNull()
  expect(check(``)).not.toBeNull()
})

Deno.test(`a renamed repository must match its canonical GitHub origin and owner`, async () => {
  const gh = fakeGh()
  const old = `acme/old-shop`
  gh.renames.set(old, `acme/shop`)
  let origin = `git@github.com:acme/shop.git`
  const run: Exec = (argv, opts) => {
    if (argv[0] === `gh`) return gh.exec(argv, opts)
    const stdout = argv.includes(`config`) ? origin : `a`.repeat(40)
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  }
  expect((await batchCheckout(old, run)).base).toBe(`a`.repeat(40))
  gh.renames.set(old, `acme/unrelated`)
  await expect(batchCheckout(old, run)).rejects.toThrow()
  gh.renames.set(old, `other/shop`)
  origin = `git@github.com:other/shop.git`
  await expect(batchCheckout(old, run)).rejects.toThrow()
})

Deno.test(`#1857 a batch checkout refuses a default branch that changed or cannot be read`, async () => {
  const gh = fakeGh()
  const repo = `acme/shop`
  const run: Exec = (argv, opts) => {
    if (argv[0] === `gh`) return gh.exec(argv, opts)
    const stdout = argv.includes(`config`) ? `git@github.com:${repo}.git` : `a`.repeat(40)
    return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
  }
  expect((await batchCheckout(repo, run)).base).toBe(`a`.repeat(40))
  gh.defaultBranches.set(repo, `trunk`)
  await expect(batchCheckout(repo, run)).rejects.toThrow(`with default branch main`)
  gh.defaultBranches.delete(repo)
  gh.failing.add(`default-branch ${repo}`)
  await expect(batchCheckout(repo, run)).rejects.toThrow(`HTTP 502`)
})

Deno.test(`automatic batches recheck sources, main and all open heads before landing`, () =>
  fixture(async ({ git, commit, dir, base, open }) => {
    const first = await commit(`one`, `first`)
    const last = await commit(`two`, `last`)
    const third = await commit(`three`, `another`)
    const unrelated = await commit(`other`, `third`)
    const remote = `${dir}.git`
    await git(`clone`, `--bare`, dir, remote)
    await git(`config`, `--unset`, `url.${dir}.insteadOf`)
    await git(`config`, `url.${remote}.insteadOf`, `git@github.com:acme/shop.git`)
    const gh = fakeGh()
    const repo = `acme/shop`
    const failed = { context: `ci/woodpecker/pr/wip`, state: `FAILURE` }
    const source = {
      ...view(first),
      statusCheckRollup: [...checks, { ...failed, state: `SUCCESS` }],
    }
    gh.mergeViews.set(`${repo}#11`, source)
    gh.mergeViews.set(`${repo}#12`, view(last))
    open.push({ number: 11, headRefOid: first }, { number: 12, headRefOid: last })
    let enabled = false
    let accepts = false
    const writes: string[][] = []
    const pushes: string[] = []
    const scratch: ScratchPorts = {
      home: dir,
      files: runtimeScratchFiles,
      async run(argv, opts) {
        if (!argv.includes(`push`)) return await runCommand(argv, opts)
        expect(argv.slice(0, 5)).toEqual([`timeout`, `--kill-after=5s`, `900s`, `git`, `-C`])
        expect(argv[5]).not.toBe(dir)
        expect(argv).not.toContain(`--no-verify`)
        expect(argv.some((arg) => arg.startsWith(`--force-with-lease=refs/heads/batch/`))).toBe(
          true,
        )
        pushes.push(await git(`-C`, argv[5], `rev-parse`, `HEAD`))
        return await runCommand(argv.slice(3), opts)
      },
    }
    const ci = fakeCi()
    const exec: Exec = async (argv, opts) => {
      if (argv[0] !== `gh`) return await runCommand(argv, opts)
      const ok = (stdout: string) => ({ success: true, stdout, stderr: ``, code: 0 })
      if (argv.includes(`.allow_merge_commit`)) return ok(String(enabled))
      if (argv.includes(`PUT`)) {
        writes.push(argv)
        if (accepts) gh.mergeViews.set(`${repo}#1`, { ...original, state: `MERGED` })
        return ok(String(accepts))
      }
      if (argv.includes(`number,headRefOid`)) return ok(JSON.stringify(open))
      const result = await gh.exec(argv, opts)
      if (argv[1] === `pr` && [`create`, `comment`, `merge`, `close`].includes(argv[2])) {
        writes.push(argv)
        if (argv[2] === `create`) {
          const { title, body, head } = gh.createdPulls[0]
          const oid = await git(`--git-dir`, remote, `rev-parse`, head)
          open.push({ number: 1, headRefOid: oid })
          gh.branchPulls.set(`${repo}:${head}`, [
            { number: 1, headRefOid: oid, isCrossRepository: false, state: `OPEN` },
          ])
          gh.mergeViews.set(`${repo}#1`, {
            ...view(oid),
            title,
            body,
            headRefName: head,
            comments: [],
            mergeStateStatus: `CLEAN`,
          })
        }
        if (argv[2] === `comment`) {
          const pr = gh.mergeViews.get(`${repo}#1`) as ReturnType<typeof view>
          pr.comments.push({ author, body: argv[argv.indexOf(`--body`) + 1] })
        }
      }
      return result
    }
    const api = batchGit(exec, scratch, ci)
    const required = [`ci`]
    const plan = () => api.plan(`shop`, required, [11, 12])
    expect(await plan()).toBeNull()
    enabled = true
    expect(await api.plan(`shop`, [`ci,ci`], [11, 12])).toBeNull()
    gh.mergeViews.set(`${repo}#12`, { ...view(last), isDraft: true })
    expect(await plan()).toBeNull()
    expect(await git(`branch`, `--list`, `batch/*`)).toBe(``)
    gh.mergeViews.set(`${repo}#12`, view(last))
    gh.mergeViews.set(`${repo}#13`, view(third))
    open.push({ number: 13, headRefOid: third })
    const batch = (await api.plan(`shop`, required, [11, 12, 13]))!
    // Smallest change first: #12's shorter path makes the shorter patch.
    expect(batch.included).toEqual([
      { pr: 12, head: last },
      { pr: 11, head: first },
      { pr: 13, head: third },
    ])
    expect(await api.valid(batch, required)).toBe(true)
    expect(await api.valid(batch, [`missing`])).toBe(false)
    enabled = false
    expect(await api.valid(batch, required)).toBe(false)
    enabled = true
    await git(`--git-dir`, remote, `update-ref`, `refs/heads/main`, unrelated)
    expect(await api.valid(batch, required)).toBe(false)
    await expect(api.publish(batch)).rejects.toThrow(`Batch base moved`)
    await git(`--git-dir`, remote, `update-ref`, `refs/heads/main`, base)
    open.push({ number: 99, headRefOid: await git(`rev-parse`, `${batch.head}^1`) })
    expect(await api.valid(batch, required)).toBe(false)
    open.pop()
    gh.mergeViews.set(`${repo}#11`, { ...source, comments: [] })
    expect(await api.valid(batch, required)).toBe(false)
    gh.mergeViews.set(`${repo}#11`, source)
    expect(writes).toEqual([])
    const pr = await api.publish(batch)
    expect(await api.publish(batch)).toBe(pr)
    expect(writes.map((args) => args[2])).toEqual([`create`, `comment`])
    expect(gh.createdPulls[0].title).toMatch(/^\[Batch\]/)
    expect(gh.createdPulls[0].body).toMatch(/^<!-- agent -->/)
    expect(await api.valid(batch, required)).toBe(true)
    const ref = `${repo}#${pr}`
    const original = gh.mergeViews.get(ref) as ReturnType<typeof view>
    const status = (patch: Record<string, unknown>) => {
      gh.mergeViews.set(ref, { ...original, ...patch })
      return api.status(batch, pr, required)
    }
    expect(await status({ statusCheckRollup: [failed] })).toBe(`failed`)
    expect(await status({ statusCheckRollup: [...checks, failed] })).toBe(`failed`)
    expect(await status({ statusCheckRollup: [...checks, { ...failed, state: `ERROR` }] })).toBe(
      `failed`,
    )
    const error = { ...failed, state: `ERROR`, targetUrl: pipelineUrl(40) }
    const full = { context: `ci/woodpecker/pr/ci`, state: `SUCCESS` }
    ci.pipelines.set(`3/40`, {
      commit: batch.head,
      started: 0,
      status: `killed`,
      workflows: [{ name: `wip`, state: `killed`, children: [] }],
    })
    expect(
      await status({
        mergeStateStatus: `UNSTABLE`,
        statusCheckRollup: [...checks, full, error],
      }),
    ).toBe(`green`)
    expect(await api.status(batch, pr, [`ci`, `browser`])).toBe(`pending`)
    await expect(api.merge(batch, pr, [`ci`, `browser`])).rejects.toThrow(`not green`)
    for (const name of [`manual`, `needs-decision`]) {
      const labels = [{ name }]
      gh.mergeViews.set(`${repo}#11`, { ...source, labels })
      expect(await api.valid(batch, required, pr)).toBe(false)
      gh.mergeViews.set(`${repo}#11`, source)
      expect(await status({ labels, title: `Paused by owner` })).toBe(`held`)
      expect(await status({ labels })).toBe(`held`)
      await expect(api.merge(batch, pr, required)).rejects.toThrow(`not green`)
      expect(await status({ labels, comments: [] })).toBe(`held`)
      expect(await api.publish(batch)).toBe(pr)
      await api.cleanup(batch, null)
      expect(writes).toHaveLength(2)
      expect(await git(`rev-parse`, batch.branch)).toBe(batch.head)
      expect(await git(`ls-remote`, `origin`, `refs/heads/${batch.branch}`)).toContain(batch.head)
    }
    for (
      const patch of [
        { author: { login: `other` } },
        { isCrossRepository: true },
        { headRefName: `other` },
        { headRefOid: last },
        { baseRefName: `other` },
        { state: `CLOSED` },
        { isDraft: true },
        { comments: [] },
        { statusCheckRollup: [{ context: `ci`, state: `FAILURE` }] },
        { mergeable: `MERGEABLE`, mergeStateStatus: `BEHIND` },
        { mergeable: `MERGEABLE`, mergeStateStatus: `DIRTY` },
        { comments: [...original.comments, { author, body: `<!-- agent -->\nReview failed` }] },
      ]
    ) expect(await status(patch)).toBe(`failed`)
    await expect(api.publish(batch)).rejects.toThrow()
    expect(writes).toHaveLength(2)
    expect(await status({})).toBe(`green`)
    await git(`--git-dir`, remote, `update-ref`, `refs/heads/main`, unrelated)
    await expect(api.merge(batch, pr, required)).rejects.toThrow(`Batch base moved`)
    expect(writes).toHaveLength(2)
    await git(`--git-dir`, remote, `update-ref`, `refs/heads/main`, base)
    await expect(api.merge(batch, pr, required)).rejects.toThrow(`not confirmed`)
    expect(writes.at(-1)).toEqual([
      `gh`,
      `api`,
      `-X`,
      `PUT`,
      `repos/${repo}/pulls/${pr}/merge`,
      `-f`,
      `merge_method=merge`,
      `-f`,
      `sha=${batch.head}`,
      `--jq`,
      `.merged`,
    ])
    await expect(status({ state: `MERGED` })).rejects.toThrow(`not confirmed`)
    gh.compares.set(`${repo}:main...${batch.head}`, `behind`)
    expect(await status({ state: `MERGED` })).toBe(`merged`)
    await status({ author: { login: `other` } })
    await api.cleanup(batch, null)
    expect(await git(`rev-parse`, batch.branch)).toBe(batch.head)
    expect(await git(`ls-remote`, `origin`, `refs/heads/${batch.branch}`)).toContain(batch.head)
    await status({ state: `MERGED` })
    await git(`branch`, `-f`, batch.branch, first)
    await api.cleanup(batch, pr)
    expect(await git(`rev-parse`, batch.branch)).toBe(first)
    expect(await git(`ls-remote`, `origin`, `refs/heads/${batch.branch}`)).toBe(``)
    expect(writes).toHaveLength(3)
    expect(pushes).toEqual([batch.head, batch.head])
    // #2226: an owner label holds only an open batch PR.
    const ref2 = `refs/heads/${batch.branch}`
    const restore = async () => {
      await git(`branch`, `-f`, batch.branch, batch.head)
      await git(`push`, `origin`, `${batch.head}:${ref2}`)
    }
    for (const name of [`manual`, `needs-decision`]) {
      const labels = [{ name }]
      gh.compares.set(`${repo}:main...${batch.head}`, `ahead`)
      await restore()
      expect(await status({ labels, state: `CLOSED` })).toBe(`failed`)
      await api.cleanup(batch, pr)
      expect(await git(`ls-remote`, `origin`, ref2)).toBe(``)
      expect(await git(`branch`, `--list`, batch.branch)).toBe(``)
      await restore()
      await expect(status({ labels, state: `MERGED` })).rejects.toBeInstanceOf(MergeUnconfirmed)
      gh.compares.set(`${repo}:main...${batch.head}`, `behind`)
      expect(await status({ labels, state: `MERGED` })).toBe(`merged`)
      await api.cleanup(batch, pr)
      expect(await git(`ls-remote`, `origin`, ref2)).toBe(``)
    }
    expect(writes).toHaveLength(3)
    // GitHub's yes to the merge is not enough: main must contain the batch.
    accepts = true
    gh.compares.set(`${repo}:main...${batch.head}`, `ahead`)
    await status({})
    await expect(api.merge(batch, pr, required)).rejects.toBeInstanceOf(MergeUnconfirmed)
    gh.compares.set(`${repo}:main...${batch.head}`, `behind`)
    await status({})
    await api.merge(batch, pr, required)
    expect(writes).toHaveLength(5)
    expect(await git(`worktree`, `list`, `--porcelain`)).not.toContain(`detached`)
  }))

Deno.test(`#2201 a requested path is read from the commit, never the working copy or its disk`, async () => {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: home })
  try {
    const dir = `${home}/shop`
    await Deno.mkdir(dir)
    const git = async (...args: string[]) => {
      const out = await runCommand([`git`, `-C`, dir, ...args])
      if (!out.success) throw Error(out.stderr)
      return out.stdout.trim()
    }
    await Deno.writeTextFile(`${home}/secret`, `outside-secret`)
    await git(`init`, `-b`, `main`)
    await git(`config`, `user.name`, `Test`)
    await git(`config`, `user.email`, `test@example.com`)
    await git(`config`, `commit.gpgsign`, `false`)
    await Deno.writeTextFile(`${dir}/file`, `committed text`)
    await Deno.symlink(`../secret`, `${dir}/link`)
    await git(`add`, `file`, `link`)
    await git(`commit`, `-m`, `head`)
    const head = await git(`rev-parse`, `HEAD`)
    await Deno.writeTextFile(`${dir}/file`, `working copy text`)
    const base = `a`.repeat(40)

    /** The brief of the second round after the code reader asks for `path`, if one starts. */
    const secondBrief = async (path: string) => {
      const starts: StartInput[] = []
      const rows = new Map<string, postgres.Row>()
      const sql = Object.assign(
        (query: TemplateStringsArray, id: string) =>
          Promise.resolve(query.join(``).includes(`FROM runs WHERE id`) ? [rows.get(id)] : []),
        { begin: () => Promise.resolve(true) },
      ) as unknown as postgres.Sql
      const starter = {
        log: () => {},
        oldEngineState: () => Promise.resolve(`inactive`),
        deployRefusal: () => Promise.resolve(null),
        now: () => new Date(0),
        start(input: StartInput) {
          starts.push(input)
          rows.set(input.id!, { ...input, status: RunStatus.Running, started_at: new Date(0) })
          return Promise.resolve({ code: 0, body: { success: true } })
        },
      } as unknown as StarterDeps
      const review = (previous: string | null) =>
        batchReview(
          sql,
          starter,
          `shop`,
          base,
          head,
          previous,
          (argv, opts) =>
            argv.includes(`cat-file`) ? runCommand(argv, opts) : Promise.resolve({
              success: true,
              code: 0,
              stdout: argv.includes(`--name-only`)
                ? `file\0`
                : `diff --git a/file b/file\n@@ -1 +1 @@\n-old\n+new\n`,
              stderr: ``,
            }),
          () => Promise.resolve(true),
          [{ pr: 1, head }],
        ) as Promise<string>
      const ids = await review(null)
      const answer = (index: number, status: `done` | `failed`, summary: string) =>
        Object.assign(rows.get(starts[index].id!)!, {
          status: status === `done` ? RunStatus.Done : RunStatus.Failed,
          ended_at: new Date(0),
          result: { ...ANSWER, subtype: `success`, status, summary },
        })
      const request = JSON.stringify([{ pr: 1, path, finding: `its text` }])
      answer(0, `done`, `NO VISIBLE CHANGE ${base} ${head}`)
      const both = await review(ids)
      answer(1, `failed`, `NEED FILES ${base} ${head}\n${request}`)
      await review(both)
      return starts[2]?.brief
    }
    const brief = await secondBrief(`file`)
    expect(brief).toContain(`"file" at ${head}:\ncommitted text\n`)
    expect(brief).not.toContain(`working copy text`)
    expect(await secondBrief(`link`)).toContain(`"link" at ${head}:\n../secret\n`)
    for (const path of [`../secret`, `${home}/secret`, `file\0x`, `gone`]) {
      expect(await secondBrief(path)).toBeUndefined()
    }
  } finally {
    setInstall(TEST_INSTALL)
    await Deno.remove(home, { recursive: true })
  }
})

/** A PR head changing `paths`, or renaming `from` (already on main) to the only path. */
async function changed(
  git: (...args: string[]) => Promise<string>,
  dir: string,
  paths: string[],
  from?: string,
) {
  const write = async (path: string) => {
    const folder = path.slice(0, Math.max(0, path.lastIndexOf(`/`)))
    await Deno.mkdir(`${dir}/${folder}`, { recursive: true })
    await Deno.writeTextFile(`${dir}/${path}`, `change`)
    await git(`add`, path)
  }
  if (from) {
    await write(from)
    await git(`commit`, `-m`, `on main`)
  }
  await git(`checkout`, `-b`, `change-${paths[0].replaceAll(/\W/g, `-`)}`)
  if (from) await git(`mv`, from, paths[0])
  else for (const path of paths) await write(path)
  await git(`commit`, `-m`, `change`)
  const head = await git(`rev-parse`, `HEAD`)
  await git(`checkout`, `main`)
  return view(head)
}

const PATHS: { paths: string[]; held: boolean; from?: string }[] = [
  { paths: [`page.tsx`], held: true },
  { paths: [`page.jsx`], held: true },
  { paths: [`page.vue`], held: true },
  { paths: [`page.css`], held: true },
  { paths: [`page.scss`], held: true },
  { paths: [`page.tsx`, `api.ts`], held: true },
  { paths: [`page.ts`], from: `page.tsx`, held: true },
  { paths: [`latest/x.tsx`], held: true },
  { paths: [`api.ts`], held: false },
  { paths: [`page.test.tsx`], held: false },
  { paths: [`page.spec.tsx`], held: false },
  { paths: [`tests/x.tsx`], held: false },
  { paths: [`e2e/x.tsx`], held: false },
  { paths: [`ui/testing/x.tsx`], held: false },
  { paths: [`docs/x.css`], held: false },
]

for (const { paths, held, from } of PATHS) {
  const change = from ? `renaming ${from} to ${paths[0]}` : `changing ${paths.join(` and `)}`
  const verdict = held ? `stays out of` : `joins`
  Deno.test(`#2342 a PR ${change} ${verdict} an automatic batch`, () =>
    fixture(async ({ git, sized, dir }) => {
      const result = await sized(MAX_REVIEW_PATCH, await changed(git, dir, paths, from))
      expect(result.held).toEqual(held ? [{ pr: 1, reason: `visible change` }] : [])
      expect(result.included.map(({ pr }) => pr)).toEqual(held ? [] : [1])
    }))
}

Deno.test(`#2342 a requested batch without a limit keeps a visible PR`, () =>
  fixture(async ({ git, batch, dir }) => {
    const result = await batch(await changed(git, dir, [`page.tsx`]))
    expect(result.included.map(({ pr }) => pr)).toEqual([1])
    expect(result.held).toEqual([])
  }))

Deno.test(`#2342 two visible PRs and one other make no batch branch`, () =>
  fixture(async ({ git, sized, dir }) => {
    const views = [
      await changed(git, dir, [`page.tsx`]),
      await changed(git, dir, [`page.css`]),
      await changed(git, dir, [`api.ts`]),
    ]
    const result = await sized(MAX_REVIEW_PATCH, ...views)
    expect(result.branch).toBeNull()
    expect(result.included.map(({ pr }) => pr)).toEqual([3])
  }))

Deno.test(`#2259 a batch holds a source whose base changed after its gate, or cannot be read`, () =>
  fixture(async ({ commit, batch, retargets, failing }) => {
    const views = []
    for (const [name, at] of [[`older`, `2026-11-30`], [`newer`, `2026-12-02`], [`unread`, ``]]) {
      const source = view(await commit(name, name))
      const marker = { ...source.comments[0], createdAt: `2026-12-01T00:00:00Z` }
      views.push({ ...source, comments: [marker] })
      if (at) retargets.set(`acme/shop#${views.length}`, `${at}T00:00:00Z`)
    }
    failing.add(`pull-base acme/shop#3`)
    const result = await batch(...views)
    expect(result.included.map(({ pr }) => pr)).toEqual([1])
    expect(result.held).toEqual([
      { pr: 2, reason: `its base changed after its gate passed` },
      { pr: 3, reason: `could not read its base` },
    ])
  }))
