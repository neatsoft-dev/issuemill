import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import type postgres from "postgres"
import { runCommand } from "@spy4x/platform/server/run-command"
import { Provider, RunPlace } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { agyWorktreeLog } from "@server/engine-runs/testing/agy-stream.ts"
import { codexRelativeLog } from "@server/engine-runs/testing/codex-stream.ts"
import {
  closeOut,
  dailyWorktreeSweep,
  idleWorktrees,
  IN_PROGRESS,
  mergedComment,
  prIssues,
  runningRuns,
  SWEEP_EVERY_MS,
  sweepWorktrees,
  unrebuildable,
} from "./close-out.ts"
import { type Exec, ghCli } from "./github.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

/**
 * The close-out after a merge (docs/queue-merge.md, "Merge on green"). `gh` is faked; git is real,
 * in a temporary home. Needs `--allow-read --allow-write --allow-run=git` (`infra/scripts/test.ts`).
 */

const PR = `acme/rostok#5`
const ISSUE = `acme/rostok#1`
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
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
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
    ports: { home, exec, active: () => Promise.resolve([]) },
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
  const view = fake.view(issue(1, labels), `acme/rostok`)
  const author = { login: TEST_INSTALL.owner }
  fake.views.set(ISSUE, { ...view, comments: comments.map((body) => ({ author, body })) })
  return fake
}

const issueWrites = (fake: FakeGh, verb: string) =>
  fake.calls.filter((argv) => argv[1] === `issue` && argv[2] === verb)

const merged = (head: string, issues = [ISSUE]) => ({ pr: PR, head, branch: BRANCH, issues })

// The issues of a PR.

Deno.test(`a PR's issues are its closing issues in its repository and the issue it was built for, once each`, () => {
  const closing = [
    { number: 1, repository: { name: `rostok`, owner: { login: `acme` } } },
    { number: 9, repository: { name: `seed`, owner: { login: `acme` } } },
  ]
  expect(prIssues(PR, closing, ISSUE)).toEqual([ISSUE])
  expect(prIssues(PR, closing, `acme/rostok#2`)).toEqual([ISSUE, `acme/rostok#2`])
  expect(prIssues(PR, null, `acme/seed#2`)).toEqual([])
  expect(prIssues(PR, [], PR)).toEqual([])
})

/** A closing issue reference `n` in `owner/repo`, as `gh` gives it. */
const closingIn = (repo: string, n: number) => ({
  number: n,
  repository: { name: repo.split(`/`)[1], owner: { login: repo.split(`/`)[0] } },
})

Deno.test(`a renamed repository's PR keeps a closing issue GitHub lists under the new name, under the registered one`, () => {
  expect(prIssues(`acme/tally#485`, [closingIn(`acme/abacus`, 481)], null, `acme/abacus`))
    .toEqual([`acme/tally#481`])
})

Deno.test(`a renamed repository's PR keeps a closing issue listed under the registered name as it is`, () => {
  expect(prIssues(`acme/tally#485`, [closingIn(`acme/tally`, 481)], null, `acme/abacus`))
    .toEqual([`acme/tally#481`])
})

Deno.test(`a renamed repository's PR still drops a closing issue of a third repository`, () => {
  expect(prIssues(`acme/tally#485`, [closingIn(`acme/seed`, 481)], null, `acme/abacus`))
    .toEqual([])
})

// The issues.

for (const login of [`outside`, null]) {
  Deno.test(`a matching merge comment by ${login ?? `a deleted author`} does not count`, async () => {
    const fake = ghWith()
    const author = login ? { login } : null
    fake.views.get(ISSUE)!.comments.push({ author, body: mergedComment(PR) })
    await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
    expect(issueWrites(fake, `comment`)).toHaveLength(1)
  })
}

for (const reason of [`outside author`, `missing author`, `failed read`]) {
  rigTest(`an issue with ${reason} gets no writes and cleanup continues`, async (r) => {
    const { head, path } = await r.worktree()
    const fake = ghWith([IN_PROGRESS])
    const view = fake.views.get(ISSUE)!
    if (reason === `outside author`) view.author.login = `outside`
    if (reason === `missing author`) Reflect.deleteProperty(view, `author`)
    if (reason === `failed read`) fake.failing.add(ISSUE)
    const next = `acme/rostok#8`
    fake.views.set(next, fake.view(issue(8, [IN_PROGRESS]), `acme/rostok`))
    const lines = await closeOut(ghCli(fake.exec), r.ports, merged(head, [ISSUE, next]))
    expect(issueWrites(fake, `edit`).map((args) => args[3])).toEqual([`8`])
    expect(issueWrites(fake, `comment`).map((args) => args[3])).toEqual([`8`])
    expect(lines[0]).toContain(`${ISSUE} not closed out:`)
    expect(await exists(path)).toBe(false)
  })
}

Deno.test(`after a lost comment response only missing writes repeat across issues`, async () => {
  const fake = ghWith([IN_PROGRESS])
  const next = `acme/rostok#8`
  fake.views.set(next, fake.view(issue(8, [IN_PROGRESS]), `acme/rostok`))
  fake.refused.add(`label ${ISSUE}`)
  fake.refused.add(`comment ${next}`)
  const github = ghCli(fake.exec)
  const pr = merged(`a`.repeat(40), [ISSUE, next])
  const lost = {
    ...github,
    async commentIssue(ref: string, body: string) {
      await github.commentIssue(ref, body)
      throw new Error(`response lost`)
    },
  }
  const lines = await closeOut(lost, null, pr)
  expect(lines).toContain(`${ISSUE} got no merge comment: response lost`)
  fake.refused.clear()
  await closeOut(github, null, pr)
  expect(issueWrites(fake, `view`).map((args) => args[3])).toEqual([`1`, `8`, `1`, `8`])
  expect(issueWrites(fake, `edit`).map((args) => args[3])).toEqual([`1`, `8`, `1`])
  expect(issueWrites(fake, `comment`).map((args) => args[3])).toEqual([`1`, `8`, `8`])
})

