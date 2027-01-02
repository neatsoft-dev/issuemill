import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import type postgres from "postgres"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { Provider, RunPlace } from "@domain/engine"
import { claudeToolInput, RunEventKind, RunStatus } from "@server/engine-runs/+lib.ts"
import { agyWorktreeLog } from "@server/engine-runs/testing/agy-stream.ts"
import { codexAbsoluteLog, codexRelativeLog } from "@server/engine-runs/testing/codex-stream.ts"
import type { Exec } from "./github.ts"
import {
  type ActiveRun,
  namesPath,
  parseWorktrees,
  type RescuedRun,
  rescueRun as rescueRunBoth,
  rescueUnpushed as rescueBoth,
} from "./rescue.ts"
import { beforeDeadline } from "./deadline.ts"

/** The hand-off lines alone, which most tests here are about. */
const rescueUnpushed = async (...args: Parameters<typeof rescueBoth>) =>
  (await rescueBoth(...args)).lines
const rescueRun = async (...args: Parameters<typeof rescueRunBoth>) =>
  (await rescueRunBoth(...args)).lines

/**
 * The rescue of a run with no answer (docs/queue-claims.md, "Claims"), ported from the old
 * engine's `src/run-rescue.test.ts`, on real git in a temporary home with a bare `origin`. `gh` is
 * faked. Needs `--allow-read --allow-write --allow-run=git` (`infra/scripts/test.ts`).
 */

const ISSUE = `acme/shop#1`

/** A run start older than every commit a test makes at the current time. */
const LONG_AGO = new Date(`2020-01-01T00:00:00.000Z`)

/** The event log line of a run's own tool call whose command is `text`. */
function toolCall(text: string): string {
  const input = { command: text }
  const content = [{ type: `tool_use`, name: `Bash`, input }]
  return JSON.stringify({ type: `assistant`, message: { content } })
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

const ok = (stdout: string): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

/**
 * A main checkout of `shop` under a temporary home, with a bare `origin`. Git is real; `gh` is
 * faked through `gh.answer`, by default an empty list of merged pull requests.
 */
async function rig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `first`)
  await git(main, `remote`, `add`, `origin`, bare)
  await git(main, `push`, `-q`, `origin`, `main`)
  const gh = { calls: [] as string[][], answer: ok(`[]`) }
  const exec: Exec = (argv, options) => {
    if (argv[0] !== `gh`) return runCommand(argv, options)
    gh.calls.push(argv)
    return Promise.resolve(gh.answer)
  }
  return {
    home,
    main,
    bare,
    ports: { home, exec },
    gh,
    /** A linked worktree on a new branch with `commits` commits of its own; returns its path. */
    async worktree(branch: string, commits: number) {
      const path = join(home, `worktrees`, branch)
      await git(main, `worktree`, `add`, `-q`, `-b`, branch, path)
      for (let n = 0; n < commits; n++) {
        await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `work ${n}`)
      }
      return path
    },
    /** Adds a commit to the worktree at `path` with this committer time. */
    async commitAt(path: string, time: string) {
      const args = [`-C`, path, ...IDENTITY, `commit`, `-q`, `--allow-empty`, `-m`, `dated`]
      const out = await new Deno.Command(`git`, { args, env: { GIT_COMMITTER_DATE: time } })
        .output()
      if (!out.success) throw new Error(new TextDecoder().decode(out.stderr))
    },
    /** How many commits `branch` has on the remote past `main`; `null`: no such branch. */
    async pushed(branch: string) {
      const found = await runCommand([
        `git`,
        `-C`,
        bare,
        `rev-list`,
        `--count`,
        `main..refs/heads/${branch}`,
      ])
      return found.success ? Number(found.stdout.trim()) : null
    },
    /** Installs a pre-push hook with this shell body. */
    async hook(body: string) {
      const file = join(main, `.git`, `hooks`, `pre-push`)
      await Deno.mkdir(join(main, `.git`, `hooks`), { recursive: true })
      await Deno.writeTextFile(file, `#!/bin/sh\n${body}\n`)
      await Deno.chmod(file, 0o755)
    },
    cleanup: () => Deno.remove(home, { recursive: true }),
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
      await r.cleanup()
    }
  })
}

/** Rescues a run that worked in `cwd` and whose only tool call ran `command`. */
function rescue(r: Rig, cwd: string, command = ``, active: ActiveRun[] = []) {
  return rescueUnpushed(
    r.ports,
    ISSUE,
    { cwd, startedAt: LONG_AGO, toolInput: command, mergeHeads: [] },
    active,
  )
}

rigTest(`pushes a worktree the run's own tool call names, with path, branch, count`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const lines = await rescue(r, `/elsewhere`, `cd ${path}`)
  expect(await r.pushed(`fix/a`)).toBe(2)
  expect(lines).toEqual([
    `## Unpushed work`,
    `- \`${path}\` on branch \`fix/a\`: 2 commits pushed to origin.`,
  ])
})

/** A worktree on `fix/a` pushed at `head`, with one later commit only in the worktree. */
async function gated(r: Rig) {
  const path = await r.worktree(`fix/a`, 0)
  // Its own message: two empty commits alike in one second are one commit, on both branches.
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `gated`)
  await git(path, `push`, `-q`, `origin`, `fix/a`)
  const head = await git(path, `rev-parse`, `HEAD`)
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `after the gate`)
  return { path, head }
}

/** `gh`'s answer listing one pull request of the branch in `state`, at `head`. */
const pull = (state: string, head: string) =>
  ok(JSON.stringify([{ number: 7, headRefOid: head, state }]))

