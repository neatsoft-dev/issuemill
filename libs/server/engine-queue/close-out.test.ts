/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { closeOut, IN_PROGRESS, mergedComment, prIssues } from "./close-out.ts"
import { type Exec, ghCli } from "./github.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

/**
 * The close-out after a merge (docs/engine-queue.md, "Merge on green"). `gh` is faked; git is real,
 * in a temporary home. Needs `--allow-read --allow-write --allow-run=git` (`infra/scripts/test.ts`).
 */

const PR = `spy4x/rostok#5`
const ISSUE = `spy4x/rostok#1`
const BRANCH = `feat/thing`

/** The options `git` needs for a commit on any machine. */
const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=t@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]

/** Runs real git in `dir`; its trimmed stdout, or a throw with its stderr. */
async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

/** A main checkout of `rostok` under a temporary home, as the dispatcher's host has it. */
async function rig() {
  const home = await Deno.makeTempDir()
  const main = join(home, `sync`, `code`, `rostok`)
  await Deno.mkdir(main, { recursive: true })
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `first`)
  const calls: string[][] = []
  const exec: Exec = (argv, options) => {
    calls.push(argv)
    return runCommand(argv, options)
  }
  return {
    home,
    main,
    calls,
    ports: { home, exec },
    /** A linked worktree on {@link BRANCH} with one commit of its own; its path and head. */
    async worktree() {
      const path = join(home, `sync`, `code`, `worktrees`, `rostok`, BRANCH)
      await git(main, `worktree`, `add`, `-q`, `-b`, BRANCH, path)
      await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `work`)
      return { path, head: await git(path, `rev-parse`, `HEAD`) }
    },
    /** Whether {@link BRANCH} is still a local branch. */
    hasBranch: async () =>
      (await runCommand([`git`, `-C`, main, `rev-parse`, `--verify`, `-q`, `refs/heads/${BRANCH}`]))
        .success,
  }
}

type Rig = Awaited<ReturnType<typeof rig>>

/** A test with a fresh {@link rig}, removed afterwards whatever the test did. */
function rigTest(name: string, body: (r: Rig) => Promise<void>) {
  Deno.test(name, async () => {
    const r = await rig()
    try {
      await body(r)
    } finally {
      await Deno.remove(r.home, { recursive: true })
    }
  })
}

const exists = (path: string) => Deno.stat(path).then(() => true, () => false)

/** A fake `gh` that knows {@link ISSUE} with `labels` and `comments`. */
function ghWith(labels: string[] = [], comments: string[] = []): FakeGh {
  const fake = fakeGh()
  const view = fake.view(issue(1, labels), `spy4x/rostok`)
  fake.views.set(ISSUE, { ...view, comments: comments.map((body) => ({ author: null, body })) })
  return fake
}

const issueWrites = (fake: FakeGh, verb: string) =>
  fake.calls.filter((argv) => argv[1] === `issue` && argv[2] === verb)

const merged = (head: string, issues = [ISSUE]) => ({ pr: PR, head, branch: BRANCH, issues })

// The issues of a PR.

Deno.test(`a PR's issues are its closing issues in its repository and the issue it was built for, once each`, () => {
  const closing = [
    { number: 1, repository: { name: `rostok`, owner: { login: `spy4x` } } },
    { number: 9, repository: { name: `seed`, owner: { login: `spy4x` } } },
  ]
  expect(prIssues(PR, closing, ISSUE)).toEqual([ISSUE])
  expect(prIssues(PR, closing, `spy4x/rostok#2`)).toEqual([ISSUE, `spy4x/rostok#2`])
  expect(prIssues(PR, null, `spy4x/seed#2`)).toEqual([])
  expect(prIssues(PR, [], PR)).toEqual([])
})

// The issues.

Deno.test(`an issue with in-progress loses the label and gets the merge comment`, async () => {
  const fake = ghWith([IN_PROGRESS, `p1`])
  const lines = await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
  expect(lines).toEqual([`removed ${IN_PROGRESS} from ${ISSUE}`, `commented the merge on ${ISSUE}`])
  expect(fake.views.get(ISSUE)?.labels).toEqual([{ name: `p1` }])
  expect(issueWrites(fake, `comment`)[0].at(-1)).toBe(
    `<!-- agent -->\nMerged https://github.com/spy4x/rostok/pull/5 after the checks passed; ` +
      `the engine did the close-out.`,
  )
})

Deno.test(`an issue that has the merge comment already gets no second one, on a rerun too`, async () => {
  const fake = ghWith([], [`older`, mergedComment(PR).replace(`\n`, `\r\n`) + `\n\nMore.`])
  expect(await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))).toEqual([])
  const fresh = ghWith()
  await closeOut(ghCli(fresh.exec), null, merged(`a`.repeat(40)))
  await closeOut(ghCli(fresh.exec), null, merged(`a`.repeat(40)))
  expect([issueWrites(fake, `comment`).length, issueWrites(fresh, `comment`).length]).toEqual([
    0,
    1,
  ])
})

Deno.test(`a merge comment for another PR does not count`, async () => {
  const fake = ghWith([], [mergedComment(`spy4x/rostok#4`)])
  await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
  expect(issueWrites(fake, `comment`).length).toBe(1)
})

Deno.test(`an issue without in-progress gets no label removal`, async () => {
  const fake = ghWith([`p1`])
  await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
  expect(issueWrites(fake, `edit`)).toEqual([])
})

Deno.test(`a refused label removal is a line, and the comment and the next issue still go`, async () => {
  const fake = ghWith([IN_PROGRESS])
  fake.refused.add(`label ${ISSUE}`)
  const lines = await closeOut(
    ghCli(fake.exec),
    null,
    merged(`a`.repeat(40), [`spy4x/rostok#8`, ISSUE]),
  )
  expect(lines[0]).toContain(`spy4x/rostok#8 not closed out: gh issue view failed`)
  expect(lines[1]).toContain(`${ISSUE} keeps ${IN_PROGRESS}: gh issue edit failed`)
  expect(lines[2]).toBe(`commented the merge on ${ISSUE}`)
})

