import { setInstall } from "@server/engine-settings/install.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { runCommand } from "@spy4x/platform/server/run-command"
import { expect } from "@std/expect"
import { prepareBatch } from "./batch.ts"
import type { Exec } from "./github.ts"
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
    commit: (name: string, path: string) => Promise<string>
    batch: (...views: Record<string, unknown>[]) => ReturnType<typeof prepareBatch>
    open: { number: number; headRefOid: string }[]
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
    const commit = async (name: string, path: string) => {
      await git(`checkout`, `-b`, name, base)
      await Deno.writeTextFile(`${dir}/${path}`, name)
      await git(`add`, path)
      await git(`commit`, `-m`, name)
      await git(`checkout`, `main`)
      return await git(`rev-parse`, name)
    }
    const open: { number: number; headRefOid: string }[] = []
    const batch = (...views: Record<string, unknown>[]) => {
      const gh = fakeGh()
      const prs = views.map((view, i) => {
        gh.mergeViews.set(`acme/shop#${i + 1}`, view)
        return String(i + 1)
      })
      const heads = views.map(({ headRefOid }, i) => ({
        number: i + 1,
        headRefOid: typeof headRefOid === `string` && headRefOid.length === 40 ? headRefOid : base,
      }))
      return prepareBatch([`shop`, `ci`, ...prs], (argv, opts) => {
        if (argv[0] !== `gh`) return runCommand(argv, opts)
        if (argv[1] === `pr` && argv[2] === `list`) {
          expect(argv).not.toContain(`--author`)
          const stdout = JSON.stringify([...heads, ...open])
          return Promise.resolve({ success: true, stdout, stderr: ``, code: 0 })
        }
        return gh.exec(argv, opts)
      })
    }
    await test({ git, commit, batch, dir, base, open })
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