/** The line of a branch not pushed because `head` of it was handed over for merging. */
const keptLine = (path: string, head: string, amount = `1 commit`) =>
  `- \`${path}\` on branch \`fix/a\`: not pushed, because commit ${head.slice(0, 7)} of it was ` +
  `handed over for merging, and a push would hold that merge. Only that worktree holds its ` +
  `${amount} not on origin.`

rigTest(`does not push a branch whose open pull request is at a handed-over commit`, async (r) => {
  const { path, head } = await gated(r)
  r.gh.answer = pull(`OPEN`, head)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
  const kept = { lines: [`## Unpushed work`, keptLine(path, head)], unpushed: [path] }
  expect(await rescueBoth(r.ports, ISSUE, run, [])).toEqual(kept)
  expect(await r.pushed(`fix/a`)).toBe(1)
})

rigTest(`keeps a handed-over commit back with a deadline of 0, asking gh nothing`, async (r) => {
  const { path, head } = await gated(r)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
  const kept = { lines: [`## Unpushed work`, keptLine(path, head)], unpushed: [path] }
  expect(await rescueBoth(r.ports, ISSUE, run, [], 0)).toEqual(kept)
  expect(r.gh.calls).toEqual([])
  expect(await r.pushed(`fix/a`)).toBe(1)
})

rigTest(`says nothing when a merged pull request holds HEAD and a handed-over one`, async (r) => {
  const { path, head } = await gated(r)
  r.gh.answer = ok(JSON.stringify([
    { number: 7, headRefOid: head, state: `OPEN` },
    { number: 8, headRefOid: await git(path, `rev-parse`, `HEAD`), state: `MERGED` },
  ]))
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
  expect(await rescueBoth(r.ports, ISSUE, run, [])).toEqual({ lines: [], unpushed: [] })
  expect(await r.pushed(`fix/a`)).toBe(1)
})

rigTest(`names the handed-over commit the open pull request is at, of several`, async (r) => {
  const { path, head } = await gated(r)
  const later = await git(path, `rev-parse`, `HEAD`)
  r.gh.answer = pull(`OPEN`, head)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head, later] }
  const { lines } = await rescueBoth(r.ports, ISSUE, run, [])
  expect(lines[1]).toBe(keptLine(path, head))
  expect(await r.pushed(`fix/a`)).toBe(1)
})

for (
  const [name, answer] of [
    [`fails`, { success: false, code: 1, stdout: ``, stderr: `HTTP 502` }],
    [`is not JSON`, ok(`not json`)],
    [`is no list`, ok(`{"number":7}`)],
    [`does not finish`, null],
  ] as const
) {
  rigTest(`keeps a handed-over commit back when the gh check ${name}`, async (r) => {
    const { path, head } = await gated(r)
    const exec: Exec = (argv, options) =>
      argv[0] !== `gh`
        ? r.ports.exec(argv, options)
        : answer
        ? Promise.resolve(answer)
        : new Promise<never>(() => {})
    const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
    const rescued = await rescueBoth({ ...r.ports, exec }, ISSUE, run, [], answer ? 60_000 : 2_000)
    expect(rescued).toEqual({
      lines: [`## Unpushed work`, keptLine(path, head)],
      unpushed: [path],
    })
    expect(await r.pushed(`fix/a`)).toBe(1)
  })
}

rigTest(`leaves a handed-over branch whose merged pull request is older than HEAD`, async (r) => {
  const { path, head } = await gated(r)
  r.gh.answer = pull(`MERGED`, head)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
  const { lines, unpushed } = await rescueBoth(r.ports, ISSUE, run, [])
  expect(lines[1]).toContain(`pull request #7 already merged`)
  expect(unpushed).toEqual([])
  expect(await r.pushed(`fix/a`)).toBe(1)
})

for (
  const [name, answer] of [
    [`no pull request of its own`, () => ok(`[]`)],
    [`an open pull request at another commit`, () => pull(`OPEN`, `b`.repeat(40))],
    [`only a closed pull request at it`, (head: string) => pull(`CLOSED`, head)],
  ] as const
) {
  rigTest(`pushes a branch holding a handed-over commit with ${name}`, async (r) => {
    const { path, head } = await gated(r)
    r.gh.answer = answer(head)
    const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [head] }
    const { unpushed } = await rescueBoth(r.ports, ISSUE, run, [])
    expect(await r.pushed(`fix/a`)).toBe(2)
    expect(unpushed).toEqual([])
  })
}

rigTest(`ignores malformed pull request entries and gives git no short commit`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  r.gh.answer = ok(JSON.stringify([
    null,
    { number: 1, state: `MERGED` },
    { number: 2, headRefOid: `HEAD`, state: `MERGED` },
    { number: 3, headRefOid: await git(path, `rev-parse`, `HEAD`) },
  ]))
  const lines = await rescue(r, path)
  expect(lines[1]).toContain(`pull request #1 already merged`)
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(`still pushes a worktree that does not hold the commit handed over`, async (r) => {
  const { path, head } = await gated(r)
  const other = await r.worktree(`fix/b`, 2)
  const toolInput = `${path} ${other}`
  r.gh.answer = pull(`OPEN`, head)
  const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput, mergeHeads: [head] }
  await rescueUnpushed(r.ports, ISSUE, run, [])
  expect(await r.pushed(`fix/b`)).toBe(2)
  expect(await r.pushed(`fix/a`)).toBe(1)
})