Deno.test(`an issue with in-progress loses the label and gets the merge comment`, async () => {
  const fake = ghWith([IN_PROGRESS, `p1`])
  const lines = await closeOut(ghCli(fake.exec), null, merged(`a`.repeat(40)))
  expect(lines).toEqual([`removed ${IN_PROGRESS} from ${ISSUE}`, `commented the merge on ${ISSUE}`])
  expect(fake.views.get(ISSUE)?.labels).toEqual([{ name: `p1` }])
  expect(issueWrites(fake, `comment`)[0].at(-1)).toBe(
    `<!-- agent -->\nMerged https://github.com/acme/rostok/pull/5 after the checks passed; ` +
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
  const fake = ghWith([], [mergedComment(`acme/rostok#4`)])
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
    merged(`a`.repeat(40), [`acme/rostok#8`, ISSUE]),
  )
  expect(lines[0]).toContain(`acme/rostok#8 not closed out: gh issue view failed`)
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

for (const use of [`cwd`, `tool`, `unreadable log`, `failed read`]) {
  rigTest(`#2292 immediate close-out keeps a running run's worktree: ${use}`, async (r) => {
    const { path, head } = await r.worktree()
    const active = () =>
      use === `failed read` ? Promise.reject(new Error()) : Promise.resolve([{
        id: `a`,
        cwd: use === `cwd` ? path : r.main,
        toolInput: use === `unreadable log` ? null : use === `tool` ? `git -C ${path} status` : ``,
      }])
    const lines = await closeOut(ghCli(fakeGh().exec), { ...r.ports, active }, merged(head, []))
    expect(lines[0]).toContain(`kept the worktree ${path} and the branch ${BRANCH}:`)
    expect(lines[0]).toContain(`running run`)
    expect([await exists(path), await r.hasBranch()]).toEqual([true, true])
  })
}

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

/** `git` whose `worktree remove` loses the folder, then fails; `prune` fails too when told to. */
const halfRemoval = (r: Rig, path: string, pruneFails = false): Exec => async (argv, options) => {
  const failed = { success: false, code: 128, stdout: ``, stderr: `fatal: no` }
  if (pruneFails && argv.includes(`prune`)) return failed
  if (!argv.includes(`remove`)) return r.ports.exec(argv, options)
  await Deno.remove(path, { recursive: true })
  return failed
}

rigTest(
  `a removal that fails after the folder is gone leaves no stale worktree entry`,
  async (r) => {
    const { path, head } = await r.worktree()
    const ports = { ...r.ports, exec: halfRemoval(r, path) }
    const lines = await closeOut(ghCli(fakeGh().exec), ports, merged(head, []))
    expect(await git(r.main, `worktree`, `list`, `--porcelain`)).not.toContain(path)
    expect(lines).toEqual([
      `kept the branch ${BRANCH}: the worktree ${path} was not removed: fatal: no`,
    ])
    expect(await r.hasBranch()).toBe(true)
  },
)

rigTest(`a failed prune after a failed removal is its own line`, async (r) => {
  const { path, head } = await r.worktree()
  const ports = { ...r.ports, exec: halfRemoval(r, path, true) }
  expect(await closeOut(ghCli(fakeGh().exec), ports, merged(head, []))).toEqual([
    `kept the branch ${BRANCH}: the worktree ${path} was not removed: fatal: no`,
    `git worktree prune failed in ${r.main}: fatal: no`,
  ])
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
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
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

// The daily sweep.

const REPO = `acme/rostok`

/** A PR of {@link BRANCH} as `gh pr list --json` answers it. */
const pull = (state: string, headRefOid: string, isCrossRepository = false) => ({
  number: 5,
  state,
  headRefName: BRANCH,
  headRefOid,
  isCrossRepository,
})

/**
 * The sweep's ports on `r`, whose main checkout gets an `origin`: `gh pr list` answers `pulls`
 * (`null`: it fails), git is real, and `active` are the running runs. The clock stands `days`
 * after now.
 */
async function sweepOn(
  r: Rig,
  pulls: ReturnType<typeof pull>[] | null,
  active: { id: string; cwd: string; toolInput: string | null }[] | null = [],
  days = 0,
) {
  const origin = join(r.home, `origin.git`)
  await git(r.home, `init`, `-q`, `--bare`, origin)
  await git(r.main, `remote`, `add`, `origin`, origin)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  const exec: Exec = (argv, options) => {
    if (argv[0] !== `gh`) return r.ports.exec(argv, options)
    r.calls.push(argv)
    return Promise.resolve(
      pulls
        ? { success: true, code: 0, stdout: JSON.stringify(pulls), stderr: `` }
        : { success: false, code: 1, stdout: ``, stderr: `gh: rate limited` },
    )
  }
  return {
    home: r.home,
    exec,
    now: () => new Date(Date.now() + days * 24 * 60 * 60_000),
    repos: () => Promise.resolve([REPO]),
    active: () => Promise.resolve(active),
  }
}

rigTest(`a renamed checkout surfaces idle worktrees and removes merged ones`, async (r) => {
  const repo = `team/RostokApp`
  const env = new Map([
    [`ENGINE_OWNER`, `team`],
    [`ENGINE_CODE_ROOT`, join(r.home, `sync`, `code`)],
    [`ENGINE_CHECKOUTS`, `${repo}=rostok`],
  ])
  setInstall(readInstall(env))
  const { path, head } = await r.worktree()
  const pulls: ReturnType<typeof pull>[] = []
  const deps = { ...await sweepOn(r, pulls, [], 15), repos: () => Promise.resolve([repo]) }
  const idle = await idleWorktrees(deps)
  pulls.push(pull(`MERGED`, head))
  const swept = await sweepWorktrees(deps)
  expect({ idle, swept }).toEqual({
    idle: [`the worktree ${path}: it has no PR and no commit for 15 days`],
    swept: [`removed the worktree ${path}: its PR #5 is merged`, `deleted the branch ${BRANCH}`],
  })
  expect([await exists(path), await r.hasBranch()]).toEqual([false, false])
})

rigTest(
  `a clean worktree of a merged PR at its head goes with its branch, and a rerun does nothing`,
  async (r) => {
    const { path, head } = await r.worktree()
    const deps = await sweepOn(r, [pull(`MERGED`, head)])
    expect(await sweepWorktrees(deps)).toEqual([
      `removed the worktree ${path}: its PR #5 is merged`,
      `deleted the branch ${BRANCH}`,
    ])
    expect([await exists(path), await r.hasBranch()]).toEqual([false, false])
    expect(await sweepWorktrees(deps)).toEqual([])
  },
)

rigTest(`a worktree of a closed PR whose commits are all on origin goes`, async (r) => {
  const { path } = await r.worktree()
  const deps = await sweepOn(r, [pull(`CLOSED`, `b`.repeat(40))])
  await git(path, `push`, `-q`, `origin`, BRANCH)
  const lines = await sweepWorktrees(deps)
  expect(lines[0]).toBe(`removed the worktree ${path}: its PR #5 is closed`)
  expect(await exists(path)).toBe(false)
})

rigTest(`a worktree of a merged PR with a commit that is nowhere else is kept`, async (r) => {
  const { path } = await r.worktree()
  const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, `b`.repeat(40))]))
  expect(lines).toEqual([
    `kept the worktree ${path}: it has commits that are neither on origin nor PR #5's head`,
  ])
  expect([await exists(path), await r.hasBranch()]).toEqual([true, true])
})

