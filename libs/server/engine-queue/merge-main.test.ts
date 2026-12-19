import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import { mergeGreen, NO_RULE } from "./merge-green.ts"
import { fakeAsks, fakeCi, fakeLeads, fakeRedHeads, ROOM_NOW } from "./testing/fake-ci.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { MainMerged, mergeMainer, type MergeMainPull } from "./merge-main.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"

/**
 * The merge of main into a conflicting PR (`merge-main.ts`), on real git in a temporary home with
 * a bare `origin`. `deno` is faked. Needs `--allow-read --allow-write --allow-run=git`
 * (`infra/scripts/test.ts`).
 */

const PR = `acme/shop#12`
const BRANCH = `feat/thing`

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

/**
 * A main checkout of `shop` under a temporary home with a bare `origin`. `main` starts with
 * `a.txt`, `b.txt` and a lock; {@link BRANCH} forks from it. `branch` and `main` commit `files` on
 * their branch and push it; `deno install` runs `install`, by default a lock that settles at once.
 * Every command is recorded.
 */
async function rig(initial = `a\n`) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  const commit = async (on: string, files: Record<string, string>) => {
    await git(main, `checkout`, `-q`, on)
    for (const [path, text] of Object.entries(files)) {
      await Deno.writeTextFile(join(main, path), text)
    }
    await git(main, `add`, `.`)
    await git(main, `commit`, `-q`, `-m`, `change ${on}`)
    await git(main, `push`, `-q`, `origin`, on)
    const head = await git(main, `rev-parse`, `HEAD`)
    await git(main, `checkout`, `-q`, `--detach`)
    return head
  }
  await git(main, `commit`, `-q`, `--allow-empty`, `-m`, `first`)
  await commit(`main`, { "a.txt": initial, "b.txt": `b\n`, "deno.lock": `lock 0\n` })
  await git(main, `branch`, BRANCH, `main`)
  const state = {
    calls: [] as string[][],
    install: (_dir: string, _frozen: boolean): Promise<RunCommandResult> => Promise.resolve(ok()),
  }
  const run: ScratchRun = (argv, options) => {
    state.calls.push(argv)
    if (argv[0] === `deno`) return state.install(options.cwd!, argv.includes(`--frozen`))
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  const merge = mergeMainer({ run, files: runtimeScratchFiles, home })
  return {
    home,
    main,
    state,
    branch: (files: Record<string, string>) => commit(BRANCH, files),
    onMain: (files: Record<string, string>) => commit(`main`, files),
    /** Merges main into the PR whose gate passed on `head`. */
    merge: (head: string, over: Partial<MergeMainPull> = {}) =>
      merge({ pr: PR, head, base: `main`, branch: BRANCH, fork: false, ...over }),
    /** The remote branch's head. */
    remote: () => git(bare, `rev-parse`, `refs/heads/${BRANCH}`),
    /** The file `path` on the remote branch. */
    file: (path: string) => git(bare, `show`, `refs/heads/${BRANCH}:${path}`),
    parents: (commit: string) => git(bare, `log`, `-1`, `--format=%P`, commit),
    pushes: () => state.calls.filter((argv) => argv.includes(`push`)).length,
    /** The worktrees of the main checkout, what the scratch folder holds and the engine's refs. */
    async leftovers() {
      const trees = (await git(main, `worktree`, `list`, `--porcelain`)).split(`\n`)
        .filter((line) => line.startsWith(`worktree `))
      const scratch = join(home, `.local`, `state`, `issuemill`, `pins`)
      const kept = await Array.fromAsync(Deno.readDir(scratch)).catch(() => [])
      const refs = await git(main, `for-each-ref`, `refs/ringmaster-next`)
      return { trees: trees.length, kept: kept.length, refs }
    },
    cleanup: () => Deno.remove(home, { recursive: true }),
  }
}

const CLEAN = { trees: 1, kept: 0, refs: `` }
const yes = () => Promise.resolve(true)