rigTest(`a handed-over commit git does not have stops no push`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [`f`.repeat(40)] }
  await rescueUnpushed(r.ports, ISSUE, run, [])
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`says one commit in the singular`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  const lines = await rescue(r, `/elsewhere`, path)
  expect(lines[1]).toContain(`: 1 commit pushed to origin.`)
})

rigTest(`finds the worktree through the run's working folder alone`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await rescue(r, path)
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`a file path inside the worktree names the worktree`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await rescue(r, `/elsewhere`, `${path}/src/a.ts`)
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`a path deep inside a tool call's input names the worktree`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const input = { edits: [{ target: { file_path: `${path}/src/a.ts` } }] }
  const content = [{ type: `tool_use`, name: `MultiEdit`, input }]
  const events = JSON.stringify({ type: `assistant`, message: { content } })
  await rescueUnpushed(r.ports, ISSUE, {
    cwd: `/elsewhere`,
    startedAt: LONG_AGO,
    toolInput: claudeToolInput(events)!,
    mergeHeads: [],
  }, [])
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`a sentence that ends on the path names the worktree`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await rescue(r, `/elsewhere`, `Working in ${path}. Next step`)
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`a path only in a tool result selects nothing`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const content = [{ type: `tool_result`, content: `worktree ${path}` }]
  const toolInput = claudeToolInput(JSON.stringify({ type: `user`, message: { content } }))!
  const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput, mergeHeads: [] }
  expect(await rescueUnpushed(r.ports, ISSUE, run, [])).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(
  `a path only in a user message, a malformed line or other text selects nothing`,
  async (r) => {
    const path = await r.worktree(`fix/a`, 2)
    const events = [
      JSON.stringify({ type: `user`, message: { content: `please look at ${path}` } }),
      JSON.stringify({
        type: `user`,
        message: { content: [{ type: `tool_use`, input: { command: `cd ${path}` } }] },
      }),
      JSON.stringify({ type: `assistant`, message: { content: [{ type: `text`, text: path }] } }),
      JSON.stringify({ type: `system`, cwd: path }),
      `not json ${path}`,
      `{"type":"assistant","message":{"content":[{"type":"tool_use","input":{"command":"cd ${path}`,
      `null`,
    ].join(`\n`)
    const toolInput = claudeToolInput(events)!
    const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput, mergeHeads: [] }
    expect(await rescueUnpushed(r.ports, ISSUE, run, [])).toEqual([])
    expect(await r.pushed(`fix/a`)).toBeNull()
  },
)

Deno.test(`namesPath scans a tool input naming many paths once each`, () => {
  const text = Array.from({ length: 10_000 }, (_, n) => `/w/fix/foo-${n}`).join(` `)
  expect(namesPath(text, `/w/fix/foo`)).toBe(false)
  expect(namesPath(`${text} /w/fix/foo`, `/w/fix/foo`)).toBe(true)
})