rigTest(`a worktree of a merged PR with an uncommitted change is kept`, async (r) => {
  const { path, head } = await r.worktree()
  await Deno.writeTextFile(join(path, `notes.txt`), `unsaved`)
  const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head)]))
  expect(lines).toEqual([`kept the worktree ${path}: it has uncommitted or untracked files`])
  expect(await Deno.readTextFile(join(path, `notes.txt`))).toBe(`unsaved`)
})

/** Commits a `.gitignore` of `patterns` in `path`; its new head. */
async function ignore(path: string, ...patterns: string[]) {
  await Deno.writeTextFile(join(path, `.gitignore`), patterns.join(`\n`) + `\n`)
  await git(path, `add`, `.gitignore`)
  await git(path, `commit`, `-q`, `-m`, `ignore`)
  return await git(path, `rev-parse`, `HEAD`)
}

rigTest(
  `a merged worktree at its head holding an ignored recording is kept, and the line names it`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `*.raw`, `.env.prod`)
    await Deno.mkdir(join(path, `media`, `demo`), { recursive: true })
    await Deno.writeTextFile(join(path, `media`, `demo`, `take.raw`), `only copy`)
    await Deno.writeTextFile(join(path, `.env.prod`), `SECRET=x`)
    const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head)]))
    expect(lines).toEqual([
      `kept the worktree ${path}: it has ignored files no build makes again: .env.prod, ` +
      `media/demo/take.raw`,
    ])
    expect(await Deno.readTextFile(join(path, `media`, `demo`, `take.raw`))).toBe(`only copy`)
  },
)

rigTest(
  `a merged worktree at its head holding only rebuildable ignored folders goes`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `node_modules/`, `dist/`, `.cache/`)
    for (const dir of [`node_modules/pkg`, `apps/spa/dist`, `.cache`]) {
      await Deno.mkdir(join(path, dir), { recursive: true })
      await Deno.writeTextFile(join(path, dir, `file.js`), `built`)
    }
    const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head)]))
    expect(lines[0]).toBe(`removed the worktree ${path}: its PR #5 is merged`)
    expect(await exists(path)).toBe(false)
  },
)

Deno.test(`ignored paths inside a rebuildable folder at any depth are not reported`, () => {
  const status = [`!! apps/spa/node_modules/`, `!! .deno/`, `!! media/x.raw`, `?? new.ts`, ``]
  expect(unrebuildable(status.join(`\0`))).toEqual([`media/x.raw`])
})

Deno.test(`test, lint and build-metadata folders are not reported, a bare report folder or file is`, () => {
  const rebuilt = [
    `.pytest_cache/`,
    `tools/.ruff_cache/`,
    `test-results/`,
    `apps/spa/playwright-report/`,
    `.jscpd-report/`,
    `.lighthouseci/`,
    `src/demo.egg-info/`,
    `e2e/report/`,
    `apps/spa/e2e/results/shot.png`,
  ]
  const work = [`report/`, `results/`, `docs/report/`, `note2e/report/`, `demo.egg-info`]
  const status = [...rebuilt, ...work].map((path) => `!! ${path}\0`).join(``)
  expect(unrebuildable(status)).toEqual(work)
})