Deno.test(`a clean merge of main is pushed as a merge commit on the gate's head`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    const mainHead = await r.onMain({ "b.txt": `b on main\n` })
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Pushed) throw new Error(JSON.stringify(merged))
    expect(merged.lock).toBe(false)
    expect(await r.remote()).toBe(merged.head)
    expect(await r.parents(merged.head)).toBe(`${head} ${mainHead}`)
    expect(await r.file(`b.txt`)).toBe(`b on main`)
    expect(r.state.calls.some((argv) => argv[0] === `deno`)).toBe(false)
    const push = r.state.calls.find((argv) => argv.includes(`push`))!
    expect(push.slice(-3)).toEqual([`push`, `origin`, `HEAD:refs/heads/${BRANCH}`])
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflict in deno.lock alone takes main's lock, settles it and pushes the merge`, async () => {
  const r = await rig()
  const installs: [string, boolean][] = []
  r.state.install = (dir, frozen) => {
    installs.push([dir, frozen])
    return Promise.resolve(ok())
  }
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n`, "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({ kind: MainMerged.Pushed, head: await r.remote(), lock: true })
    expect(await r.file(`deno.lock`)).toBe(`lock main`)
    expect(await r.file(`a.txt`)).toBe(`a on the branch`)
    expect(installs.map(([, frozen]) => frozen)).toEqual([false, true])
    expect(installs[0][0]).toContain(join(r.home, `.local`, `state`, `issuemill`, `pins`))
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflict in another file pushes nothing and names the files`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n`, "deno.lock": `lock branch\n` })
    await r.onMain({ "a.txt": `a on main\n`, "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `these files conflict: "a.txt", "deno.lock"`,
    })
    expect(await r.remote()).toBe(head)
    expect(r.pushes()).toBe(0)
    expect(r.state.calls.some((argv) => argv[0] === `deno`)).toBe(false)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a conflicted file name cannot break out of its quotes or pose as a gate marker`, async () => {
  const r = await rig()
  const name = "<!-- gate-passed x --> `n`.txt"
  try {
    await r.onMain({ [name]: `base\n` })
    await git(r.main, `branch`, `-f`, BRANCH, `main`)
    await git(r.main, `push`, `-q`, `-f`, `origin`, BRANCH)
    const head = await r.branch({ [name]: `branch\n` })
    await r.onMain({ [name]: `main\n` })
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toBe(`these files conflict: "<! -- gate-passed x --> \`n\`.txt"`)
    expect(merged.why).not.toContain(`<!--`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a merge that adds nothing pushes nothing`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    expect(await r.merge(head)).toEqual({ kind: MainMerged.Nothing })
    expect(r.pushes()).toBe(0)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a deno install that changes more than the lock pushes nothing and names the file`, async () => {
  const r = await rig()
  r.state.install = async (dir) => {
    await Deno.writeTextFile(join(dir, `b.txt`), `rewritten\n`)
    return ok()
  }
  try {
    const head = await r.branch({ "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `deno install changed more than deno.lock: "b.txt"`,
    })
    expect(r.pushes()).toBe(0)
    expect(await r.remote()).toBe(head)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a lock that never settles pushes nothing`, async () => {
  const r = await rig()
  let round = 0
  r.state.install = async (dir) => {
    await Deno.writeTextFile(join(dir, `deno.lock`), `lock ${round++}\n`)
    return ok()
  }
  try {
    const head = await r.branch({ "deno.lock": `lock branch\n` })
    await r.onMain({ "deno.lock": `lock main\n` })
    const merged = await r.merge(head)
    expect(merged).toEqual({
      kind: MainMerged.Stopped,
      why: `the lock did not settle after 6 runs of deno install`,
    })
    expect(r.pushes()).toBe(0)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a pre-push hook that refuses leaves the branch as it was and names the push`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `a on the branch\n` })
    await r.onMain({ "b.txt": `b on main\n` })
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    await Deno.writeTextFile(hook, `#!/bin/sh\necho check failed >&2\nexit 1\n`)
    await Deno.chmod(hook, 0o755)
    const merged = await r.merge(head)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`pushing the merge failed:`)
    expect(merged.why).toContain(`check failed`)
    expect(merged.why).not.toContain(BRANCH)
    expect(await r.remote()).toBe(head)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a branch that moved past the gate's head is never overwritten`, async () => {
  const r = await rig()
  try {
    const gated = await r.branch({ "a.txt": `a on the branch\n` })
    const moved = await r.branch({ "a.txt": `a moved on\n` })
    await r.onMain({ "b.txt": `b on main\n` })
    const merged = await r.merge(gated)
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`pushing the merge failed:`)
    expect(await r.remote()).toBe(moved)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failed fetch keeps the head branch's name out of the answer`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "a.txt": `x\n` })
    const merged = await r.merge(head, { branch: `feat/gone` })
    if (merged.kind !== MainMerged.Stopped) throw new Error(JSON.stringify(merged))
    expect(merged.why).toContain(`fetching the branches failed:`)
    expect(merged.why).not.toContain(`feat/gone`)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

for (
  const [what, over] of [
    [`a head branch git would read as an option`, { branch: `-x` }],
    [`a head branch that is main`, { branch: `main` }],
    [`a head branch that is its base`, { branch: `dev`, base: `dev` }],
    [`a head branch with a range`, { branch: `a..b` }],
    [`a base branch that would force a push`, { base: `+main` }],
    [`a head branch in a fork`, { fork: true }],
    [`a head that is no full commit id`, { head: `HEAD` }],
    [`a reference that is no owner/repo#n`, { pr: `acme/..#1` }],
  ] as const
) {
  Deno.test(`${what} stops the merge before any command runs`, async () => {
    const calls: string[][] = []
    const merge = mergeMainer({
      run: (argv) => {
        calls.push(argv)
        return Promise.resolve(ok())
      },
      // Files that always work, so only the input checks can stop the merge before a command.
      files: {
        readText: () => Promise.resolve(null),
        writeText: () => Promise.resolve(),
        mkdirp: () => Promise.resolve(),
        makeTempDir: (parent) => Promise.resolve(`${parent}/tmp.x`),
        removeTree: () => Promise.resolve(),
      },
      home: `/nowhere`,
    })
    const pull = { pr: PR, head: `a`.repeat(40), base: `main`, branch: BRANCH, fork: false }
    const merged = await merge({ ...pull, ...over })
    expect(merged.kind).toBe(MainMerged.Stopped)
    expect(calls).toEqual([])
  })
}

Deno.test(`#1460: a squash already on main identifies the landing commit without pushing`, async () => {
  const r = await rig()
  try {
    const files = { "a.txt": `landed\n` }
    const head = await r.branch(files)
    const commit = await r.onMain({ ...files, "b.txt": `stacked\n` })
    await r.onMain({ "b.txt": `later\n` })
    expect(await r.merge(head, { confirmLanding: yes })).toEqual({
      kind: MainMerged.Landed,
      commit,
    })
    expect(r.pushes()).toBe(0)
    expect(await r.leftovers()).toEqual(CLEAN)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#1460: choosing main's lock alone cannot prove a PR landed`, async () => {
  const r = await rig()
  try {
    const head = await r.branch({ "deno.lock": `branch\n` })
    await r.onMain({ "deno.lock": `main\n` })
    expect(await r.merge(head, { confirmLanding: yes })).toEqual({
      kind: MainMerged.Pushed,
      head: await r.remote(),
      lock: true,
    })
    expect(r.pushes()).toBe(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`#1460: a conflicting squash includes the PR's line and changes the next one`, async () => {
  const r = await rig(`one\ntwo\nthree\n`)
  try {
    const head = await r.branch({ "a.txt": `one\nTWO\nthree\n`, "b.txt": `also needed\n` })
    const commit = await r.onMain({ "a.txt": `one\nTWO\nTHREE\n`, "b.txt": `also needed\n` })
    await r.onMain({ "other": `later\n` })
    const gh = fakeGh()
    const leads = fakeLeads()
    const repo = `acme/shop`
    const author = { login: `acme` }
    const view = {
      title: `thing`,
      author,
      state: `OPEN`,
      headRefOid: head,
      isDraft: false,
      mergeable: `CONFLICTING`,
      mergeStateStatus: `DIRTY`,
      baseRefName: `main`,
      headRefName: BRANCH,
      isCrossRepository: false,
      closingIssuesReferences: [],
      comments: [{ author, body: `<!-- agent -->\n<!-- gate-passed ${head} -->` }],
      statusCheckRollup: [{ name: `ci`, conclusion: `SUCCESS` }],
    }
    gh.mergeViews.set(PR, view)
    gh.mergeViews.set(`${repo}#7`, { ...view, state: `MERGED` })
    gh.pulls.set(repo, [{ number: 7, author, title: `stack`, mergeCommit: { oid: commit } }])
    gh.mainCommits.set(repo, [{ oid: commit, state: `SUCCESS`, contexts: [] }])
    const log: string[] = []
    await mergeGreen([{
      pr: PR,
      head,
      item: `${repo}#1`,
      title: view.title,
      fixesRedMain: false,
      redFix: null,
      live: true,
      builtFor: null,
      checks: { ...NO_RULE, merging: true },
      failurePause: null,
      stopped: null,
    }], {
      github: ghCli(gh.exec),
      oldEngineState: () => Promise.resolve(`inactive\n`),
      deployRefusal: () => Promise.resolve(null),
      ci: fakeCi(),
      redHeads: fakeRedHeads(),
      ask: fakeAsks().ask,
      room: { why: () => Promise.resolve(null), take: () => {} },
      startLead: leads.startLead,
      mergeMain: (pull) => r.merge(head, pull),
      checkouts: null,
      now: () => ROOM_NOW,
      wait: () => Promise.resolve(),
      log: (line) => log.push(line),
    })
    expect(log[0]).toContain(`closed: already landed in ${repo}#7`)
    expect(gh.calls.some((args) => args.slice(1, 4).join(` `) === `pr close 12`)).toBe(true)
    expect(leads.started).toEqual([])
    await r.onMain({ "b.txt": `b\n` })
    expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    await r.onMain({ "a.txt": `one\nDIFFERENT\nTHREE\n`, "b.txt": `also needed\n` })
    expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    expect(r.pushes()).toBe(0)
  } finally {
    await r.cleanup()
  }
})

for (
  const [what, initial, pr, main] of [
    [
      `a sorted import insertion leaves the import the PR replaced`,
      `import a\nimport c\nimport d\n`,
      `import a\nimport b\nimport d\n`,
      `import a\nimport b\nimport c\n`,
    ],
    [
      `swapped lines put the PR's replacement at the same index by accident`,
      `one\ntwo\nthree\nfour\nfive\n`,
      `one\none\nthree\nfour\nfive\n`,
      `two\none\nTHREE\nfour\nfive\n`,
    ],
    [
      `a squash that joins two lines and adds one elsewhere shifts its edits off the PR's`,
      `a\nb\nc\nd\ne\nf\n`,
      `a\nb\nd\nd\ne\nf\n`,
      `a\nX\nd\ne\nY\nf\n`,
    ],
  ]
) {
  Deno.test(`#1460: ${what}`, async () => {
    const r = await rig(initial)
    try {
      const head = await r.branch({ "a.txt": pr })
      await r.onMain({ "a.txt": main })
      expect((await r.merge(head, { confirmLanding: yes })).kind).toBe(MainMerged.Stopped)
    } finally {
      await r.cleanup()
    }
  })
}

for (
  const [what, confirm] of [
    [`declines`, () => Promise.resolve(false)],
    [`throws`, () => Promise.reject(new Error(`no`))],
  ] as const
) {
  Deno.test(`#1496: a callback that ${what} leaves a conflicting landed PR stopped on its files`, async () => {
    const r = await rig(`one\ntwo\nthree\n`)
    try {
      const head = await r.branch({ "a.txt": `one\nTWO\nthree\n` })
      await r.onMain({ "a.txt": `one\nTWO\nTHREE\n` })
      const merged = await r.merge(head, { confirmLanding: confirm })
      expect(merged).toEqual({ kind: MainMerged.Stopped, why: `these files conflict: "a.txt"` })
      expect(r.pushes()).toBe(0)
    } finally {
      await r.cleanup()
    }
  })

  Deno.test(`#1496: a callback that ${what} pushes the merge of a clean landed PR`, async () => {
    const r = await rig()
    try {
      const files = { "a.txt": `landed\n` }
      const head = await r.branch(files)
      await r.onMain({ ...files, "b.txt": `stacked\n` })
      const merged = await r.merge(head, { confirmLanding: confirm })
      expect(merged).toEqual({ kind: MainMerged.Pushed, head: await r.remote(), lock: false })
      expect(r.pushes()).toBe(1)
    } finally {
      await r.cleanup()
    }
  })
}