rigTest(`says nothing about a worktree with no unpushed commits`, async (r) => {
  const path = await r.worktree(`fix/a`, 0)
  expect(await rescue(r, path, path)).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(`leaves a worktree the run never named: it is another run's work`, async (r) => {
  await r.worktree(`fix/a`, 2)
  expect(await rescue(r, `/elsewhere`, `no paths here`)).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(`pushes only the named worktree when its path starts another's`, async (r) => {
  const short = await r.worktree(`fix/foo`, 2)
  const long = await r.worktree(`fix/foo-bar`, 2)
  const dotted = await r.worktree(`fix/foo.old`, 2)
  const lines = await rescue(r, `/elsewhere`, `cd ${long} && ls ${dotted}x`)
  expect(await r.pushed(`fix/foo-bar`)).toBe(2)
  expect(await r.pushed(`fix/foo`)).toBeNull()
  expect(await r.pushed(`fix/foo.old`)).toBeNull()
  expect(lines.length).toBe(2)
  expect(lines.join()).not.toContain(`\`${short}\``)
})

rigTest(`a name that continues with a plus does not name the shorter worktree`, async (r) => {
  const short = await r.worktree(`fix/foo`, 2)
  expect(await rescue(r, `/elsewhere`, `cp -r src ${short}+backup`)).toEqual([])
  expect(await r.pushed(`fix/foo`)).toBeNull()
})

rigTest(`leaves a worktree that is another active run's working folder`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const active = [{ id: `live`, cwd: path, toolInput: `` }]
  expect(await rescue(r, `/elsewhere`, `cd ${path}`, active)).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(`leaves a worktree another active run's own tool call names`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const active = [{ id: `live`, cwd: `/elsewhere`, toolInput: `cd ${path}` }]
  expect(await rescue(r, `/elsewhere`, `cd ${path}`, active)).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

rigTest(
  `a path only in another active run's tool result does not hold the push back`,
  async (r) => {
    const path = await r.worktree(`fix/a`, 2)
    const content = [{ type: `tool_result`, content: path }]
    const toolInput = claudeToolInput(JSON.stringify({ type: `user`, message: { content } }))
    await rescue(r, `/elsewhere`, `cd ${path}`, [{ id: `live`, cwd: `/elsewhere`, toolInput }])
    expect(await r.pushed(`fix/a`)).toBe(2)
  },
)

rigTest(`an unreadable active run's log holds back a worktree that is not the cwd`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const active = [{ id: `live-run`, cwd: `/elsewhere`, toolInput: null }]
  const lines = await rescue(r, `/elsewhere`, `cd ${path}`, active)
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`not pushed`)
  expect(lines[1]).toContain(`the log of active run live-run could not be read`)
})

rigTest(`an unreadable active run's log does not hold back the run's own cwd`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await rescue(r, path, ``, [{ id: `live-run`, cwd: `/elsewhere`, toolInput: null }])
  expect(await r.pushed(`fix/a`)).toBe(2)
})

rigTest(`leaves a branch whose tip is older than the run's start, with no line`, async (r) => {
  const path = await r.worktree(`fix/a`, 0)
  await r.commitAt(path, `2026-03-01T12:00:00Z`)
  const run = {
    cwd: path,
    startedAt: new Date(`2026-03-01T12:00:01.000Z`),
    toolInput: ``,
    mergeHeads: [],
  }
  expect(await rescueUnpushed(r.ports, ISSUE, run, [])).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

/** A run that started after `path`'s only commit, as the next run on an item does. */
async function laterRun(r: Rig, over: Partial<RescuedRun> = {}) {
  const path = await r.worktree(`fix/a`, 0)
  await r.commitAt(path, `2026-03-01T12:00:00Z`)
  const startedAt = new Date(`2026-03-01T13:00:00.000Z`)
  return {
    path,
    run: {
      cwd: `/elsewhere`,
      startedAt,
      toolInput: ``,
      mergeHeads: [],
      leftBefore: [path],
      ...over,
    },
  }
}

rigTest(
  `pushes an older tip an earlier run left unpushed, though this run names no path`,
  async (r) => {
    const { run } = await laterRun(r)
    expect((await rescueBoth(r.ports, ISSUE, run, [])).unpushed).toEqual([])
    expect(await r.pushed(`fix/a`)).toBe(1)
  },
)

rigTest(
  `names a worktree an earlier run left unpushed when its push is refused again`,
  async (r) => {
    await r.hook(`exit 1`)
    const { path, run } = await laterRun(r)
    expect((await rescueBoth(r.ports, ISSUE, run, [])).unpushed).toEqual([path])
  },
)

rigTest(
  `leaves a worktree an earlier run left unpushed to the active run that uses it`,
  async (r) => {
    const { path, run } = await laterRun(r)
    const active = [{ id: `r2`, cwd: path, toolInput: `` }]
    expect(await rescueBoth(r.ports, ISSUE, run, active)).toEqual({ lines: [], unpushed: [] })
    expect(await r.pushed(`fix/a`)).toBeNull()
  },
)

rigTest(`pushes a tip made in the same second the run started`, async (r) => {
  const path = await r.worktree(`fix/a`, 0)
  await r.commitAt(path, `2026-03-01T12:00:00Z`)
  const run = {
    cwd: path,
    startedAt: new Date(`2026-03-01T12:00:00.700Z`),
    toolInput: ``,
    mergeHeads: [],
  }
  await rescueUnpushed(r.ports, ISSUE, run, [])
  expect(await r.pushed(`fix/a`)).toBe(1)
})

rigTest(`a merged pull request keeps the deleted remote branch deleted`, async (r) => {
  const path = await r.worktree(`fix/a`, 3)
  r.gh.answer = ok(`[{"number":7,"state":"MERGED"}]`)
  const lines = await rescue(r, path)
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(r.gh.calls).toEqual([[
    `gh`,
    `pr`,
    `list`,
    `--repo`,
    `acme/shop`,
    `--head=fix/a`,
    `--state`,
    `all`,
    `--json`,
    `number,headRefOid,state`,
  ]])
  expect(lines[1]).toContain(`pull request #7 already merged`)
  expect(lines[1]).not.toContain(`pushed`)
})

/** A worktree with one commit on a branch called `name`, set by ref as `git branch` refuses it. */
async function oddBranch(r: Rig, name: string): Promise<string> {
  const path = await r.worktree(`fix/odd`, 1)
  await git(path, `update-ref`, `refs/heads/${name}`, `HEAD`)
  await git(path, `symbolic-ref`, `HEAD`, `refs/heads/${name}`)
  await git(path, `update-ref`, `-d`, `refs/heads/fix/odd`)
  return path
}

rigTest(
  `a branch named +main becomes its own branch and leaves the remote main alone`,
  async (r) => {
    const before = await git(r.bare, `rev-parse`, `refs/heads/main`)
    await rescue(r, await oddBranch(r, `+main`))
    expect(await git(r.bare, `rev-parse`, `refs/heads/main`)).toBe(before)
    expect(await r.pushed(`+main`)).toBe(1)
  },
)

rigTest(`a branch named --mirror deletes no remote branch`, async (r) => {
  await git(r.main, `push`, `-q`, `origin`, `main:refs/heads/someone-elses-work`)
  await rescue(r, await oddBranch(r, `--mirror`))
  expect(await r.pushed(`someone-elses-work`)).toBe(0)
  expect(await r.pushed(`--mirror`)).toBe(1)
})

rigTest(`a branch named --no-verify still runs the pre-push hook`, async (r) => {
  await git(r.main, `config`, `push.default`, `current`)
  await r.hook(`echo stopped by the hook >&2; exit 1`)
  const lines = await rescue(r, await oddBranch(r, `--no-verify`))
  expect(await r.pushed(`--no-verify`)).toBeNull()
  expect(lines[1]).toContain(`stopped by the hook`)
})

rigTest(`a failing merged check means no push and names the failed check`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  r.gh.answer = { success: false, code: 1, stdout: ``, stderr: `HTTP 502` }
  const lines = await rescue(r, path)
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`the check for a merged pull request failed`)
  expect(lines[1]).toContain(`exist only in that worktree`)
  expect(lines[1]).toContain(`HTTP 502`)
})

for (const stdout of [`not json`, `{"number":7}`]) {
  rigTest(`an unreadable merged check (${stdout}) means no push`, async (r) => {
    const path = await r.worktree(`fix/a`, 2)
    r.gh.answer = ok(stdout)
    const lines = await rescue(r, path)
    expect(await r.pushed(`fix/a`)).toBeNull()
    expect(lines[1]).toContain(`the check for a merged pull request failed`)
    expect(lines[1]).toContain(`gh did not answer with a list.`)
  })
}

rigTest(`pushes a branch with no origin ref when no pull request merged`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await rescue(r, path)
  expect(await r.pushed(`fix/a`)).toBe(2)
  expect(r.gh.calls.length).toBe(1)
})

rigTest(`pushes a branch whose origin ref is behind when no pull request merged`, async (r) => {
  const path = await r.worktree(`fix/a`, 0)
  // Its own message: two empty commits alike in one second are one commit, on both branches.
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `gated`)
  await git(path, `push`, `-q`, `origin`, `fix/a`)
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `more`)
  const lines = await rescue(r, path)
  expect(await r.pushed(`fix/a`)).toBe(2)
  expect(r.gh.calls.length).toBe(1)
  expect(lines[1]).toContain(`1 commit pushed to origin.`)
})