/** Writes `text` at `path` in `root`, making its folders. */
async function put(root: string, path: string, text: string) {
  await Deno.mkdir(join(root, path, `..`), { recursive: true })
  await Deno.writeTextFile(join(root, path), text)
}

/** The close-out's lines for a PR merged at `head` that has no issue. */
const closeMerged = (r: Rig, head: string) =>
  closeOut(ghCli(fakeGh().exec), r.ports, merged(head, []))

/** The line that keeps the worktree at `path` after a merge for the ignored `files`. */
const keptFor = (path: string, files: string) =>
  `kept the worktree ${path} and the branch ${BRANCH}: ` +
  `it has ignored files no build makes again: ${files}`

for (const file of [`media/take.raw`, `infra/.env`]) {
  rigTest(
    `after a merge, a worktree with only an ignored ${file} stays with its branch`,
    async (r) => {
      const { path } = await r.worktree()
      const head = await ignore(path, `*.raw`, `.env`)
      await put(path, file, `only copy`)
      expect(await closeMerged(r, head)).toEqual([keptFor(path, file)])
      expect([await exists(join(path, file)), await r.hasBranch()]).toEqual([true, true])
    },
  )
}

rigTest(`after a merge, a worktree with only ignored cache folders goes`, async (r) => {
  const { path } = await r.worktree()
  const head = await ignore(path, `.cache/`, `e2e/report/`)
  await put(path, `.cache/a.bin`, `built`)
  await put(path, `e2e/report/index.html`, `built`)
  expect(await closeMerged(r, head)).toEqual([
    `removed the worktree ${path}`,
    `deleted the branch ${BRANCH}`,
  ])
})

rigTest(
  `after a merge, ignored files and folders the main checkout has too do not keep the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `*.local`, `samples/`)
    for (const root of [r.main, path]) {
      await put(root, `settings.local`, `same`)
      await put(root, `-odd näme.local`, `same`)
      await put(root, `samples/deep/one.csv`, `same`)
    }
    expect(await closeMerged(r, head)).toEqual([
      `removed the worktree ${path}`,
      `deleted the branch ${BRANCH}`,
    ])
  },
)

rigTest(
  `after a merge, an ignored path that differs from the main checkout's keeps the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `*.local`, `samples/`, `more/`)
    for (const root of [r.main, path]) {
      await put(root, `-odd näme.local`, `text of ${root}`)
      await put(root, `samples/one.csv`, `same`)
    }
    await put(path, `samples/two.csv`, `only copy`)
    await put(path, `more/three.csv`, `only copy`)
    expect(await closeMerged(r, head)).toEqual([
      keptFor(path, `-odd näme.local, more/, samples/`),
    ])
  },
)

rigTest(
  `an ignored file that git would only call the same after its own conversion keeps the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `*.local`)
    await git(r.main, `config`, `core.autocrlf`, `input`)
    await put(r.main, `a.local`, `one\n`)
    await put(path, `a.local`, `one\r\n`)
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `a.local`)])
  },
)

rigTest(
  `an ignored folder the main checkout only links to keeps the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `samples/`)
    await put(path, `samples/one.csv`, `only copy`)
    await Deno.symlink(join(path, `samples`), join(r.main, `samples`))
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `samples/`)])
  },
)

/** Commits an encrypted copy of `infra/.env.prod` in `path` and ignores the file; its new head. */
async function encrypted(path: string) {
  await put(path, `infra/.env.prod.age`, `dummy encrypted text`)
  await git(path, `add`, `infra/.env.prod.age`)
  return await ignore(path, `.env.prod`)
}

rigTest(
  `after a merge, an ignored file whose encrypted copy is tracked does not keep the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await encrypted(path)
    await put(path, `infra/.env.prod`, `dummy`)
    expect(await closeMerged(r, head)).toEqual([
      `removed the worktree ${path}`,
      `deleted the branch ${BRANCH}`,
    ])
  },
)

rigTest(
  `after a merge, an ignored file whose encrypted copy is not tracked keeps the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `.env.prod*`)
    await put(path, `infra/.env.prod`, `dummy`)
    await put(path, `infra/.env.prod.age`, `dummy encrypted text`)
    expect(await closeMerged(r, head)).toEqual([
      keptFor(path, `infra/.env.prod, infra/.env.prod.age`),
    ])
  },
)

rigTest(
  `after a merge, a worktree whose status cannot be read stays with its branch`,
  async (r) => {
    const { path, head } = await r.worktree()
    const exec: Exec = (argv, options) =>
      argv.includes(`status`)
        ? Promise.resolve({ success: false, code: 128, stdout: ``, stderr: `fatal: bad index` })
        : r.ports.exec(argv, options)
    const lines = await closeOut(ghCli(fakeGh().exec), { ...r.ports, exec }, merged(head, []))
    expect(lines).toEqual([
      `kept the worktree ${path} and the branch ${BRANCH}: its status could not be read: ` +
      `fatal: bad index`,
    ])
    expect([await exists(path), await r.hasBranch()]).toEqual([true, true])
  },
)

/** The close-out's lines for the worktree at `path` when nothing keeps it. */
const removed = (path: string) => [
  `removed the worktree ${path}`,
  `deleted the branch ${BRANCH}`,
]