Deno.test(`a refused comment is a line`, async () => {
  const fake = ghWith()
  fake.refused.add(`comment ${ISSUE}`)
  const lines = await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
  expect(lines).toEqual([
    `${ISSUE} got no merge comment: gh issue comment failed: GitHub refused the comment`,
  ])
})

// The checkout.

rigTest(
  `a clean worktree at the merged head is removed with its branch, then pruned`,
  async (r) => {
    const { path, head } = await r.worktree()
    const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))
    expect(lines).toEqual([`removed the worktree ${path}`, `deleted the branch ${BRANCH}`])
    expect([await exists(path), await r.hasBranch()]).toEqual([false, false])
    expect(r.calls.map((argv) => argv.slice(3).join(` `)).at(-1)).toBe(`worktree prune`)
  },
)

rigTest(`a worktree with an untracked file is kept with its branch`, async (r) => {
  const { path, head } = await r.worktree()
  await Deno.writeTextFile(join(path, `notes.txt`), `unsaved`)
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))
  expect(lines).toEqual([
    `kept the worktree ${path} and the branch ${BRANCH}: it has uncommitted or untracked files`,
  ])
  expect([await exists(path), await r.hasBranch()]).toEqual([true, true])
})

rigTest(`a worktree whose HEAD is not the merged head is kept with its branch`, async (r) => {
  const { path } = await r.worktree()
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(`b`.repeat(40), []))
  expect(lines).toEqual([
    `kept the worktree ${path} and the branch ${BRANCH}: its HEAD is not the merged head`,
  ])
  expect([await exists(path), await r.hasBranch()]).toEqual([true, true])
})

rigTest(`a branch checked out in the main checkout is kept`, async (r) => {
  await git(r.main, `checkout`, `-q`, `-b`, BRANCH)
  const head = await git(r.main, `rev-parse`, `HEAD`)
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))
  expect(lines).toEqual([`kept the branch ${BRANCH}: the main checkout has it checked out`])
  expect([await exists(r.main), await r.hasBranch()]).toEqual([true, true])
})

rigTest(`a local branch at the merged head with no worktree is deleted`, async (r) => {
  await git(r.main, `branch`, BRANCH)
  const head = await git(r.main, `rev-parse`, `HEAD`)
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))
  expect(lines).toEqual([`deleted the branch ${BRANCH}`])
  expect(await r.hasBranch()).toBe(false)
})

rigTest(`a local branch that moved past the merged head is kept`, async (r) => {
  const head = await git(r.main, `rev-parse`, `HEAD`)
  await git(r.main, `checkout`, `-q`, `-b`, BRANCH)
  await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `later`)
  await git(r.main, `checkout`, `-q`, `main`)
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))
  expect(lines).toEqual([`kept the branch ${BRANCH}: its tip is not the merged head`])
  expect(await r.hasBranch()).toBe(true)
})

rigTest(`no branch and no worktree only prunes`, async (r) => {
  expect(await closeOut(ghCli(fakeGh().exec), r.ports, merged(`a`.repeat(40), []))).toEqual([])
  expect(r.calls.at(-1)?.slice(3)).toEqual([`worktree`, `prune`])
})

rigTest(`a branch name git would read as an option is never passed to git`, async (r) => {
  const lines = await closeOut(ghCli(fakeGh().exec), r.ports, {
    ...merged(`a`.repeat(40), []),
    branch: `--force`,
  })
  expect(lines).toEqual([`kept the branch --force: its name is odd`])
  expect(r.calls).toEqual([])
})

rigTest(`a failed worktree removal keeps the branch and says why`, async (r) => {
  const { path, head } = await r.worktree()
  const exec: Exec = (argv, options) =>
    argv.includes(`remove`)
      ? Promise.resolve({ success: false, code: 128, stdout: ``, stderr: `fatal: locked` })
      : r.ports.exec(argv, options)
  const lines = await closeOut(ghCli(fakeGh().exec), { ...r.ports, exec }, merged(head, []))
  expect(lines).toEqual([
    `kept the branch ${BRANCH}: the worktree ${path} was not removed: fatal: locked`,
  ])
  expect(await r.hasBranch()).toBe(true)
})

rigTest(`a git that throws is a line, and the issues are still closed out`, async (r) => {
  const fake = ghWith([IN_PROGRESS])
  const exec: Exec = () => Promise.reject(new Error(`spawn failed`))
  const lines = await closeOut(ghCli(fake.exec), { ...r.ports, exec }, merged(`a`.repeat(40)))
  expect(lines.slice(0, 2)).toEqual([
    `removed ${IN_PROGRESS} from ${ISSUE}`,
    `commented the merge on ${ISSUE}`,
  ])
  expect(lines[2]).toContain(
    `no checkout cleaned: no main checkout at ${r.main}: Error: spawn failed`,
  )
})

Deno.test(`a missing main checkout is one line and nothing else`, async () => {
  const home = await Deno.makeTempDir()
  try {
    const calls: string[][] = []
    const exec: Exec = (argv, options) => {
      calls.push(argv)
      return runCommand(argv, options)
    }
    const lines = await closeOut(ghCli(fakeGh().exec), { home, exec }, merged(`a`.repeat(40), []))
    expect(lines.length).toBe(1)
    expect(lines[0]).toContain(
      `no checkout cleaned: no main checkout at ${join(home, `sync`, `code`, `rostok`)}`,
    )
    expect(calls.length).toBe(1)
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})