/** A branch whose pull request merged, with `origin/fix/a` left stale or deleted. */
async function merged(r: Rig, staleRef: boolean, later: boolean) {
  const path = await r.worktree(`fix/a`, 1)
  if (staleRef) await git(path, `push`, `-q`, `origin`, `fix/a`)
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `more`)
  const head = await git(path, `rev-parse`, `HEAD`)
  if (later) await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `after the merge`)
  r.gh.answer = pull(`MERGED`, head)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [] }
  return { path, rescued: await rescueBoth(r.ports, ISSUE, run, []) }
}

for (const staleRef of [true, false]) {
  const ref = staleRef ? `with a stale origin ref` : `with no origin ref`
  rigTest(`says nothing of a branch whose merged pull request holds HEAD, ${ref}`, async (r) => {
    const { rescued } = await merged(r, staleRef, false)
    expect(rescued).toEqual({ lines: [], unpushed: [] })
    expect(await r.pushed(`fix/a`)).toBe(staleRef ? 1 : null)
  })

  rigTest(`leaves commits made after the merge unpushed and names no path, ${ref}`, async (r) => {
    const { rescued } = await merged(r, staleRef, true)
    expect(rescued.lines[1]).toContain(`pull request #7 already merged`)
    expect(rescued.unpushed).toEqual([])
    expect(await r.pushed(`fix/a`)).toBe(staleRef ? 1 : null)
  })
}

rigTest(`treats a merged head it does not have as commits after the merge`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  r.gh.answer = pull(`MERGED`, `b`.repeat(40))
  const lines = await rescue(r, path)
  expect(lines[1]).toContain(`pull request #7 already merged`)
  expect(await r.pushed(`fix/a`)).toBeNull()
})

/** What a rescue of `path` reports as left only on this machine. */
const unpushedOf = async (r: Rig, path: string, active: ActiveRun[] = [], pushMs?: number) => {
  const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput: path, mergeHeads: [] }
  return (await rescueBoth(r.ports, ISSUE, run, active, pushMs)).unpushed
}

rigTest(`names a refused push's worktree as unpushed, and no pushed one`, async (r) => {
  const refused = await r.worktree(`fix/a`, 1)
  const fine = await r.worktree(`fix/b`, 1)
  await r.hook(`grep -q refs/heads/fix/a && exit 1; exit 0`)
  expect(await unpushedOf(r, `${refused} ${fine}`)).toEqual([refused])
})

rigTest(`names a worktree an unreadable active run holds back as unpushed`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  const active = [{ id: `live`, cwd: `/live`, toolInput: null }]
  expect(await unpushedOf(r, path, active)).toEqual([path])
})

rigTest(`names a worktree whose merged check failed as unpushed`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  r.gh.answer = { success: false, code: 1, stdout: ``, stderr: `HTTP 502` }
  expect(await unpushedOf(r, path)).toEqual([path])
})

rigTest(`pushes nothing with a deadline of 0 and names the worktree`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [] }
  const { lines, unpushed } = await rescueBoth(r.ports, ISSUE, run, [], 0)
  expect(unpushed).toEqual([path])
  expect(lines[1]).toContain(`the deadline passed before the push of 1 commit started`)
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(r.gh.calls).toEqual([])
})

rigTest(`leaves a worktree on a detached HEAD`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await git(path, `switch`, `-q`, `--detach`)
  expect(await rescue(r, path, path)).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
})

for (const branch of [`main`, `master`]) {
  rigTest(`leaves a linked worktree on the default branch ${branch}`, async (r) => {
    await git(r.main, `switch`, `-q`, `-c`, `trunk`)
    await git(r.main, `branch`, `-q`, `-f`, branch, `trunk`)
    const path = join(r.home, `worktrees`, branch)
    await git(r.main, `worktree`, `add`, `-q`, path, branch)
    await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `work`)
    const before = await git(r.bare, `rev-parse`, `refs/heads/main`)
    expect(await rescue(r, path, path)).toEqual([])
    expect(await git(r.bare, `rev-parse`, `refs/heads/main`)).toBe(before)
    expect(await r.pushed(branch)).toBe(branch === `main` ? 0 : null)
  })
}

rigTest(`leaves the main checkout even when the run names it`, async (r) => {
  await git(r.main, `switch`, `-q`, `-c`, `fix/in-main`)
  await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `work`)
  expect(await rescue(r, r.main, r.main)).toEqual([])
  expect(await r.pushed(`fix/in-main`)).toBeNull()
})