rigTest(
  `after a merge, an ignored file named like a cache folder keeps the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `dist`)
    await put(path, `dist`, `only copy`)
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `dist`)])
  },
)

// The main checkout's `has` holds the same text as the worktree's `ignored`, but is not its copy.
for (
  const [name, has, ignored, pattern, kept] of [
    [`folder where main has a file`, `data`, `data/data`, `data/`, `data/`],
    [`file where main has a folder`, `rev/rev`, `rev`, `rev`, `rev`],
  ]
) {
  rigTest(`after a merge, an ignored ${name} keeps the worktree`, async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, pattern)
    await put(r.main, has, `same`)
    await put(path, ignored, `same`)
    expect(await closeMerged(r, head)).toEqual([keptFor(path, kept)])
  })
}

for (
  const [file, pattern, kept] of [
    [`infra/x.local`, `*.local`, `infra/x.local`],
    [`infra/samples/one.csv`, `samples/`, `infra/samples/`],
  ]
) {
  rigTest(
    `an ignored ${kept} main reaches by a parent link into the worktree keeps it`,
    async (r) => {
      const { path } = await r.worktree()
      const head = await ignore(path, pattern)
      await put(path, file, `only copy`)
      await Deno.symlink(join(path, `infra`), join(r.main, `infra`))
      expect(await closeMerged(r, head)).toEqual([keptFor(path, kept)])
    },
  )
}

rigTest(
  `an ignored folder main reaches by a parent link keeps the worktree, whatever its own git says`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `samples/`)
    await put(path, `infra/samples/one.csv`, `only copy`)
    await git(join(path, `infra/samples`), `init`, `-q`)
    await git(join(path, `infra/samples`), `config`, `core.worktree`, r.main)
    await Deno.symlink(join(path, `infra`), join(r.main, `infra`))
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `infra/samples/`)])
  },
)

rigTest(
  `an ignored file main reaches by a link to another of its folders does not keep the worktree`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await ignore(path, `*.local`)
    await put(r.main, `real/x.local`, `same`)
    await Deno.symlink(`real`, join(r.main, `infra`))
    await put(path, `infra/x.local`, `same`)
    expect(await closeMerged(r, head)).toEqual(removed(path))
  },
)

rigTest(
  `copies in a main checkout that is itself reached through a link do not keep the worktree`,
  async (r) => {
    await Deno.rename(r.main, `${r.main}-real`)
    await Deno.symlink(`${r.main}-real`, r.main)
    const { path } = await r.worktree()
    const head = await ignore(path, `*.local`, `samples/`)
    for (const root of [r.main, path]) {
      await put(root, `settings.local`, `same`)
      await put(root, `samples/one.csv`, `same`)
    }
    expect(await closeMerged(r, head)).toEqual(removed(path))
  },
)

for (
  const [kind, make] of [
    [`folder`, (age: string) => put(age, `inner`, `dummy`)],
    [`link`, (age: string) => Deno.symlink(`elsewhere`, age)],
  ] as const
) {
  rigTest(`a tracked ${kind} named as the encrypted copy keeps the worktree`, async (r) => {
    const { path } = await r.worktree()
    await Deno.mkdir(join(path, `infra`))
    await make(join(path, `infra`, `.env.prod.age`))
    await git(path, `add`, `infra`)
    const head = await ignore(path, `.env.prod`)
    await put(path, `infra/.env.prod`, `dummy`)
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `infra/.env.prod`)])
  })
}

rigTest(
  `an ignored file whose name git could read as a pattern is not covered by another .age file`,
  async (r) => {
    const { path } = await r.worktree()
    await put(path, `x.age`, `dummy encrypted text`)
    await git(path, `add`, `x.age`)
    const head = await ignore(path, `x`)
    await put(path, `:/x`, `only copy`)
    expect(await closeMerged(r, head)).toEqual([keptFor(path, `:/x`)])
  },
)

/** Puts `00.local` up to `count` files, not included, in main and in the worktree at `path`. */
async function copies(r: Rig, path: string, from: number, count: number) {
  for (let i = from; i < count; i++) {
    const file = `${String(i).padStart(2, `0`)}.local`
    await put(r.main, file, `same`)
    await put(path, file, `same`)
  }
}

rigTest(`after a merge, 50 ignored files with copies do not keep the worktree`, async (r) => {
  const { path } = await r.worktree()
  const head = await ignore(path, `*.local`)
  await copies(r, path, 0, 50)
  expect(await closeMerged(r, head)).toEqual(removed(path))
})

rigTest(`more than 50 ignored files keep the worktree without being compared`, async (r) => {
  const { path } = await r.worktree()
  const head = await ignore(path, `*.local`)
  const gitCalls: number[] = []
  let from = 0
  for (const count of [51, 80]) {
    await copies(r, path, from, count)
    from = count
    const before = r.calls.length
    expect(await closeMerged(r, head)).toEqual([
      `${keptFor(path, `00.local, 01.local, 02.local and ${count - 3} more`)}, ` +
      `too many to compare`,
    ])
    gitCalls.push(r.calls.length - before)
  }
  expect(gitCalls[1]).toBe(gitCalls[0])
})

// A git that fails proves nothing, whatever it printed.
for (
  const [command, prepare, inMain] of [
    [`--is-inside-work-tree`, (path: string) => ignore(path, `.env.prod`), true],
    [`hash-object`, (path: string) => ignore(path, `.env.prod`), true],
    [`ls-tree`, encrypted, false],
  ] as const
) {
  rigTest(`a git ${command} that fails keeps the worktree`, async (r) => {
    const { path } = await r.worktree()
    const head = await prepare(path)
    for (const root of inMain ? [r.main, path] : [path]) {
      await put(root, `infra/.env.prod`, `dummy`)
    }
    const exec: Exec = async (argv, options) => {
      const result = await r.ports.exec(argv, options)
      return argv.includes(command) ? { ...result, success: false, code: 128 } : result
    }
    const lines = await closeOut(ghCli(fakeGh().exec), { ...r.ports, exec }, merged(head, []))
    expect(lines).toEqual([keptFor(path, `infra/.env.prod`)])
  })
}

rigTest(
  `the sweep removes a merged worktree whose ignored files exist elsewhere`,
  async (r) => {
    const { path } = await r.worktree()
    const head = await encrypted(path)
    await put(path, `infra/.env.prod`, `dummy`)
    const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head)]))
    expect(lines[0]).toBe(`removed the worktree ${path}: its PR #5 is merged`)
  },
)