rigTest(`names a push the pre-push hook refused, with the end of its output`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  await r.hook(`printf 'x%.0s' $(seq 1 900) >&2; echo ' check failed' >&2; exit 1`)
  const lines = await rescue(r, path, path)
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`\`${path}\` on branch \`fix/a\`: the push of 2 commits was refused`)
  expect(lines[1]).toContain(`they exist only in that worktree`)
  expect(lines[1]).toMatch(/check failed/)
  expect(lines[1].split(`Git said: `)[1].length).toBeLessThanOrEqual(300)
})

rigTest(`names a push the remote refused as non-fast-forward and never forces it`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const other = await git(r.main, `commit-tree`, `HEAD^{tree}`, `-p`, `HEAD`, `-m`, `theirs`)
  await git(r.main, `push`, `-q`, `origin`, `${other}:refs/heads/fix/a`)
  const lines = await rescue(r, path, path)
  expect(await git(r.bare, `rev-parse`, `refs/heads/fix/a`)).toBe(other)
  expect(lines[1]).toContain(`was refused`)
  expect(lines[1]).toMatch(/fetch first|non-fast-forward|rejected/)
})

rigTest(`a refused push does not stop the next worktree's push`, async (r) => {
  const refused = await r.worktree(`fix/a`, 1)
  const fine = await r.worktree(`fix/b`, 1)
  await r.hook(`grep -q refs/heads/fix/a && exit 1; exit 0`)
  const lines = await rescue(r, `/elsewhere`, `${refused} ${fine}`)
  expect([await r.pushed(`fix/a`), await r.pushed(`fix/b`)]).toEqual([null, 1])
  expect(lines.length).toBe(3)
})

rigTest(`reports a worktree whose commits cannot be counted`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  await Deno.remove(path, { recursive: true })
  const lines = await rescue(r, path, path)
  expect(lines[1]).toContain(`could not count its unpushed commits`)
})

rigTest(`reports a worktree whose last commit time cannot be read`, async (r) => {
  const path = await r.worktree(`fix/a`, 1)
  const exec: Exec = (argv, options) =>
    argv.includes(`log`)
      ? Promise.resolve({ success: false, code: 128, stdout: ``, stderr: `bad object` })
      : r.ports.exec(argv, options)
  const run = { cwd: path, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [] }
  const lines = await rescueUnpushed({ home: r.home, exec }, ISSUE, run, [])
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`could not read the time of its last commit: bad object`)
})

Deno.test(`reports a missing main checkout instead of throwing`, async () => {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  try {
    const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [] }
    const lines = await rescueUnpushed({ home, exec: runCommand }, ISSUE, run, [])
    expect(lines[0]).toBe(`## Unpushed work`)
    expect(lines[1]).toContain(
      `Could not list the worktrees of ${join(home, `sync`, `code`, `shop`)}`,
    )
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})

Deno.test(`reports a git that throws instead of throwing`, async () => {
  const exec: Exec = () => Promise.reject(new Error(`no git here`))
  const run = { cwd: `/elsewhere`, startedAt: LONG_AGO, toolInput: ``, mergeHeads: [] }
  const lines = await rescueUnpushed({ home: `/h`, exec }, ISSUE, run, [])
  expect(lines[1]).toContain(`no git here`)
})

/** Two worktrees at `/w/a` and `/w/b`, whose push is answered by `push`. */
function deadlineExec(pushes: string[], push: (signal: AbortSignal) => Promise<RunCommandResult>) {
  const porcelain = [`/m`, `/w/a`, `/w/b`].map((path, n) =>
    `worktree ${path}\nHEAD ${`a`.repeat(40)}\nbranch refs/heads/${[`main`, `fix/a`, `fix/b`][n]}\n`
  ).join(`\n`)
  const exec: Exec = (argv, { signal }) => {
    if (argv.includes(`worktree`)) return Promise.resolve(ok(porcelain))
    if (argv.includes(`rev-list`)) return Promise.resolve(ok(`2\n`))
    if (argv.includes(`log`)) return Promise.resolve(ok(`2000000000\n`))
    if (argv[0] === `gh`) return Promise.resolve(ok(`[]`))
    pushes.push(argv[2])
    return push(signal)
  }
  return exec
}

const DEADLINE_RUN = {
  cwd: `/elsewhere`,
  startedAt: LONG_AGO,
  toolInput: `/w/a /w/b`,
  mergeHeads: [],
}

Deno.test(`all pushes share one deadline, and a hanging hook cannot hold the run past it`, async () => {
  const pushes: string[] = []
  // A hook's children hold git's output pipe open, so the result never arrives.
  const exec = deadlineExec(pushes, () => new Promise<never>(() => {}))
  const { lines, unpushed } = await rescueBoth({ home: `/h`, exec }, ISSUE, DEADLINE_RUN, [], 20)
  expect(unpushed).toEqual([`/w/a`, `/w/b`])
  expect(pushes).toEqual([`/w/a`])
  expect(lines.length).toBe(3)
  expect(lines[1]).toContain(`the push of 2 commits did not finish by the deadline`)
  expect(lines[1]).toContain(`may or may not have reached the remote`)
  expect(lines[2]).toContain(`the deadline passed before the push of 2 commits started`)
  expect(lines.join(`\n`)).not.toContain(`refused`)
})