rigTest(`a branch that moves between the survey and the removal stays`, async (r) => {
  const { path, head } = await r.worktree()
  const deps = await sweepOn(r, [pull(`MERGED`, head)])
  const other = await git(r.main, `rev-parse`, `main`)
  const exec: Exec = async (argv, options) => {
    const out = await deps.exec(argv, options)
    if (argv.includes(`remove`)) await git(r.main, `update-ref`, `refs/heads/${BRANCH}`, other)
    return out
  }
  const lines = await sweepWorktrees({ ...deps, exec })
  expect(lines[0]).toBe(`removed the worktree ${path}: its PR #5 is merged`)
  expect(lines[1]).toContain(`kept the branch ${BRANCH}:`)
  expect(await git(r.main, `rev-parse`, `refs/heads/${BRANCH}`)).toBe(other)
})

rigTest(
  `a worktree a running run uses is kept, and an unreadable run log keeps every one`,
  async (r) => {
    const { path, head } = await r.worktree()
    const used = await sweepOn(r, [pull(`MERGED`, head)], [{ id: `a`, cwd: path, toolInput: `` }])
    expect(await sweepWorktrees(used)).toEqual([`kept the worktree ${path}: a running run uses it`])
    const unread = {
      ...used,
      active: () => Promise.resolve([{ id: `b`, cwd: r.main, toolInput: null }]),
    }
    expect(await sweepWorktrees(unread)).toEqual([
      `kept the worktree ${path}: the log of a running run could not be read`,
    ])
    const unknown = { ...used, active: () => Promise.resolve(null) }
    expect(await sweepWorktrees(unknown)).toEqual([
      `no worktree swept: the running runs could not be read`,
    ])
    expect(await exists(path)).toBe(true)
  },
)

for (
  const [name, provider, events, tree] of [
    [
      `Codex`,
      Provider.Codex,
      codexRelativeLog,
      (path: string) => path.slice(path.indexOf(`/worktrees/`) + 1),
    ],
    [`Antigravity`, Provider.Antigravity, agyWorktreeLog, (path: string) => path],
  ] as const
) {
  rigTest(`a worktree a running ${name} run names is kept`, async (r) => {
    const { path, head } = await r.worktree()
    const rows = [{ id: `live`, cwd: `/elsewhere`, provider }]
    const sql = (() => Promise.resolve(rows)) as unknown as postgres.Sql
    const read = () => Promise.resolve(events(tree(path), `/nowhere`))
    const deps = await sweepOn(r, [pull(`MERGED`, head)])
    const lines = await sweepWorktrees({ ...deps, active: () => runningRuns(sql, read) })
    expect(lines).toEqual([`kept the worktree ${path}: a running run uses it`])
    expect(await exists(path)).toBe(true)
  })
}

Deno.test(`close-out runningRuns filters out non-local runs`, async () => {
  const queries: { text: string; values: unknown[] }[] = []
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    queries.push({ text: strings.join(`$`), values })
    return Promise.resolve([])
  }) as unknown as postgres.Sql
  expect(await runningRuns(sql, () => Promise.resolve(null))).toEqual([])
  expect(queries[0].text).toContain(`worker_node IS NULL AND place = $`)
  expect(queries[0].values).toEqual([RunStatus.Running, RunPlace.Local])
})

/**
 * Two worktrees of merged PRs on `r`, on branches `feat/one` and `feat/two`, with sweep ports
 * whose `gh pr list` answers each branch's merged PR at its head, and `stop`, whose signal they
 * carry. Answers the trees by branch.
 */
async function twoMerged(r: Rig) {
  const deps = await sweepOn(r, [])
  const trees = new Map<string, { path: string; head: string }>()
  for (const branch of [`feat/one`, `feat/two`]) {
    const path = join(r.home, `sync`, `code`, `worktrees`, `rostok`, branch)
    await git(r.main, `worktree`, `add`, `-q`, `-b`, branch, path)
    await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `work`)
    trees.set(branch, { path, head: await git(path, `rev-parse`, `HEAD`) })
  }
  const stop = new AbortController()
  const exec: Exec = (argv, options) => {
    if (argv[0] !== `gh`) return deps.exec(argv, options)
    r.calls.push(argv)
    const branch = argv[argv.indexOf(`--head`) + 1]
    const pulls = [{ ...pull(`MERGED`, trees.get(branch)!.head), headRefName: branch }]
    return Promise.resolve({ success: true, code: 0, stdout: JSON.stringify(pulls), stderr: `` })
  }
  return { deps: { ...deps, exec, signal: stop.signal }, stop, trees }
}

rigTest(
  `a sweep stopped during a removal finishes that worktree and touches no other`,
  async (r) => {
    const { deps, stop, trees } = await twoMerged(r)
    const exec: Exec = async (argv, options) => {
      const out = await deps.exec(argv, options)
      if (argv.includes(`remove`)) stop.abort()
      return out
    }
    const lines = await sweepWorktrees({ ...deps, exec })
    const there = await Promise.all(
      [...trees].map(async ([branch, { path }]) => ({ branch, path, there: await exists(path) })),
    )
    // Which of the two git lists first is git's business; exactly one goes, whole.
    const gone = there.filter((tree) => !tree.there)
    expect(gone.length).toBe(1)
    expect(lines).toEqual([
      `removed the worktree ${gone[0].path}: its PR #5 is merged`,
      `deleted the branch ${gone[0].branch}`,
      `the worktree sweep stopped: the dispatcher is stopping`,
    ])
    expect(r.calls.filter((argv) => argv.includes(`remove`)).length).toBe(1)
  },
)

rigTest(
  `a sweep stopped during the survey reads, removes and sweeps no other repository`,
  async (r) => {
    const { deps, stop, trees } = await twoMerged(r)
    const exec: Exec = (argv, options) => {
      if (argv[0] === `gh`) stop.abort()
      return deps.exec(argv, options)
    }
    const repos = () => Promise.resolve([REPO, `acme/other`])
    const lines = await sweepWorktrees({ ...deps, exec, repos })
    expect(lines).toEqual([
      `no worktree of ${REPO} swept: the dispatcher is stopping`,
      `the worktree sweep stopped: the dispatcher is stopping`,
    ])
    expect(r.calls.filter((argv) => argv[0] === `gh`).length).toBe(1)
    for (const { path } of trees.values()) expect(await exists(path)).toBe(true)
  },
)

rigTest(`a worktree whose branch has an open PR is kept`, async (r) => {
  const { path, head } = await r.worktree()
  const lines = await sweepWorktrees(
    await sweepOn(r, [pull(`MERGED`, head), { ...pull(`OPEN`, head), number: 6 }]),
  )
  expect(lines).toEqual([`kept the worktree ${path}: its PR #6 is open`])
})

rigTest(`a worktree whose PRs cannot be read is kept`, async (r) => {
  const { path } = await r.worktree()
  const lines = await sweepWorktrees(await sweepOn(r, null))
  expect(lines).toEqual([`kept the worktree ${path}: its PRs could not be read: gh: rate limited`])
})

rigTest(`a worktree outside the worktrees folder is kept and never read`, async (r) => {
  const path = join(r.home, `elsewhere`)
  await git(r.main, `worktree`, `add`, `-q`, `-b`, BRANCH, path)
  const head = await git(path, `rev-parse`, `HEAD`)
  const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head)]))
  const root = join(r.home, `sync`, `code`, `worktrees`, `rostok`) + `/`
  expect(lines).toEqual([`kept the worktree ${path}: it is not under ${root}`])
  expect(r.calls.some((argv) => argv[0] === `gh`)).toBe(false)
})

rigTest(`a fork's merged PR on the same branch name counts as no PR`, async (r) => {
  const { path, head } = await r.worktree()
  const lines = await sweepWorktrees(await sweepOn(r, [pull(`MERGED`, head, true)]))
  expect(lines).toEqual([`kept the worktree ${path}: it has no PR`])
})

rigTest(
  `a worktree with no PR and no commit for 14 days is listed for the report, not removed`,
  async (r) => {
    const { path } = await r.worktree()
    const fresh = await sweepOn(r, [], [], 13)
    expect(await idleWorktrees(fresh)).toEqual([])
    const old = { ...fresh, now: () => new Date(Date.now() + 15 * 24 * 60 * 60_000) }
    expect(await idleWorktrees(old)).toEqual([
      `the worktree ${path}: it has no PR and no commit for 15 days`,
    ])
    const removals = [`remove`, `prune`, `update-ref`]
    expect(r.calls.filter((argv) => argv.some((arg) => removals.includes(arg)))).toEqual([])
    expect(statusCalls(r.calls)).toEqual([])
    expect(await sweepWorktrees(old)).toEqual([
      `kept the worktree ${path}: it has no PR and no commit for 15 days`,
    ])
    expect(await exists(path)).toBe(true)
  },
)

/** The calls that reached `gh`, and the `git status` ones. */
const ghCalls = (calls: string[][]) => calls.filter((argv) => argv[0] === `gh`)
const statusCalls = (calls: string[][]) => calls.filter((argv) => argv.includes(`status`))

/** `deps` whose `git worktree list` answer has `from` replaced by `to`. */
function relisted<D extends { exec: Exec }>(deps: D, from: string, to: string): D {
  const exec: Exec = async (argv, options) => {
    const out = await deps.exec(argv, options)
    return argv.includes(`list`) && argv.includes(`worktree`)
      ? { ...out, stdout: out.stdout.replace(from, to) }
      : out
  }
  return { ...deps, exec }
}

rigTest(`an old worktree outside the worktrees folder is not listed or looked up`, async (r) => {
  const path = join(r.home, `elsewhere`)
  await git(r.main, `worktree`, `add`, `-q`, `-b`, BRANCH, path)
  const deps = await sweepOn(r, [], [], 30)
  expect(await idleWorktrees(deps)).toEqual([])
  const climbing = join(r.home, `sync`, `code`, `worktrees`, `rostok`) + `/../../../../elsewhere`
  expect(await idleWorktrees(relisted(deps, path, climbing))).toEqual([])
  expect(ghCalls(r.calls)).toEqual([])
})

rigTest(`an old worktree with an odd branch name is not listed or looked up`, async (r) => {
  await r.worktree()
  const deps = relisted(await sweepOn(r, [], [], 30), `refs/heads/${BRANCH}`, `refs/heads/-odd`)
  expect(await idleWorktrees(deps)).toEqual([])
  expect(ghCalls(r.calls)).toEqual([])
})