Deno.test(`a push the deadline killed is not reported as refused`, async () => {
  const killed = (signal: AbortSignal) =>
    new Promise<RunCommandResult>((resolve) =>
      signal.addEventListener(
        `abort`,
        () => resolve({ success: false, code: 143, stdout: ``, stderr: `killed` }),
      )
    )
  const exec = deadlineExec([], killed)
  const lines = await rescueUnpushed({ home: `/h`, exec }, ISSUE, DEADLINE_RUN, [], 20)
  expect(lines[1]).toContain(`did not finish by the deadline`)
  expect(lines[1]).not.toContain(`refused`)
})

Deno.test(`a merged check past the deadline means no push`, async () => {
  const pushes: string[] = []
  const exec: Exec = (argv, { signal }) => {
    if (argv[0] === `gh`) return new Promise<never>(() => {})
    return deadlineExec(pushes, () => Promise.resolve(ok(``)))(argv, { signal })
  }
  const lines = await rescueUnpushed({ home: `/h`, exec }, ISSUE, DEADLINE_RUN, [], 20)
  expect(pushes).toEqual([])
  expect(lines[1]).toContain(`The check did not finish by the deadline.`)
})

Deno.test(`beforeDeadline answers null at once when the deadline has passed`, async () => {
  let started = false
  const start = () => {
    started = true
    return Promise.resolve(ok(``))
  }
  expect(await beforeDeadline(AbortSignal.abort(), start)).toBeNull()
  expect(started).toBe(false)
})

Deno.test(`parseWorktrees reads paths and branches, and no branch on a detached HEAD`, () => {
  const head = `a`.repeat(40)
  expect(
    parseWorktrees(
      `worktree /m\nHEAD ${head}\nbranch refs/heads/main\n\nworktree /w\nHEAD ${head}\ndetached\n\n`,
    ),
  ).toEqual([
    { path: `/m`, head, branch: `main` },
    { path: `/w`, head, branch: undefined },
  ])
})

// rescueRun: the database glue, on a fake `sql` that answers the running runs and records inserts.

interface FakeSql {
  sql: postgres.Sql
  /** The values of every query, in order. */
  queries: { text: string; values: unknown[] }[]
}

/** A fake `sql`: a SELECT answers `running` (or throws `null` as an error), an INSERT `insert`. */
function fakeSql(
  running: { id: string; cwd: string; provider?: Provider }[] | null,
  insert: () => Promise<unknown> = () => Promise.resolve([]),
): FakeSql {
  const queries: FakeSql[`queries`] = []
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join(`$`)
    queries.push({ text, values })
    if (!text.includes(`SELECT`)) return insert()
    return running ? Promise.resolve(running) : Promise.reject(new Error(`db down`))
  }
  return { sql: sql as unknown as postgres.Sql, queries }
}

const NOW = new Date(`2026-11-19T00:00:00.000Z`)
const RUN_ID = `0193a000-0000-7000-8000-000000000001`

/** The notes `rescueRun` recorded: each insert's run id, kind and detail. */
const notes = (fake: FakeSql) =>
  fake.queries.filter(({ text }) => text.includes(`INSERT`)).map(({ values }) => ({
    run: values[1],
    at: values[2],
    kind: values[3],
    detail: values[4],
  }))

rigTest(`rescueRun pushes the run's own worktree and records one note per line`, async (r) => {
  const path = await r.worktree(`fix/a`, 0)
  await git(path, `push`, `-q`, `origin`, `fix/a`)
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `one`)
  await git(path, `commit`, `-q`, `--allow-empty`, `-m`, `two`)
  const fake = fakeSql([])
  const asked: string[] = []
  const deps = {
    ...r.ports,
    sql: fake.sql,
    now: () => NOW,
    readEvents: (id: string) => {
      asked.push(id)
      return Promise.resolve(``)
    },
  }
  const lines = await rescueRun(deps, { id: RUN_ID, cwd: path, startedAt: LONG_AGO }, ISSUE, [])
  const line = `- \`${path}\` on branch \`fix/a\`: 2 commits pushed to origin.`
  expect(lines).toEqual([`## Unpushed work`, line])
  expect(await r.pushed(`fix/a`)).toBe(2)
  expect(fake.queries[0].text).toContain(`worker_node IS NULL AND place = $`)
  expect(fake.queries[0].values).toEqual([RunStatus.Running, RUN_ID, RunPlace.Local])
  expect(asked).toEqual([RUN_ID])
  expect(notes(fake)).toEqual([{ run: RUN_ID, at: NOW, kind: RunEventKind.Note, detail: line }])
})

rigTest(`rescueRun leaves a worktree a running run's log names`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const fake = fakeSql([{ id: `live`, cwd: `/elsewhere` }])
  const logs: Record<string, string> = { [RUN_ID]: toolCall(`cd ${path}`), live: toolCall(path) }
  const deps = {
    ...r.ports,
    sql: fake.sql,
    now: () => NOW,
    readEvents: (id: string) => Promise.resolve(logs[id]),
  }
  const run = { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO }
  expect(await rescueRun(deps, run, ISSUE, [])).toEqual([])
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(notes(fake)).toEqual([])
})

rigTest(`rescueRun holds back when a running run's log cannot be read`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const fake = fakeSql([{ id: `live`, cwd: `/elsewhere` }])
  const readEvents = (id: string) =>
    id === `live` ? Promise.reject(new Error(`gone`)) : Promise.resolve(toolCall(`cd ${path}`))
  const deps = { ...r.ports, sql: fake.sql, now: () => NOW, readEvents }
  const lines = await rescueRun(
    deps,
    { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO },
    ISSUE,
    [],
  )
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`the log of active run live could not be read`)
})

rigTest(`rescueRun counts running runs it cannot list as one unreadable run`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const fake = fakeSql(null)
  const deps = {
    ...r.ports,
    sql: fake.sql,
    now: () => NOW,
    readEvents: () => Promise.resolve(toolCall(`cd ${path}`)),
  }
  const lines = await rescueRun(
    deps,
    { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO },
    ISSUE,
    [],
  )
  expect(await r.pushed(`fix/a`)).toBeNull()
  expect(lines[1]).toContain(`the log of active run unknown could not be read`)
})

rigTest(`rescueRun with its own log unreadable checks only its cwd and says so`, async (r) => {
  const named = await r.worktree(`fix/named`, 2)
  const cwd = await r.worktree(`fix/cwd`, 1)
  const fake = fakeSql([])
  const deps = {
    ...r.ports,
    sql: fake.sql,
    now: () => NOW,
    readEvents: () => Promise.resolve(null),
  }
  const lines = await rescueRun(deps, { id: RUN_ID, cwd, startedAt: LONG_AGO }, ISSUE, [])
  expect(await r.pushed(`fix/cwd`)).toBe(1)
  expect(await r.pushed(`fix/named`)).toBeNull()
  expect(lines.join(`\n`)).not.toContain(named)
  expect(lines.at(-1)).toBe(
    `- The log of this run could not be read, so only its working folder \`${cwd}\` was checked.`,
  )
  expect(notes(fake).map(({ detail }) => detail)).toEqual(lines.slice(1))
})

rigTest(`rescueRun with its own log unreadable and nothing to push still says so`, async (r) => {
  const fake = fakeSql([])
  const deps = {
    ...r.ports,
    sql: fake.sql,
    now: () => NOW,
    readEvents: () => Promise.resolve(null),
  }
  const lines = await rescueRun(
    deps,
    { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO },
    ISSUE,
    [],
  )
  expect(lines[0]).toBe(`## Unpushed work`)
  expect(lines.length).toBe(2)
  expect(lines[1]).toContain(`The log of this run could not be read`)
})

rigTest(`rescueRun returns its lines when a note cannot be recorded`, async (r) => {
  const path = await r.worktree(`fix/a`, 2)
  const fake = fakeSql([], () => Promise.reject(new Error(`db down`)))
  const deps = { ...r.ports, sql: fake.sql, now: () => NOW, readEvents: () => Promise.resolve(``) }
  const lines = await rescueRun(deps, { id: RUN_ID, cwd: path, startedAt: LONG_AGO }, ISSUE, [])
  expect(lines[1]).toContain(`2 commits pushed to origin.`)
})

/** The recorded logs of the providers other than Claude Code; `tree` is how each names `path`. */
const RECORDED = [
  {
    log: `Codex log that names it only relatively`,
    provider: Provider.Codex,
    events: codexRelativeLog,
    tree: () => `worktrees/fix/a`,
  },
  {
    log: `Codex log with a file change and an absolute path`,
    provider: Provider.Codex,
    events: codexAbsoluteLog,
    tree: (path: string) => path,
  },
  {
    log: `Antigravity log`,
    provider: Provider.Antigravity,
    events: agyWorktreeLog,
    tree: (path: string) => path,
  },
]

for (const { log, provider, events, tree } of RECORDED) {
  rigTest(`rescueRun pushes and names the worktree of a ${log}`, async (r) => {
    const path = await r.worktree(`fix/a`, 2)
    // One commit more: with as many, both branches can hold the same commits, and the push of
    // `fix/a` would leave nothing to push here even when this worktree counts.
    const quoted = await r.worktree(`fix/other`, 3)
    const fake = fakeSql([])
    const readEvents = () => Promise.resolve(events(tree(path), quoted))
    const deps = { ...r.ports, sql: fake.sql, now: () => NOW, readEvents }
    const run = { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO, provider }
    expect(await rescueRun(deps, run, ISSUE, [])).toEqual([
      `## Unpushed work`,
      `- \`${path}\` on branch \`fix/a\`: 2 commits pushed to origin.`,
    ])
    expect(await r.pushed(`fix/other`)).toBeNull()
  })

  rigTest(`rescueRun leaves a worktree a running run's ${log} names`, async (r) => {
    const path = await r.worktree(`fix/a`, 2)
    const fake = fakeSql([{ id: `live`, cwd: `/elsewhere`, provider }])
    const readEvents = (id: string) =>
      Promise.resolve(id === `live` ? events(tree(path), `/nowhere`) : toolCall(`cd ${path}`))
    const deps = { ...r.ports, sql: fake.sql, now: () => NOW, readEvents }
    const run = { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO }
    expect(await rescueRun(deps, run, ISSUE, [])).toEqual([])
    expect(await r.pushed(`fix/a`)).toBeNull()
  })
}

for (
  const [name, provider, text] of [
    [`in no shape its reader knows`, Provider.Claude, codexRelativeLog(`x`, `y`)],
    [`of a provider with no agent`, 9 as Provider, toolCall(`ls`)],
  ] as const
) {
  rigTest(`rescueRun counts a log ${name} as unreadable`, async (r) => {
    const fake = fakeSql([])
    const deps = {
      ...r.ports,
      sql: fake.sql,
      now: () => NOW,
      readEvents: () => Promise.resolve(text),
    }
    const run = { id: RUN_ID, cwd: `/elsewhere`, startedAt: LONG_AGO, provider }
    const lines = await rescueRun(deps, run, ISSUE, [])
    expect(lines.at(-1)).toContain(`The log of this run could not be read`)
  })
}