rigTest(`a worktree whose last commit cannot be read is not listed or looked up`, async (r) => {
  const { path } = await r.worktree()
  const deps = await sweepOn(r, [], [], 30)
  await Deno.remove(path, { recursive: true })
  expect(await idleWorktrees(deps)).toEqual([])
  expect(ghCalls(r.calls)).toEqual([])
})

rigTest(`a worktree with a 13 day old last commit is not looked up on GitHub`, async (r) => {
  await r.worktree()
  expect(await idleWorktrees(await sweepOn(r, [], [], 13))).toEqual([])
  expect(ghCalls(r.calls)).toEqual([])
})

rigTest(`a worktree with a last commit exactly 14 days old is listed`, async (r) => {
  const { path } = await r.worktree()
  const at = Number(await git(path, `log`, `-1`, `--format=%ct`)) * 1000
  const now = () => new Date(at + 14 * 24 * 60 * 60_000)
  expect(await idleWorktrees({ ...await sweepOn(r, []), now })).toEqual([
    `the worktree ${path}: it has no PR and no commit for 14 days`,
  ])
})

rigTest(`an old worktree with only a fork's PR on its branch name is listed`, async (r) => {
  const { path, head } = await r.worktree()
  expect(await idleWorktrees(await sweepOn(r, [pull(`MERGED`, head, true)], [], 15))).toEqual([
    `the worktree ${path}: it has no PR and no commit for 15 days`,
  ])
})

rigTest(`an old worktree with a PR of its own is not listed and no status is read`, async (r) => {
  const { head } = await r.worktree()
  const pulls: ReturnType<typeof pull>[] = []
  const deps = await sweepOn(r, pulls, [], 15)
  for (const state of [`OPEN`, `MERGED`, `CLOSED`]) {
    pulls.splice(0, pulls.length, pull(state, head))
    expect(await idleWorktrees(deps)).toEqual([])
  }
  expect(ghCalls(r.calls).length).toBe(3)
  expect(statusCalls(r.calls)).toEqual([])
})

rigTest(`an old worktree whose PRs cannot be read is not listed`, async (r) => {
  await r.worktree()
  expect(await idleWorktrees(await sweepOn(r, null, [], 15))).toEqual([])
  expect(ghCalls(r.calls).length).toBe(1)
})

rigTest(`an old worktree on a detached HEAD is listed without asking GitHub`, async (r) => {
  const { path } = await r.worktree()
  await git(path, `checkout`, `-q`, `--detach`)
  expect(await idleWorktrees(await sweepOn(r, [], [], 15))).toEqual([
    `the worktree ${path}: it has no PR and no commit for 15 days`,
  ])
  expect(ghCalls(r.calls)).toEqual([])
})

rigTest(
  `a repository with no main checkout is a line and the next one is still read`,
  async (r) => {
    const { path } = await r.worktree()
    const deps = await sweepOn(r, [], [], 15)
    const lines = await idleWorktrees({
      ...deps,
      repos: () => Promise.resolve([`acme/nope`, REPO]),
    })
    expect(lines.length).toBe(2)
    expect(lines[0]).toContain(
      `the worktrees of acme/nope could not be read: no main checkout at ` +
        join(r.home, `sync`, `code`, `nope`),
    )
    expect(lines[1]).toBe(`the worktree ${path}: it has no PR and no commit for 15 days`)
  },
)

rigTest(`a dispatcher restart skips the sweep until a day after completion`, async (r) => {
  let clock = SWEEP_EVERY_MS
  let surveys = 0
  const deps = {
    ...r.ports,
    now: () => new Date(clock),
    active: () => Promise.resolve([]),
    repos: () => {
      surveys++
      clock += 1000
      return Promise.resolve([])
    },
  }
  await dailyWorktreeSweep(deps)()
  expect(surveys).toBe(1)
  clock += SWEEP_EVERY_MS - 1
  const sweep = dailyWorktreeSweep(deps)
  await sweep()
  expect(surveys).toBe(1)
  clock++
  await sweep()
  expect(surveys).toBe(2)
})

rigTest(`invalid and future sweep records are due immediately`, async (r) => {
  const deps = await sweepOn(r, [])
  const folder = join(r.home, `.local/state/issuemill/pins`)
  await Deno.mkdir(folder, { recursive: true })
  for (const record of [`{`, `"bad"`, JSON.stringify(Date.now() + SWEEP_EVERY_MS)]) {
    await Deno.writeTextFile(join(folder, `worktree-sweep.json`), record)
    r.calls.length = 0
    await dailyWorktreeSweep(deps)()
    expect(r.calls.some((argv) => argv.includes(`prune`))).toBe(true)
  }
})

rigTest(`a stopped or failed sweep remains due on restart`, async (r) => {
  const deps = await sweepOn(r, [])
  const stop = new AbortController()
  const attempts = [
    { ...deps, active: () => Promise.resolve(null) },
    { ...deps, repos: () => Promise.reject(new Error(`offline`)) },
    {
      ...deps,
      signal: stop.signal,
      repos: () => {
        stop.abort()
        return Promise.resolve([])
      },
    },
  ]
  const marker = join(r.home, `.local/state/issuemill/pins/worktree-sweep.json`)
  for (const interrupted of attempts) {
    await dailyWorktreeSweep(interrupted)()
    expect(await exists(marker)).toBe(false)
  }
  await dailyWorktreeSweep(deps)()
  expect(r.calls.some((argv) => argv.includes(`prune`))).toBe(true)
})
