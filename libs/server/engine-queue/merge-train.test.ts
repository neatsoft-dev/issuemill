import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { dirname, join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { ghCli, type MainCommit } from "./github.ts"
import { mergeCleanups, PENDING_CLEANUPS_KEY } from "./merge-cleanup.ts"
import { isMergeTrain, requiresMergeCommit, TRAIN_MARKER } from "./gate-sweep.ts"
import {
  type CheckRule,
  MergeAct,
  type MergeCandidate,
  type MergeDeps,
  mergeGreen,
  RedAct,
  verdict,
} from "./merge-green.ts"
import { type MainMerge, MainMerged, type MergeMain, type MergeMainPull } from "./merge-main.ts"
import {
  type AssembledTrain,
  hasConvergentSameFileEdit,
  MAX_TRAIN_CANCELLED_CLOSES,
  MAX_TRAIN_MERGE_FAILURES,
  MAX_TRAIN_PENDING_MS,
  MAX_TRAIN_PRS,
  MAX_TRAIN_REFRESHES,
  MAX_TRAIN_RESERVE_MS,
  mergeTrainer,
  type MergeTrainGit,
  parseTrainBody,
  TRAIN_REFRESH_MARKER,
  trainBody,
} from "./merge-train.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"
import {
  fakeCi,
  fakeLeads,
  fakeRedHeads,
  pipelineUrl,
  ROOM_NOW,
  roomOf,
} from "./testing/fake-ci.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { inputs } from "./testing/inputs.ts"

const REPO = `acme/shop`
const H1 = `1`.repeat(40)
const H2 = `2`.repeat(40)
const H3 = `3`.repeat(40)
const TRAIN_HEAD = `9`.repeat(40)
const BASE_SHA = `c`.repeat(40)
const GREEN_MAIN: MainCommit[] = [{ oid: BASE_SHA, state: `SUCCESS`, contexts: [] }]
const RED_MAIN: MainCommit[] = [{
  oid: BASE_SHA,
  state: `FAILURE`,
  contexts: [{ context: `ci/woodpecker/push/ci`, state: `FAILURE`, targetUrl: null }],
}]
const RULE: CheckRule = {
  required: [`ci/woodpecker/pr/ci`],
  withoutCi: false,
  merging: true,
  mergeAll: false,
}

const passed = (head: string, createdAt = `2026-12-01T00:00:00Z`) => ({
  author: { login: `acme` },
  body: `<!-- agent -->\nGate passed.\n<!-- gate-passed ${head} -->`,
  createdAt,
})
const status = (context: string, state = `SUCCESS`) => ({ context, state })
const closing = (number: number, repo = REPO) => {
  const [owner, name] = repo.split(`/`)
  return { number, repository: { name, owner: { login: owner } } }
}

function prView(head: string, branch: string, over: Record<string, unknown> = {}) {
  return {
    title: `feat: ${branch}`,
    author: { login: `acme` },
    state: `OPEN`,
    headRefOid: head,
    isDraft: false,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `BEHIND`,
    baseRefName: `main`,
    headRefName: branch,
    isCrossRepository: false,
    closingIssuesReferences: [],
    labels: [],
    comments: [passed(head)],
    statusCheckRollup: [status(`ci/woodpecker/pr/ci`)],
    body: ``,
    ...over,
  }
}

function cand(
  n: number,
  head: string,
  passedAt = `2026-12-01T00:0${n}:00Z`,
  over: Partial<MergeCandidate> = {},
): MergeCandidate {
  const pr = `${REPO}#${n}`
  return {
    pr,
    head,
    item: pr,
    title: `feat: pr ${n}`,
    passedAt,
    fixesRedMain: false,
    redFix: null,
    builtFor: null,
    checks: RULE,
    stopped: null,
    ...over,
  }
}

interface FakeTrainGit {
  git: MergeTrainGit
  assembled: Parameters<MergeTrainGit[`assemble`]>[0][]
  verified: Parameters<MergeTrainGit[`verify`]>[0][]
  refreshed: Parameters<MergeTrainGit[`refresh`]>[0][]
  assembleResult?: (spec: Parameters<MergeTrainGit[`assemble`]>[0]) => AssembledTrain | null
  verifyResult?: { ok: true } | { ok: false; reason: string }
  refreshResult?: { ok: true; head: string } | { ok: false; reason: string }
}

function fakeTrainGit(over: Partial<FakeTrainGit> = {}): FakeTrainGit {
  const state: FakeTrainGit = {
    assembled: [],
    verified: [],
    refreshed: [],
    ...over,
    git: {
      assemble(spec) {
        state.assembled.push(spec)
        if (state.assembleResult) return Promise.resolve(state.assembleResult(spec))
        if (spec.candidates.length < 2) return Promise.resolve(null)
        return Promise.resolve({
          head: TRAIN_HEAD,
          baseSha: BASE_SHA,
          included: [...spec.candidates],
          skipped: [],
        })
      },
      verify(spec) {
        state.verified.push(spec)
        return Promise.resolve(state.verifyResult ?? { ok: true })
      },
      refresh(spec) {
        state.refreshed.push(spec)
        return Promise.resolve(state.refreshResult ?? { ok: true, head: `8`.repeat(40) })
      },
    },
  }
  return state
}

function harness(trainGit?: FakeTrainGit) {
  const gh = fakeGh()
  gh.mainCommits.set(REPO, GREEN_MAIN)
  gh.closingPulls.set(REPO, [])
  const heads = fakeRedHeads()
  const ci = fakeCi()
  const leads = fakeLeads()
  const logs: string[] = []
  const mainCalls: MergeMainPull[] = []
  const mergeMain: MergeMain = (pull) => {
    mainCalls.push(pull)
    return Promise.resolve<MainMerge>({
      kind: MainMerged.Pushed,
      head: `7`.repeat(40),
      lock: false,
    })
  }
  const deps = (over: Partial<MergeDeps> = {}): MergeDeps => ({
    manualOnly: () => Promise.resolve(false),
    github: ghCli(gh.exec),
    oldEngineState: () => Promise.resolve(`inactive`),
    deployRefusal: () => Promise.resolve(null),
    ci,
    redHeads: heads,
    room: roomOf(),
    startLead: leads.startLead,
    mergeMain,
    mergeTrain: trainGit?.git,
    checkouts: null,
    now: () => ROOM_NOW,
    wait: () => Promise.resolve(),
    log: (line) => logs.push(line),
    ...over,
  })
  return { gh, heads, ci, leads, logs, mainCalls, deps }
}

const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=test@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]

async function gitCmd(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

async function gitRig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await gitCmd(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await gitCmd(main, `init`, `-q`, `-b`, `main`)
  await gitCmd(main, `remote`, `add`, `origin`, bare)
  const commit = async (branch: string, files: Record<string, string>, from?: string) => {
    if (from) await gitCmd(main, `checkout`, `-q`, `-B`, branch, from)
    else await gitCmd(main, `checkout`, `-q`, branch)
    for (const [path, text] of Object.entries(files)) {
      const file = join(main, path)
      await Deno.mkdir(dirname(file), { recursive: true })
      await Deno.writeTextFile(file, text)
    }
    await gitCmd(main, `add`, `-A`)
    await gitCmd(main, `commit`, `-q`, `-m`, `change ${branch}`)
    await gitCmd(main, `push`, `-q`, `origin`, branch)
    const sha = await gitCmd(main, `rev-parse`, `HEAD`)
    await gitCmd(main, `checkout`, `-q`, `--detach`)
    return sha
  }
  await gitCmd(main, `commit`, `-q`, `--allow-empty`, `-m`, `init`)
  const base0 = await commit(`main`, { "a.txt": `a0\n`, "b.txt": `b0\n`, "c.txt": `c0\n` })
  const run: ScratchRun = (argv, { signal, cwd }) => {
    const cmd = argv[0] === `git`
      ? [`git`, ...IDENTITY, ...argv.slice(1)]
      : argv[0] === `timeout` && argv[3] === `git`
      ? [...argv.slice(0, 4), ...IDENTITY, ...argv.slice(4)]
      : argv
    return runCommand(cmd, { signal, ...(cwd ? { cwd } : {}) })
  }
  const ports = { run, files: runtimeScratchFiles, home, withoutCi: () => Promise.resolve(false) }
  return {
    home,
    main,
    bare,
    base0,
    commit,
    ports,
    cleanup: async () => {
      setInstall(TEST_INSTALL)
      await Deno.remove(home, { recursive: true }).catch(() => {})
    },
  }
}

Deno.test(`single CLEAN PR merges immediately via squash with no train`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })

  await mergeGreen([cand(1, H1)], deps())

  expect(train.assembled).toEqual([])
  expect(gh.createdPulls).toEqual([])
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c.includes(`--squash`)))
    .toBe(true)
})

Deno.test(`two or more BEHIND PRs form a merge train oldest-first with exact Closes lines`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  gh.mergeViews.set(
    `${REPO}#1`,
    prView(H1, `feat/one`, {
      closingIssuesReferences: [closing(10), closing(99, `acme/other`)],
    }),
  )
  gh.mergeViews.set(
    `${REPO}#2`,
    prView(H2, `feat/two`, { closingIssuesReferences: [closing(20)] }),
  )
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
  gh.restIssues.set(`${REPO}#10`, {
    number: 10,
    state: `open`,
    repository_url: `https://api.github.com/repos/${REPO}`,
  })
  gh.restIssues.set(`${REPO}#20`, {
    number: 20,
    state: `open`,
    repository_url: `https://api.github.com/repos/${REPO}`,
  })

  await mergeGreen([
    cand(2, H2, `2026-12-01T00:05:00Z`, { item: `${REPO}#20` }),
    cand(1, H1, `2026-12-01T00:01:00Z`, { item: `${REPO}#10` }),
  ], deps())

  expect(train.assembled).toHaveLength(1)
  expect(train.assembled[0].candidates.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
  expect(gh.createdPulls).toHaveLength(1)
  const created = gh.createdPulls[0]
  expect(created.title).toBe(`[Train] Merge 2 reviewed PRs`)
  expect(created.head.startsWith(`train/`)).toBe(true)
  expect(created.body.startsWith(`<!-- agent -->\n${TRAIN_MARKER}\n`)).toBe(true)
  expect(created.body).toContain(`- #1 at ${H1}`)
  expect(created.body).toContain(`- #2 at ${H2}`)
  expect(created.body).toContain(`Closes #10`)
  expect(created.body).toContain(`Closes #20`)
  expect(created.body).not.toContain(`Closes #99`)
})

Deno.test(`train formation skips .github/, TrainFailed, outside author, WIP, manual, active run, and caps at MAX_TRAIN_PRS`, async () => {
  const train = fakeTrainGit()
  const { gh, heads, deps } = harness(train)
  const cands: MergeCandidate[] = []
  // 12 eligible PRs to verify cap at MAX_TRAIN_PRS (10).
  for (let i = 1; i <= 12; i++) {
    const h = i.toString(16).padStart(40, `0`)
    const pr = `${REPO}#${i}`
    gh.mergeViews.set(pr, prView(h, `feat/p${i}`))
    gh.pullFiles.set(pr, { files: [{ path: `src/f${i}.ts` }] })
    cands.push(cand(i, h, `2026-12-01T00:${String(i).padStart(2, `0`)}:00Z`))
  }
  // Ineligible PRs:
  // #20 touches .github/
  const h20 = `20`.padStart(40, `0`)
  gh.mergeViews.set(`${REPO}#20`, prView(h20, `feat/gh`))
  gh.pullFiles.set(`${REPO}#20`, { files: [{ path: `.github/workflows/ci.yml` }] })
  cands.push(cand(20, h20, `2026-12-01T00:00:01Z`))
  // #21 marked TrainFailed at current head
  const h21 = `21`.padStart(40, `0`)
  gh.mergeViews.set(`${REPO}#21`, prView(h21, `feat/tf`))
  gh.pullFiles.set(`${REPO}#21`, { files: [{ path: `src/tf.ts` }] })
  await heads.tally(`${REPO}#21`, h21, RedAct.TrainFailed)
  cands.push(cand(21, h21, `2026-12-01T00:00:02Z`))
  // #22 labelled manual
  const h22 = `22`.padStart(40, `0`)
  gh.mergeViews.set(`${REPO}#22`, prView(h22, `feat/man`, { labels: [{ name: `manual` }] }))
  gh.pullFiles.set(`${REPO}#22`, { files: [{ path: `src/man.ts` }] })
  cands.push(cand(22, h22, `2026-12-01T00:00:03Z`))
  // #23 [WIP]
  const h23 = `23`.padStart(40, `0`)
  gh.mergeViews.set(`${REPO}#23`, prView(h23, `feat/wip`, { title: `[WIP] feat: wip` }))
  gh.pullFiles.set(`${REPO}#23`, { files: [{ path: `src/wip.ts` }] })
  cands.push(cand(23, h23, `2026-12-01T00:00:04Z`))
  // #24 outside author
  const h24 = `24`.padStart(40, `0`)
  gh.mergeViews.set(`${REPO}#24`, prView(h24, `feat/ext`, { author: { login: `stranger` } }))
  gh.pullFiles.set(`${REPO}#24`, { files: [{ path: `src/ext.ts` }] })
  cands.push(cand(24, h24, `2026-12-01T00:00:05Z`))

  await mergeGreen(cands, deps())

  expect(train.assembled).toHaveLength(1)
  const picked = train.assembled[0].candidates.map((c) => c.pr)
  expect(picked).toHaveLength(MAX_TRAIN_PRS)
  for (const excluded of [`${REPO}#20`, `${REPO}#21`, `${REPO}#22`, `${REPO}#23`, `${REPO}#24`]) {
    expect(picked).not.toContain(excluded)
  }
  expect(picked).toEqual(Array.from({ length: MAX_TRAIN_PRS }, (_, i) => `${REPO}#${i + 1}`))
})

Deno.test(`repo with allow_merge_commit disabled skips train and falls back to ordinary single-PR handling`, async () => {
  const train = fakeTrainGit()
  const { gh, mainCalls, deps } = harness(train)
  gh.allowMergeCommit.set(REPO, false)
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2)], deps())

  expect(train.assembled).toEqual([])
  expect(gh.createdPulls).toEqual([])
  expect(mainCalls.length).toBeGreaterThanOrEqual(1)
})

Deno.test(`two or more pushHold PRs on a non-mergeAll repo form a merge train after the first merges`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  gh.mainCommits.set(REPO, [{
    oid: BASE_SHA,
    state: `SUCCESS`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: null }],
  }])
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { mergeStateStatus: `CLEAN` }))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`, { mergeStateStatus: `CLEAN` }))
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())

  // PR #1 merged immediately via squash; PR #2 and #3 hit pushHold and formed a train.
  expect(
    gh.calls.some((c) =>
      c[1] === `pr` && c[2] === `merge` && c[3] === `1` && c.includes(`--squash`)
    ),
  )
    .toBe(true)
  expect(train.assembled).toHaveLength(1)
  expect(train.assembled[0].candidates.map((c) => c.pr)).toEqual([`${REPO}#2`, `${REPO}#3`])
  expect(gh.createdPulls).toHaveLength(1)
})

Deno.test(`green train PR re-verifies fresh source PRs, merges with --merge, deletes source branches, and runs closeOut`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  const trainPr = `${REPO}#50`
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [`${REPO}#10`] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [`${REPO}#20`] },
  ])
  gh.titledPulls.set(REPO, [{
    number: 50,
    title: `[Train] Merge 2 reviewed PRs`,
    headRefName: `train/ccccccc-1`,
    headRefOid: TRAIN_HEAD,
    author: { login: `acme` },
    isCrossRepository: false,
    body,
  }])
  gh.mergeViews.set(
    trainPr,
    prView(TRAIN_HEAD, `train/ccccccc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `CLEAN`,
      body,
      comments: [],
    }),
  )
  gh.pullFiles.set(trainPr, { files: [{ path: `src/a.ts` }, { path: `src/b.ts` }] })
  gh.mergeViews.set(
    `${REPO}#1`,
    prView(H1, `feat/one`, { closingIssuesReferences: [closing(10)] }),
  )
  gh.mergeViews.set(
    `${REPO}#2`,
    prView(H2, `feat/two`, { closingIssuesReferences: [closing(20)] }),
  )
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
  // Include the train PR itself in closingPulls to prove it does not self-conflict!
  gh.closingPulls.set(REPO, [
    { number: 1, author: { login: `acme` }, closingIssuesReferences: [closing(10)] },
    { number: 2, author: { login: `acme` }, closingIssuesReferences: [closing(20)] },
    {
      number: 50,
      author: { login: `acme` },
      closingIssuesReferences: [closing(10), closing(20)],
    },
  ])
  for (const n of [10, 20]) {
    gh.restIssues.set(`${REPO}#${n}`, {
      number: n,
      state: `open`,
      repository_url: `https://api.github.com/repos/${REPO}`,
    })
    gh.views.set(`${REPO}#${n}`, {
      number: n,
      title: `issue ${n}`,
      state: `OPEN`,
      body: ``,
      labels: [{ name: `in-progress` }],
      author: { login: `acme` },
      milestone: null,
      createdAt: `2026-12-01T00:00:00Z`,
      updatedAt: `2026-12-01T00:00:00Z`,
      comments: [],
      url: `https://github.com/${REPO}/issues/${n}`,
    })
  }

  await mergeGreen([
    cand(1, H1, `2026-12-01T00:01:00Z`, { item: `${REPO}#10` }),
    cand(2, H2, `2026-12-01T00:02:00Z`, { item: `${REPO}#20` }),
  ], deps())

  expect(train.verified).toHaveLength(1)
  expect(
    gh.calls.some((c) =>
      c[1] === `pr` && c[2] === `merge` && c[3] === `50` && c.includes(`--merge`) &&
      c.includes(TRAIN_HEAD)
    ),
  ).toBe(true)
  expect(gh.deletedBranches).toEqual([`${REPO}:feat/one`, `${REPO}:feat/two`])
  // closeOut removed in-progress and commented on both source issues.
  expect(gh.views.get(`${REPO}#10`)!.labels).toEqual([])
  expect(gh.views.get(`${REPO}#20`)!.labels).toEqual([])
  expect(gh.calls.filter((c) => c[1] === `issue` && c[2] === `comment`)).toHaveLength(2)
})

Deno.test(`merge train source PR cleanup failure persists and resumes via cleanups`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  const trainPr = `${REPO}#50`
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [`${REPO}#10`] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [`${REPO}#20`] },
  ])
  gh.titledPulls.set(REPO, [{
    number: 50,
    title: `[Train] Merge 2 reviewed PRs`,
    headRefName: `train/ccccccc-1`,
    headRefOid: TRAIN_HEAD,
    author: { login: `acme` },
    isCrossRepository: false,
    body,
  }])
  gh.mergeViews.set(
    trainPr,
    prView(TRAIN_HEAD, `train/ccccccc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `CLEAN`,
      body,
      comments: [],
    }),
  )
  gh.pullFiles.set(trainPr, { files: [{ path: `src/a.ts` }, { path: `src/b.ts` }] })
  gh.mergeViews.set(
    `${REPO}#1`,
    prView(H1, `feat/one`, { closingIssuesReferences: [closing(10)] }),
  )
  gh.mergeViews.set(
    `${REPO}#2`,
    prView(H2, `feat/two`, { closingIssuesReferences: [closing(20)] }),
  )
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
  gh.closingPulls.set(REPO, [
    { number: 1, author: { login: `acme` }, closingIssuesReferences: [closing(10)] },
    { number: 2, author: { login: `acme` }, closingIssuesReferences: [closing(20)] },
  ])
  for (const n of [10, 20]) {
    gh.restIssues.set(`${REPO}#${n}`, {
      number: n,
      state: `open`,
      repository_url: `https://api.github.com/repos/${REPO}`,
    })
    gh.views.set(`${REPO}#${n}`, {
      number: n,
      title: `issue ${n}`,
      state: `OPEN`,
      body: ``,
      labels: [{ name: `in-progress` }],
      author: { login: `acme` },
      milestone: null,
      createdAt: `2026-12-01T00:00:00Z`,
      updatedAt: `2026-12-01T00:00:00Z`,
      comments: [],
      url: `https://github.com/${REPO}/issues/${n}`,
    })
  }
  const store = new Map<string, string>()
  const marks = {
    get: (k: string) => Promise.resolve(store.get(k) ?? null),
    set: (k: string, v: string) => {
      store.set(k, v)
      return Promise.resolve()
    },
    clear: (k: string) => {
      store.delete(k)
      return Promise.resolve()
    },
  }
  let nowMs = Date.parse(`2027-01-02T10:00:00Z`)
  let failComment = true
  const github = ghCli(async (argv, options) => {
    if (failComment && argv[1] === `issue` && argv[2] === `comment` && argv[3] === `10`) {
      throw new Error(`quota exhausted`)
    }
    return await gh.exec(argv, options)
  })
  const cleanups = mergeCleanups({
    github,
    marks,
    now: () => new Date(nowMs),
    retryDelayMs: 60_000,
  })
  await mergeGreen([
    cand(1, H1, `2026-12-01T00:01:00Z`, { item: `${REPO}#10` }),
    cand(2, H2, `2026-12-01T00:02:00Z`, { item: `${REPO}#20` }),
  ], { ...deps(), cleanups })

  expect(store.has(PENDING_CLEANUPS_KEY)).toBe(true)
  expect(JSON.parse(store.get(PENDING_CLEANUPS_KEY)!)[0].ordinary).toEqual([`${REPO}#10`])

  gh.mergeViews.set(
    `${REPO}#1`,
    prView(H1, `feat/one`, { state: `MERGED`, closingIssuesReferences: [closing(10)] }),
  )
  failComment = false
  nowMs += 60_000
  gh.calls.length = 0
  await cleanups.resume()
  expect(store.has(PENDING_CLEANUPS_KEY)).toBe(false)
  expect(gh.calls.filter((c) => c[1] === `issue` && c[2] === `comment` && c[3] === `10`))
    .toHaveLength(1)
})

Deno.test(`#3528 a green train is held, not closed, when the default branch cannot be read`, async () => {
  const { gh, logs, deps } = harness(fakeTrainGit())
  setupOpenTrain(gh, {
    mergeStateStatus: `CLEAN`,
    statusCheckRollup: [status(`ci/woodpecker/pr/ci`)],
  })
  gh.failing.add(`default-branch ${REPO}`)

  await mergeGreen([cand(1, H1), cand(2, H2)], deps())

  expect(logs.filter((line) => line.includes(`#50`))).toEqual([
    expect.stringContaining(`#50 held: default branch could not be read`),
  ])
  expect(gh.calls.filter((c) => c[1] === `pr` && [`close`, `merge`].includes(c[2]))).toEqual([])
})

Deno.test(`stale source PR or .github/ diff aborts and closes train without marking TrainFailed`, async () => {
  for (const scenario of [`moved`, `manual`, `github-diff`] as const) {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    const trainPr = `${REPO}#50`
    const body = trainBody(`main`, BASE_SHA, [
      { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
      { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
    ])
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      trainPr,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(
      trainPr,
      { files: [{ path: scenario === `github-diff` ? `.github/workflows/x.yml` : `src/a.ts` }] },
    )
    gh.mergeViews.set(
      `${REPO}#1`,
      prView(
        scenario === `moved` ? H3 : H1,
        `feat/one`,
        scenario === `manual` ? { labels: [{ name: `manual` }] } : {},
      ),
    )
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

    await mergeGreen([cand(1, H1), cand(2, H2)], deps())

    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(gh.deletedBranches).toContain(`${REPO}:train/ccccccc-1`)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(false)
  }
})

Deno.test(`real red CI closes train and records RedAct.TrainFailed; cancelled CI does not`, async () => {
  for (const state of [`FAILURE`, `CANCELLED`, `ERROR`] as const) {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    const trainPr = `${REPO}#50`
    const body = trainBody(`main`, BASE_SHA, [
      { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
      { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
    ])
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      trainPr,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, state)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

    await mergeGreen([cand(1, H1), cand(2, H2)], deps())

    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(gh.deletedBranches).toContain(`${REPO}:train/ccccccc-1`)
    const marked = state === `FAILURE`
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(marked)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(marked)
    // On real failure, no new train forms for those same heads in the same pass!
    if (marked) expect(train.assembled).toEqual([])
  }
})

Deno.test(`BEHIND train refreshes up to MAX_TRAIN_REFRESHES times and closes cleanly on cap or conflict`, async () => {
  const trainBodyText = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])
  const refreshComment = {
    author: { login: `acme` },
    body: `<!-- agent -->\n${TRAIN_REFRESH_MARKER}\nRefreshed.`,
    createdAt: `2026-12-01T00:10:00Z`,
  }

  // 1st refresh succeeds
  {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body: trainBodyText,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `BEHIND`,
        body: trainBodyText,
        comments: [refreshComment],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
    expect(train.refreshed).toHaveLength(1)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `comment` && c[3] === `50`)).toBe(true)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`)).toBe(false)
  }

  // Cap exceeded (2 existing refreshes) marks TrainFailed BEFORE closing and does not rebuild
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body: trainBodyText,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `BEHIND`,
        body: trainBodyText,
        comments: Array.from({ length: MAX_TRAIN_REFRESHES }, () => refreshComment),
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
    expect(train.refreshed).toEqual([])
    expect(train.assembled).toEqual([])
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(true)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(true)
  }

  // Conflict during refresh closes without TrainFailed and does not rebuild in same pass
  {
    const train = fakeTrainGit({ refreshResult: { ok: false, reason: `merge conflict` } })
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body: trainBodyText,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `BEHIND`,
        body: trainBodyText,
        comments: [],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
    expect(train.refreshed).toHaveLength(1)
    expect(train.assembled).toEqual([])
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
  }
})

Deno.test(`merge-green verdict holds train PRs and never squashes them`, () => {
  const trainCand = cand(50, TRAIN_HEAD, `2026-12-01T00:00:00Z`)
  const res = verdict(
    trainCand,
    prView(TRAIN_HEAD, `train/abc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `CLEAN`,
    }),
    { commits: GREEN_MAIN },
  )
  expect(res).toEqual({ act: MergeAct.Hold, why: `this branch needs a manual merge commit` })
  expect(isMergeTrain(`[Train] Merge 2 reviewed PRs`, `feat/x`)).toBe(true)
  expect(requiresMergeCommit(`[Train] Merge 2 reviewed PRs`, `train/abc-1`)).toBe(true)
  expect(parseTrainBody(REPO, `no marker`)).toBeNull()
})

Deno.test(`mergeAll repo merges CLEAN PRs directly without forming a train`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  const mergeAllRule: CheckRule = { ...RULE, mergeAll: true }
  gh.mainCommits.set(REPO, [{
    oid: BASE_SHA,
    state: `SUCCESS`,
    contexts: [{ context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: null }],
  }])
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { mergeStateStatus: `CLEAN` }))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

  await mergeGreen([
    cand(1, H1, `2026-12-01T00:01:00Z`, { checks: mergeAllRule }),
    cand(2, H2, `2026-12-01T00:02:00Z`, { checks: mergeAllRule }),
  ], deps())

  expect(train.assembled).toEqual([])
  expect(gh.createdPulls).toEqual([])
  expect(gh.calls.filter((c) => c[1] === `pr` && c[2] === `merge` && c.includes(`--squash`)))
    .toHaveLength(2)
})

Deno.test(`gateOutdated or active lead run excludes PR from train formation and aborts stale green train`, async () => {
  // Base changed after gate marker -> excluded from train formation
  {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
    gh.baseChanges.set(`${REPO}#1`, `2026-12-02T00:00:00Z`)

    await mergeGreen([cand(1, H1), cand(2, H2)], deps())

    expect(train.assembled).toEqual([])
    expect(gh.createdPulls).toEqual([])
  }

  // Active lead run claims source PR while train is green -> closes stale train without TrainFailed
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    const trainPr = `${REPO}#50`
    const body = trainBody(`main`, BASE_SHA, [
      { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
      { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
    ])
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      trainPr,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(trainPr, { files: [{ path: `src/a.ts` }] })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
    await heads.claim(`${REPO}#1`, H1, RedAct.Lead, `${REPO}#1`)

    await mergeGreen([cand(1, H1), cand(2, H2)], deps())

    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(false)
  }
})

Deno.test(`pending active train holds riding PRs from single-PR updates without blocking a red-main fix`, async () => {
  const train = fakeTrainGit()
  const { gh, mainCalls, deps } = harness(train)
  const trainPr = `${REPO}#50`
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])
  gh.titledPulls.set(REPO, [{
    number: 50,
    title: `[Train] Merge 2 reviewed PRs`,
    headRefName: `train/ccccccc-1`,
    headRefOid: TRAIN_HEAD,
    author: { login: `acme` },
    isCrossRepository: false,
    body,
  }])
  gh.mergeViews.set(
    trainPr,
    prView(TRAIN_HEAD, `train/ccccccc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `CLEAN`,
      body,
      comments: [],
      statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `PENDING`)],
    }),
  )
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/fix`, { mergeStateStatus: `CLEAN` }))

  await mergeGreen([
    cand(1, H1),
    cand(2, H2),
    cand(3, H3, `2026-12-01T00:03:00Z`, { fixesRedMain: true }),
  ], deps())

  // PR #1 and #2 did NOT get single-PR base updates while riding the pending train.
  expect(mainCalls).toEqual([])
  // PR #3 (red-main fix) merged immediately.
  expect(
    gh.calls.some((c) =>
      c[1] === `pr` && c[2] === `merge` && c[3] === `3` && c.includes(`--squash`)
    ),
  )
    .toBe(true)
})

Deno.test(`real git mergeTrainer assembles history-preserving train, skips conflicts and .github/, verifies, and refreshes`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    // Branch 1 edits a.txt
    const s1 = await r.commit(`feat/one`, { "a.txt": `a1\n` }, r.base0)
    // Branch 2 conflicts with branch 1 on a.txt
    const s2 = await r.commit(`feat/conflict`, { "a.txt": `a2-conflict\n` }, r.base0)
    // Branch 3 touches .github/
    const s3 = await r.commit(`feat/gh`, { ".github/workflows/ci.yml": `name: x\n` }, r.base0)
    // Branch 4 edits b.txt (cleanly compatible with branch 1)
    const s4 = await r.commit(`feat/four`, { "b.txt": `b4\n` }, r.base0)

    const assembled = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/test-1`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/conflict`, issues: [] },
        { pr: `${REPO}#3`, head: s3, branch: `feat/gh`, issues: [] },
        { pr: `${REPO}#4`, head: s4, branch: `feat/four`, issues: [] },
      ],
    })
    expect(assembled).not.toBeNull()
    expect(assembled!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#4`])
    expect(assembled!.skipped.map((c) => c.pr)).toEqual([`${REPO}#2`, `${REPO}#3`])

    // Verify history-preserving merge commits on bare origin
    const verifyOk = await trainer.verify({
      repo: REPO,
      base: `main`,
      branch: `train/test-1`,
      trainHead: assembled!.head,
      sources: assembled!.included.map(({ pr, head }) => ({ pr, head })),
    })
    expect(verifyOk).toEqual({ ok: true })

    // Verify fails if an extra unverified commit is pushed onto the train branch
    const extraHead = await r.commit(`train/test-1`, { "sneaky.txt": `nope\n` }, assembled!.head)
    const verifyBad = await trainer.verify({
      repo: REPO,
      base: `main`,
      branch: `train/test-1`,
      trainHead: extraHead,
      sources: assembled!.included.map(({ pr, head }) => ({ pr, head })),
    })
    expect(verifyBad.ok).toBe(false)

    // Refresh train against a compatible new commit on main
    await gitCmd(
      r.main,
      `push`,
      `-q`,
      `--force`,
      `origin`,
      `${assembled!.head}:refs/heads/train/test-1`,
    )
    await r.commit(`main`, { "c.txt": `c1\n` }, r.base0)
    const refreshed = await trainer.refresh({
      repo: REPO,
      base: `main`,
      branch: `train/test-1`,
      trainHead: assembled!.head,
    })
    expect(refreshed.ok).toBe(true)
    if (refreshed.ok) {
      const verifyAfterRefresh = await trainer.verify({
        repo: REPO,
        base: `main`,
        branch: `train/test-1`,
        trainHead: refreshed.head,
        sources: assembled!.included.map(({ pr, head }) => ({ pr, head })),
      })
      expect(verifyAfterRefresh).toEqual({ ok: true })
    }

    // Refresh conflict fails cleanly
    await r.commit(`main`, { "a.txt": `main-conflict\n` })
    const headNow = refreshed.ok ? refreshed.head : assembled!.head
    const refreshConflict = await trainer.refresh({
      repo: REPO,
      base: `main`,
      branch: `train/test-1`,
      trainHead: headNow,
    })
    expect(refreshConflict.ok).toBe(false)

    // Fewer than 2 clean merges aborts without pushing
    const tooFew = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/never-pushed`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/conflict`, issues: [] },
      ],
    })
    expect(tooFew).toBeNull()
    const branches = await gitCmd(r.bare, `branch`, `--list`, `train/never-pushed`)
    expect(branches).toBe(``)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failing pre-push hook stops neither the train's push nor its refresh`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    const s1 = await r.commit(`feat/one`, { "a.txt": `a1\n` }, r.base0)
    const s2 = await r.commit(`feat/two`, { "b.txt": `b1\n` }, r.base0)
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    // The rig pushes its own commits too, so the hook is there only around the trainer's calls.
    const hooked = async <T>(work: () => Promise<T>) => {
      await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
      await Deno.chmod(hook, 0o755)
      try {
        return await work()
      } finally {
        await Deno.remove(hook)
      }
    }
    const remote = () => gitCmd(r.bare, `rev-parse`, `refs/heads/train/test-1`)
    const train = { repo: REPO, base: `main`, branch: `train/test-1` }

    const assembled = await hooked(() =>
      trainer.assemble({
        ...train,
        candidates: [
          { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
          { pr: `${REPO}#2`, head: s2, branch: `feat/two`, issues: [] },
        ],
      })
    )
    expect(await remote()).toBe(assembled!.head)

    await r.commit(`main`, { "c.txt": `c1\n` }, r.base0)
    const refreshed = await hooked(() => trainer.refresh({ ...train, trainHead: assembled!.head }))
    expect(refreshed).toEqual({ ok: true, head: await remote() })
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failing pre-push hook stops the train's push and refresh without CI`, async () => {
  const r = await gitRig()
  try {
    let withoutCi = true
    const asked: string[] = []
    const trainer = mergeTrainer({
      ...r.ports,
      withoutCi: (project) => {
        asked.push(project)
        return Promise.resolve(withoutCi)
      },
    })
    const s1 = await r.commit(`feat/one`, { "a.txt": `a1\n` }, r.base0)
    const s2 = await r.commit(`feat/two`, { "b.txt": `b1\n` }, r.base0)
    const hook = join(r.main, `.git`, `hooks`, `pre-push`)
    // The rig pushes its own commits too, so the hook is there only around the trainer's calls.
    const hooked = async <T>(work: () => Promise<T>) => {
      await Deno.writeTextFile(hook, `#!/bin/sh\nexit 1\n`)
      await Deno.chmod(hook, 0o755)
      try {
        return await work()
      } finally {
        await Deno.remove(hook)
      }
    }
    const remote = () => gitCmd(r.bare, `branch`, `--list`, `train/test-1`)
    const train = { repo: REPO, base: `main`, branch: `train/test-1` }
    const candidates = [
      { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
      { pr: `${REPO}#2`, head: s2, branch: `feat/two`, issues: [] },
    ]

    await expect(hooked(() => trainer.assemble({ ...train, candidates })))
      .rejects.toThrow(`pushing merge train failed`)
    expect(await remote()).toBe(``)

    // The setting is read at each push: off, the same trainer pushes the train.
    withoutCi = false
    const assembled = await hooked(() => trainer.assemble({ ...train, candidates }))
    withoutCi = true
    await r.commit(`main`, { "c.txt": `c1\n` }, r.base0)
    const refreshed = await hooked(() => trainer.refresh({ ...train, trainHead: assembled!.head }))
    expect(refreshed).toMatchObject({
      ok: false,
      reason: expect.stringContaining(`pushing refreshed merge train failed`),
    })
    expect(await gitCmd(r.bare, `rev-parse`, `refs/heads/train/test-1`)).toBe(assembled!.head)
    expect(asked).toEqual([`shop`, `shop`, `shop`])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`red main prevents forming a merge train`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  gh.mainCommits.set(REPO, RED_MAIN)
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2)], deps())

  expect(train.assembled).toEqual([])
  expect(gh.createdPulls).toEqual([])
})

Deno.test(`real git mergeTrainer rejects altered merge commit smuggling evil.ts and detects .github/ renames`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    // Add a .github workflow file to main first so a branch can rename it out of .github/.
    const baseWithGh = await r.commit(
      `main`,
      { ".github/workflows/deploy.yml": `name: deploy\n` },
      r.base0,
    )
    const s1 = await r.commit(`feat/one`, { "a.txt": `a1\n` }, baseWithGh)
    const s2 = await r.commit(`feat/two`, { "b.txt": `b2\n` }, baseWithGh)

    // Branch 3 renames .github/workflows/deploy.yml -> deploy.yml
    await gitCmd(r.main, `checkout`, `-q`, `-B`, `feat/rename-gh`, baseWithGh)
    await gitCmd(r.main, `mv`, `.github/workflows/deploy.yml`, `deploy.yml`)
    await gitCmd(r.main, `commit`, `-q`, `-m`, `rename workflow out of .github`)
    await gitCmd(r.main, `push`, `-q`, `origin`, `feat/rename-gh`)
    const sRename = await gitCmd(r.main, `rev-parse`, `HEAD`)
    await gitCmd(r.main, `checkout`, `-q`, `--detach`)

    // assemble must skip the branch that renamed .github/workflows/deploy.yml -> deploy.yml
    const assembled = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/rename-check`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#3`, head: sRename, branch: `feat/rename-gh`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/two`, issues: [] },
      ],
    })
    expect(assembled).not.toBeNull()
    expect(assembled!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(assembled!.skipped.map((c) => c.pr)).toEqual([`${REPO}#3`])

    // Tamper: craft a 2-parent merge commit combining s1 and s2 that smuggles evil.ts!
    await gitCmd(r.main, `checkout`, `-q`, `-B`, `train/evil-1`, baseWithGh)
    await gitCmd(r.main, `merge`, `--no-ff`, `--no-edit`, s1)
    await gitCmd(r.main, `merge`, `--no-ff`, `--no-commit`, s2)
    await Deno.writeTextFile(join(r.main, `evil.ts`), `export const pwn = true\n`)
    await gitCmd(r.main, `add`, `evil.ts`)
    await gitCmd(r.main, `commit`, `-q`, `--no-edit`)
    const evilHead = await gitCmd(r.main, `rev-parse`, `HEAD`)
    await gitCmd(r.main, `push`, `-q`, `origin`, `train/evil-1`)
    await gitCmd(r.main, `checkout`, `-q`, `--detach`)

    const badTree = await trainer.verify({
      repo: REPO,
      base: `main`,
      branch: `train/evil-1`,
      trainHead: evilHead,
      sources: [
        { pr: `${REPO}#1`, head: s1 },
        { pr: `${REPO}#2`, head: s2 },
      ],
    })
    expect(badTree.ok).toBe(false)
    if (!badTree.ok) expect(badTree.reason).toContain(`tree differs`)

    // Verify also rejects a manually assembled train containing the .github/ rename!
    await gitCmd(r.main, `checkout`, `-q`, `-B`, `train/rename-bad`, baseWithGh)
    await gitCmd(r.main, `merge`, `--no-ff`, `--no-edit`, s1)
    await gitCmd(r.main, `merge`, `--no-ff`, `--no-edit`, sRename)
    const renameTrainHead = await gitCmd(r.main, `rev-parse`, `HEAD`)
    await gitCmd(r.main, `push`, `-q`, `origin`, `train/rename-bad`)
    await gitCmd(r.main, `checkout`, `-q`, `--detach`)

    const badRename = await trainer.verify({
      repo: REPO,
      base: `main`,
      branch: `train/rename-bad`,
      trainHead: renameTrainHead,
      sources: [
        { pr: `${REPO}#1`, head: s1 },
        { pr: `${REPO}#3`, head: sRename },
      ],
    })
    expect(badRename.ok).toBe(false)
    if (!badRename.ok) expect(badRename.reason).toContain(`.github/`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`hand-made train/wave2-a PRs and owner-labeled engine trains are never closed or deleted`, async () => {
  // 1. Hand-made train PR without TRAIN_MARKER (with and without manual label)
  for (const labels of [[], [{ name: `manual` }]]) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 40,
      title: `[Train] wave 2`,
      headRefName: `train/wave2-a`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body: `Hand-made train PR.`,
    }])
    gh.mergeViews.set(
      `${REPO}#40`,
      prView(TRAIN_HEAD, `train/wave2-a`, {
        title: `[Train] wave 2`,
        body: `Hand-made train PR.`,
        labels,
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `FAILURE`)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { mergeStateStatus: `CLEAN` }))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })

    await mergeGreen([cand(1, H1)], deps())

    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `40`)).toBe(false)
    expect(gh.deletedBranches).not.toContain(`${REPO}:train/wave2-a`)
  }

  // 2. Engine-managed train PR with owner label (even if body edited/malformed) is held, never closed
  for (const label of [`manual`, `needs-decision`]) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    const editedBody = `<!-- agent -->\n${TRAIN_MARKER}\nOwner edited body with no source lines.`
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body: editedBody,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        body: editedBody,
        labels: [{ name: label }],
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `FAILURE`)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))

    await mergeGreen([cand(1, H1), cand(2, H2)], deps())

    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(false)
    expect(gh.deletedBranches).toEqual([])
    expect(train.assembled).toEqual([])
  }
})

Deno.test(`overlaps or migrationsGained on a green train refreshes instead of merging stale`, async () => {
  for (const kind of [`overlaps`, `migrations`] as const) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    const trainPr = `${REPO}#50`
    const body = trainBody(`main`, BASE_SHA, [
      { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
      { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
    ])
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      trainPr,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(trainPr, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      overlaps: () => Promise.resolve(kind === `overlaps`),
      migrationsGained: () =>
        Promise.resolve(kind === `migrations` ? [`migrations/t_2026_12_31_new.sql`] : []),
    }

    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))

    expect(train.refreshed).toHaveLength(1)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `50`)).toBe(false)
  }
})

Deno.test(`cancelled CI does not rebuild in same pass and caps repeated cancelled closes`, async () => {
  const train = fakeTrainGit()
  const { gh, heads, deps } = harness(train)
  const trainPr = `${REPO}#50`
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])
  const setupTrain = () => {
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      trainPr,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `CANCELLED`)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
  }

  // Pass 1: 1st cancelled close -> closes without TrainFailed AND does not rebuild in same pass!
  setupTrain()
  await mergeGreen([cand(1, H1), cand(2, H2)], deps())
  expect(train.assembled).toEqual([])
  expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)

  // Pass 2..N: once MAX_TRAIN_CANCELLED_CLOSES reached, TrainFailed is recorded to break loops!
  for (let i = 1; i < MAX_TRAIN_CANCELLED_CLOSES; i++) {
    setupTrain()
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
  }
  expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(true)
  expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(true)

  // Next pass with no open train: heads are now TrainFailed, so no new train forms!
  gh.titledPulls.set(REPO, [])
  await mergeGreen([cand(1, H1), cand(2, H2)], deps())
  expect(train.assembled).toEqual([])
})

Deno.test(`stuck train releases sources after pending timeout or MAX_TRAIN_MERGE_FAILURES`, async () => {
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])

  // 1. Pending timeout
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `PENDING`)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    let clock = ROOM_NOW
    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ now: () => clock }))
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(false)

    // Advance past MAX_TRAIN_PENDING_MS -> marks TrainFailed and closes train
    clock = new Date(ROOM_NOW.getTime() + MAX_TRAIN_PENDING_MS + 1_000)
    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ now: () => clock }))
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(true)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(true)
  }

  // 2. Repeated merge refusal cap
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(`${REPO}#50`, { files: [{ path: `src/a.ts` }] })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
    gh.refused.add(`merge ${REPO}#50`)

    for (let attempt = 1; attempt <= MAX_TRAIN_MERGE_FAILURES; attempt++) {
      await mergeGreen([cand(1, H1), cand(2, H2)], deps())
      const closed = gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)
      expect(closed).toBe(attempt === MAX_TRAIN_MERGE_FAILURES)
    }
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(true)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(true)
  }
})

Deno.test(`crash-safe ordering records TrainFailed before closing train, and refresh aborts if comment fails`, async () => {
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])

  // 1. TrainFailed recorded BEFORE closePull
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    const order: string[] = []
    const origTally = heads.tally.bind(heads)
    heads.tally = (pr, head, act) => {
      if (act === RedAct.TrainFailed) order.push(`mark:${pr}`)
      return origTally(pr, head, act)
    }
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      closePull: (ref: string, text: string) => {
        order.push(`close:${ref}`)
        return baseGh.closePull(ref, text)
      },
    }
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `FAILURE`)],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))
    expect(order).toEqual([`mark:${REPO}#1`, `mark:${REPO}#2`, `close:${REPO}#50`])
  }

  // 2. Refresh comment failure aborts refresh without pushing
  {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    gh.refused.add(`comment ${REPO}#50`)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `BEHIND`,
        body,
        comments: [],
      }),
    )
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
    expect(train.refreshed).toEqual([])
  }
})

Deno.test(`post-merge keeps source branch if head moved after verification, and verify failure or orphan source closes train`, async () => {
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])

  // 1. Source PR #1 gets a late push right after mergePull -> its remote branch is NOT deleted
  {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(`${REPO}#50`, { files: [{ path: `src/a.ts` }] })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      mergePull: async (ref: string, head: string, method?: `squash` | `merge`) => {
        await baseGh.mergePull(ref, head, method)
        // Simulate a late commit pushed to #1 right after the train merged.
        gh.mergeViews.set(`${REPO}#1`, prView(H3, `feat/one`))
      },
    }
    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))
    expect(gh.deletedBranches).toEqual([`${REPO}:feat/two`])
  }

  // 2. git verify failure inside settleActiveTrain closes train without merging or TrainFailed
  {
    const train = fakeTrainGit({ verifyResult: { ok: false, reason: `altered tree` } })
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(`${REPO}#50`, { files: [{ path: `src/a.ts` }] })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })
    await mergeGreen([cand(1, H1), cand(2, H2)], deps())
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge`)).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
  }

  // 3. Orphan source PR (listed in manifest, missing from open candidates) closes stale train
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    gh.titledPulls.set(REPO, [{
      number: 50,
      title: `[Train] Merge 2 reviewed PRs`,
      headRefName: `train/ccccccc-1`,
      headRefOid: TRAIN_HEAD,
      author: { login: `acme` },
      isCrossRepository: false,
      body,
    }])
    gh.mergeViews.set(
      `${REPO}#50`,
      prView(TRAIN_HEAD, `train/ccccccc-1`, {
        title: `[Train] Merge 2 reviewed PRs`,
        mergeStateStatus: `CLEAN`,
        body,
        comments: [],
      }),
    )
    gh.pullFiles.set(`${REPO}#50`, { files: [{ path: `src/a.ts` }] })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
    await mergeGreen([cand(1, H1)], deps())
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
  }
})

const REFRESH_COMMENT = {
  author: { login: `acme` },
  body: `<!-- agent -->\n${TRAIN_REFRESH_MARKER}\nRefreshed.`,
  createdAt: `2026-12-01T00:10:00Z`,
}

const RESERVE_MS = MAX_TRAIN_RESERVE_MS

function setupOpenTrain(
  gh: ReturnType<typeof fakeGh>,
  over: Record<string, unknown> = {},
  repo = REPO,
  trainOver: Record<string, unknown> = {},
) {
  const body = trainBody(`main`, BASE_SHA, [
    { pr: `${repo}#1`, head: H1, branch: `feat/one`, issues: [] },
    { pr: `${repo}#2`, head: H2, branch: `feat/two`, issues: [] },
  ])
  gh.titledPulls.set(repo, [{
    number: 50,
    title: `[Train] Merge 2 reviewed PRs`,
    headRefName: `train/ccccccc-1`,
    headRefOid: TRAIN_HEAD,
    author: { login: `acme` },
    isCrossRepository: false,
    body,
    ...trainOver,
  }])
  gh.mergeViews.set(
    `${repo}#50`,
    prView(TRAIN_HEAD, `train/ccccccc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `BLOCKED`,
      statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `PENDING`)],
      body,
      comments: [],
      ...over,
    }),
  )
  gh.mergeViews.set(`${repo}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${repo}#2`, prView(H2, `feat/two`))
  gh.pullFiles.set(`${repo}#50`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${repo}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${repo}#2`, { files: [{ path: `src/b.ts` }] })
}

Deno.test(`fresh unrefreshed train does not hold a ready single PR`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  setupOpenTrain(gh)
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())

  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(true)
})

Deno.test(`train refresh reserves base for the rest of the same sweep and merges before waiting PR`, async () => {
  const train = fakeTrainGit()
  const { gh, logs, deps } = harness(train)
  const refreshedHead = `8`.repeat(40)
  setupOpenTrain(gh, {
    mergeStateStatus: `BEHIND`,
    statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `SUCCESS`)],
  })
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  // Sweep 1: train refreshes and immediately holds PR #3 for the rest of the sweep.
  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())
  expect(train.refreshed.length).toBe(1)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)
  expect(logs.some((line) => line.includes(`${REPO}#3 held: waiting for refreshed merge train`)))
    .toBe(true)

  // Sweep 2: refreshed train is green and merges before PR #3 moves main.
  gh.calls.length = 0
  gh.mergeViews.set(
    `${REPO}#50`,
    prView(refreshedHead, `train/ccccccc-1`, {
      title: `[Train] Merge 2 reviewed PRs`,
      mergeStateStatus: `CLEAN`,
      statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `SUCCESS`)],
      body: trainBody(`main`, BASE_SHA, [
        { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
      ]),
      comments: [REFRESH_COMMENT],
    }),
  )
  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())
  const sweep2Merges = gh.calls.filter((c) => c[1] === `pr` && c[2] === `merge`).map((c) => c[3])
  expect(sweep2Merges[0]).toBe(`50`)
})

Deno.test(`refreshed train pending across sweeps holds ready single PR then waiting PR resumes with fresh checks`, async () => {
  const train = fakeTrainGit()
  const { gh, logs, deps } = harness(train)
  setupOpenTrain(gh, { comments: [REFRESH_COMMENT] })
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)
  expect(logs.some((line) => line.includes(`${REPO}#3 held: waiting for refreshed merge train`)))
    .toBe(true)

  // Train merges and is gone; PR #3 turned BEHIND while waiting, so fresh checks prevent a stale merge.
  gh.calls.length = 0
  gh.titledPulls.set(REPO, [])
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `BEHIND` }))
  await mergeGreen([cand(3, H3)], deps())
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)
})

Deno.test(`ready single PR entering via unknown retry path is held while refreshed train reserves base`, async () => {
  const train = fakeTrainGit()
  const { gh, logs, deps } = harness(train)
  setupOpenTrain(gh, { comments: [REFRESH_COMMENT] })
  const baseExec = gh.exec
  let pr3Reads = 0
  gh.exec = (argv, options) => {
    if (
      argv[0] === `gh` && argv[1] === `pr` && argv[2] === `view` && argv[3] === `3`
    ) {
      pr3Reads += 1
      const view = prView(H3, `feat/three`, {
        mergeable: pr3Reads === 1 ? `UNKNOWN` : `MERGEABLE`,
        mergeStateStatus: pr3Reads === 1 ? `UNKNOWN` : `CLEAN`,
      })
      return Promise.resolve({ success: true, code: 0, stdout: JSON.stringify(view), stderr: `` })
    }
    return baseExec(argv, options)
  }
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps())
  expect(pr3Reads).toBeGreaterThanOrEqual(2)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)
  expect(logs.some((line) => line.includes(`${REPO}#3 held: waiting for refreshed merge train`)))
    .toBe(true)
})

Deno.test(`red-main repair merges while refreshed train reserves base and cap closes train`, async () => {
  const train = fakeTrainGit()
  const { gh, heads, deps } = harness(train)
  // Sweep 1: train is refreshed and reserves `main`, yet a red-main repair merges immediately.
  setupOpenTrain(gh, {
    comments: [REFRESH_COMMENT],
  })
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `fix/main`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  await mergeGreen([
    cand(1, H1),
    cand(2, H2),
    cand(3, H3, `2026-12-01T00:03:00Z`, {
      fixesRedMain: true,
      redFix: `${REPO}#99`,
    }),
  ], deps())
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(true)

  // Sweep 2: after another external/repair base move reaches MAX_TRAIN_REFRESHES, train closes with TrainFailed.
  gh.calls.length = 0
  setupOpenTrain(gh, {
    mergeStateStatus: `BEHIND`,
    statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `SUCCESS`)],
    comments: [REFRESH_COMMENT, REFRESH_COMMENT],
  })
  await mergeGreen([cand(1, H1), cand(2, H2)], deps())
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
  expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(true)
  expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(true)
})

Deno.test(`refreshed train only reserves its own repo and base branch`, async () => {
  const OTHER = `acme/other`
  const train = fakeTrainGit()
  const { gh, logs, deps } = harness(train)
  gh.mainCommits.set(OTHER, GREEN_MAIN)
  gh.closingPulls.set(OTHER, [])
  setupOpenTrain(
    gh,
    { baseRefName: `release`, comments: [REFRESH_COMMENT] },
    REPO,
    {
      body: trainBody(`release`, BASE_SHA, [
        { pr: `${REPO}#1`, head: H1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#2`, head: H2, branch: `feat/two`, issues: [] },
      ]),
    },
  )
  // Other repo ready PR merges unblocked.
  gh.mergeViews.set(`${OTHER}#10`, prView(H3, `feat/other`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${OTHER}#10`, { files: [{ path: `src/other.ts` }] })
  // Same repo PR targeting `main` is not held by the train's reservation on `release`.
  gh.mergeViews.set(
    `${REPO}#4`,
    prView(H3, `feat/main-branch`, { baseRefName: `main`, mergeStateStatus: `CLEAN` }),
  )
  gh.pullFiles.set(`${REPO}#4`, { files: [{ path: `src/d.ts` }] })

  const otherCand: MergeCandidate = {
    ...cand(10, H3),
    pr: `${OTHER}#10`,
    item: `${OTHER}#10`,
  }
  await mergeGreen(
    [cand(1, H1), cand(2, H2), cand(4, H3), otherCand],
    deps(),
  )

  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `10`)).toBe(true)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `4`)).toBe(true)
  expect(logs.some((line) => line.includes(`${REPO}#4 held: waiting for refreshed merge train`)))
    .toBe(false)
})

Deno.test(`draft, owner-labeled, unmanaged, ACTION_REQUIRED, failed, and stale refreshed trains cannot reserve base`, async () => {
  const cases: {
    name: string
    trainOver?: Record<string, unknown>
    viewOver: Record<string, unknown>
    dropSecond?: boolean
  }[] = [
    { name: `draft`, viewOver: { isDraft: true, comments: [REFRESH_COMMENT] } },
    {
      name: `owner-labeled`,
      viewOver: { labels: [{ name: `manual` }], comments: [REFRESH_COMMENT] },
    },
    { name: `unmanaged`, viewOver: { body: `hand-made train`, comments: [REFRESH_COMMENT] } },
    {
      name: `ACTION_REQUIRED`,
      viewOver: {
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `ACTION_REQUIRED`)],
        comments: [REFRESH_COMMENT],
      },
    },
    {
      name: `failed`,
      viewOver: {
        statusCheckRollup: [status(`ci/woodpecker/pr/ci`, `FAILURE`)],
        comments: [REFRESH_COMMENT],
      },
    },
    { name: `stale source`, viewOver: { comments: [REFRESH_COMMENT] }, dropSecond: true },
  ]

  for (const tc of cases) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    setupOpenTrain(gh, tc.viewOver, REPO, tc.trainOver)
    gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
    gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })
    const cands = tc.dropSecond
      ? [cand(1, H1), cand(3, H3)]
      : [cand(1, H1), cand(2, H2), cand(3, H3)]
    await mergeGreen(cands, deps())
    expect(
      gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`),
      tc.name,
    ).toBe(true)
  }
})

Deno.test(`stalled refreshed train releases waiting PR after MAX_TRAIN_RESERVE_MS without extending deadline`, async () => {
  const train = fakeTrainGit()
  const { gh, logs, deps } = harness(train)
  setupOpenTrain(gh, { comments: [REFRESH_COMMENT] })
  gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
  gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })

  let clock = ROOM_NOW.getTime()
  const now = () => new Date(clock)

  // First sweep at t=0 starts the pending tally and holds PR #3.
  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps({ now }))
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)

  // Repeated sweep at t=20m must not extend the deadline; still held.
  clock = ROOM_NOW.getTime() + 20 * 60 * 1000
  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps({ now }))
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(false)
  expect(
    logs.filter((line) => line.includes(`${REPO}#3 held: waiting for refreshed merge train`))
      .length,
  )
    .toBe(2)

  // At t=30m (MAX_TRAIN_RESERVE_MS), PR #3 is released even though the train stays open (< 2h).
  clock = ROOM_NOW.getTime() + RESERVE_MS
  await mergeGreen([cand(1, H1), cand(2, H2), cand(3, H3)], deps({ now }))
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`)).toBe(true)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(false)
})

Deno.test(`refreshed train does not reserve base when prefetched snapshot or candidate title marks a source stale`, async () => {
  const baseSnap = (over: Record<string, unknown> = {}) => ({
    state: `OPEN`,
    number: 2,
    title: `feat: pr 2`,
    author: { login: `acme` },
    isDraft: false,
    headRefOid: H2,
    mergeable: `MERGEABLE`,
    mergeStateStatus: `CLEAN`,
    comments: { nodes: [], pageInfo: { hasNextPage: false } },
    labels: { nodes: [] },
    commits: {
      nodes: [{
        commit: {
          oid: H2,
          committedDate: `2026-12-01T00:00:00Z`,
          statusCheckRollup: null,
        },
      }],
    },
    ...over,
  })
  const cases: {
    name: string
    snapOver?: Record<string, unknown>
    viewOver?: Record<string, unknown>
    candOver?: Partial<MergeCandidate>
  }[] = [
    { name: `snapshot draft`, snapOver: { isDraft: true }, viewOver: { isDraft: true } },
    {
      name: `snapshot [WIP]`,
      snapOver: { title: `[WIP] feat: pr 2` },
      viewOver: { title: `[WIP] feat: pr 2` },
    },
    {
      name: `snapshot owner-labeled`,
      snapOver: { labels: { nodes: [{ name: `manual` }] } },
      viewOver: { labels: [{ name: `manual` }] },
    },
    {
      name: `snapshot moved head`,
      snapOver: { headRefOid: H3 },
      viewOver: { headRefOid: H3 },
    },
    { name: `candidate [WIP] title`, candOver: { title: `[WIP] feat: pr 2` } },
  ]

  for (const tc of cases) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    setupOpenTrain(gh, { comments: [REFRESH_COMMENT] })
    if (tc.snapOver) gh.snapshots.set(`${REPO}#2`, baseSnap(tc.snapOver))
    if (tc.viewOver) gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`, tc.viewOver))
    gh.mergeViews.set(`${REPO}#3`, prView(H3, `feat/three`, { mergeStateStatus: `CLEAN` }))
    gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `src/c.ts` }] })
    await mergeGreen(
      [cand(1, H1), cand(2, H2, `2026-12-01T00:02:00Z`, tc.candOver), cand(3, H3)],
      deps(),
    )
    expect(
      gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `3`),
      tc.name,
    ).toBe(true)
  }
})

Deno.test(`hasConvergentSameFileEdit detects identical shared hunk with separate edits on both sides`, () => {
  const header =
    `diff --git a/counts.txt b/counts.txt\nindex 1111111..2222222 100644\n--- a/counts.txt\n+++ b/counts.txt\n`
  // Shared version bump alone (no separate edits) -> false
  const onlyShared = `${header}@@ -1 +1 @@\n-count=1\n+count=2\n`
  expect(hasConvergentSameFileEdit(onlyShared, onlyShared)).toBe(false)

  // Shared edit where only one side has a separate edit -> false
  const sharedPlusOne = `${onlyShared}@@ -3 +3 @@\n-a=no\n+a=yes\n`
  expect(hasConvergentSameFileEdit(onlyShared, sharedPlusOne)).toBe(false)
  expect(hasConvergentSameFileEdit(sharedPlusOne, onlyShared)).toBe(false)

  // Shared edit where BOTH sides also have separate edits -> true
  const sharedPlusTwo = `${onlyShared}@@ -7 +7 @@\n-b=no\n+b=yes\n`
  expect(hasConvergentSameFileEdit(sharedPlusOne, sharedPlusTwo)).toBe(true)

  // Compatible disjoint edits to the same file -> false
  const disjointA = `${header}@@ -3 +3 @@\n-a=no\n+a=yes\n`
  const disjointB = `${header}@@ -7 +7 @@\n-b=no\n+b=yes\n`
  expect(hasConvergentSameFileEdit(disjointA, disjointB)).toBe(false)

  // Shifted +newStart line number and differing function context after @@ -> still true
  const shiftedLeft =
    `${header}@@ -1,0 +1 @@\n+header\n@@ -1 +2 @@ fnA\n-count=1\n+count=2\n@@ -3 +4 @@ fnA\n-a=no\n+a=yes\n`
  const shiftedRight =
    `${header}@@ -1 +1 @@ fnB\n-count=1\n+count=2\n@@ -7 +7 @@ fnB\n-b=no\n+b=yes\n`
  expect(hasConvergentSameFileEdit(shiftedLeft, shiftedRight)).toBe(true)

  // Binary file / mode-only diff / empty diff -> false
  const binary = `diff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ\n`
  const modeOnly = `diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n`
  expect(hasConvergentSameFileEdit(binary, binary)).toBe(false)
  expect(hasConvergentSameFileEdit(modeOnly, modeOnly)).toBe(false)
  expect(hasConvergentSameFileEdit(``, ``)).toBe(false)

  // Trailing newline difference (\ No newline at end of file) -> false
  const noEolShared =
    `${header}@@ -1 +1 @@\n-count=1\n+count=2\n\\ No newline at end of file\n@@ -3 +3 @@\n-a=no\n+a=yes\n`
  expect(hasConvergentSameFileEdit(noEolShared, sharedPlusTwo)).toBe(false)
})

Deno.test(`hasConvergentSameFileEdit handles 2000 hunks per side`, () => {
  const count = 2000
  const build = (offset: number, withShared: boolean) => {
    const lines = [`diff --git a/big.txt b/big.txt`, `--- a/big.txt`, `+++ a/big.txt`]
    if (withShared) lines.push(`@@ -1 +1 @@`, `-total=0`, `+total=1`)
    for (let i = 1; i < count; i++) {
      const lineNo = offset + i * 2
      lines.push(`@@ -${lineNo} +${lineNo} @@`, `-old${lineNo}`, `+new${lineNo}`)
    }
    return lines.join(`\n`)
  }
  expect(hasConvergentSameFileEdit(build(10, true), build(20000, true))).toBe(true)
  expect(hasConvergentSameFileEdit(build(10, false), build(20000, false))).toBe(false)
})

Deno.test(`real git mergeTrainer defers convergent stale-total edits in same train and against main`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    const baseCounts = [
      `count=1`,
      `first=yes`,
      `a=no`,
      `keep1`,
      `keep2`,
      `keep3`,
      `b=no`,
    ].join(`\n`) + `\n`
    const base = await r.commit(`main`, { "counts.txt": baseCounts }, r.base0)
    const leftCounts = [
      `count=2`,
      `first=yes`,
      `a=yes`,
      `keep1`,
      `keep2`,
      `keep3`,
      `b=no`,
    ].join(`\n`) + `\n`
    const rightCounts = [
      `count=2`,
      `first=yes`,
      `a=no`,
      `keep1`,
      `keep2`,
      `keep3`,
      `b=yes`,
    ].join(`\n`) + `\n`

    const s1 = await r.commit(`feat/one`, { "counts.txt": leftCounts }, base)
    const s2 = await r.commit(`feat/two`, { "counts.txt": rightCounts }, base)
    const s3 = await r.commit(`feat/three`, { "b.txt": `b3\n` }, base)
    const s4 = await r.commit(`feat/four`, { "c.txt": `c4\n` }, base)

    // 1. Same train: PR 1 + PR 2 convergent, PR 3 unrelated -> PR 2 deferred, [PR 1, PR 3] train
    const assembled = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/stale-1`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/one`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/two`, issues: [] },
        { pr: `${REPO}#3`, head: s3, branch: `feat/three`, issues: [] },
      ],
    })
    expect(assembled).not.toBeNull()
    expect(assembled!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#3`])
    expect(assembled!.skipped).toEqual([{ pr: `${REPO}#2`, reason: `convergent same-file edits` }])
    const trainCounts = await gitCmd(r.bare, `show`, `${assembled!.head}:counts.txt`)
    expect(trainCounts).toBe(leftCounts.trimEnd())

    // 2. First change already on main: PR 2 deferred, [PR 3, PR 4] train
    await r.commit(`main`, { "counts.txt": leftCounts }, base)
    const afterMain = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/stale-2`,
      candidates: [
        { pr: `${REPO}#2`, head: s2, branch: `feat/two`, issues: [] },
        { pr: `${REPO}#3`, head: s3, branch: `feat/three`, issues: [] },
        { pr: `${REPO}#4`, head: s4, branch: `feat/four`, issues: [] },
      ],
    })
    expect(afterMain).not.toBeNull()
    expect(afterMain!.included.map((c) => c.pr)).toEqual([`${REPO}#3`, `${REPO}#4`])
    expect(afterMain!.skipped).toEqual([{ pr: `${REPO}#2`, reason: `convergent same-file edits` }])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`real git mergeTrainer detects shifted +newStart and dash-prefixed filenames safely`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    const baseText =
      [`top1`, `top2`, `top3`, `top4`, `count=1`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=no`]
        .join(`\n`) + `\n`
    const dashBase = await r.commit(`main`, { "-counts.txt": baseText }, r.base0)
    // Branch 1 inserts a line well above the shared edit (shifting +newStart) and enables a=yes.
    const leftText = [
      `header`,
      `top1`,
      `top2`,
      `top3`,
      `top4`,
      `count=2`,
      `k1`,
      `k2`,
      `a=yes`,
      `k3`,
      `k4`,
      `k5`,
      `b=no`,
    ].join(`\n`) + `\n`
    // Branch 2 makes the same count=1->2 edit at the original line and enables b=yes.
    const rightText =
      [`top1`, `top2`, `top3`, `top4`, `count=2`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=yes`]
        .join(`\n`) + `\n`

    const s1 = await r.commit(`feat/dash-1`, { "-counts.txt": leftText }, dashBase)
    const s2 = await r.commit(`feat/dash-2`, { "-counts.txt": rightText }, dashBase)
    const s3 = await r.commit(`feat/dash-3`, { "b.txt": `b3\n` }, dashBase)

    const assembled = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/dash-1`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/dash-1`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/dash-2`, issues: [] },
        { pr: `${REPO}#3`, head: s3, branch: `feat/dash-3`, issues: [] },
      ],
    })
    expect(assembled).not.toBeNull()
    expect(assembled!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#3`])
    expect(assembled!.skipped).toEqual([{ pr: `${REPO}#2`, reason: `convergent same-file edits` }])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`real git mergeTrainer allows compatible disjoint edits and shared edit alone`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    const baseText = [`count=1`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const base = await r.commit(`main`, { "counts.txt": baseText }, r.base0)
    // Disjoint edits
    const disjoint1 = [`count=1`, `k1`, `k2`, `a=yes`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const disjoint2 = [`count=1`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=yes`].join(`\n`) + `\n`
    const sD1 = await r.commit(`feat/d1`, { "counts.txt": disjoint1 }, base)
    const sD2 = await r.commit(`feat/d2`, { "counts.txt": disjoint2 }, base)
    const disjointTrain = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/disjoint`,
      candidates: [
        { pr: `${REPO}#1`, head: sD1, branch: `feat/d1`, issues: [] },
        { pr: `${REPO}#2`, head: sD2, branch: `feat/d2`, issues: [] },
      ],
    })
    expect(disjointTrain).not.toBeNull()
    expect(disjointTrain!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(disjointTrain!.skipped).toEqual([])

    // Shared edit alone (identical edit, no separate edits in that file)
    const bumpOnly = [`count=2`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const sB1 = await r.commit(`feat/b1`, { "counts.txt": bumpOnly }, base)
    const sB2 = await r.commit(`feat/b2`, { "counts.txt": bumpOnly, "a.txt": `a2\n` }, base)
    const bumpTrain = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/bump-only`,
      candidates: [
        { pr: `${REPO}#1`, head: sB1, branch: `feat/b1`, issues: [] },
        { pr: `${REPO}#2`, head: sB2, branch: `feat/b2`, issues: [] },
      ],
    })
    expect(bumpTrain).not.toBeNull()
    expect(bumpTrain!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(bumpTrain!.skipped).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`mergeGreen sends deferred convergent PR to individual update and starts repair once when red`, async () => {
  const r = await gitRig()
  try {
    const baseText = [`count=1`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const base = await r.commit(`main`, { "counts.txt": baseText }, r.base0)
    const leftText = [`count=2`, `k1`, `k2`, `a=yes`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const rightText = [`count=2`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=yes`].join(`\n`) + `\n`
    const s1 = await r.commit(`feat/one`, { "counts.txt": leftText }, base)
    const s2 = await r.commit(`feat/two`, { "counts.txt": rightText }, base)
    const s3 = await r.commit(`feat/three`, { "b.txt": `b3\n` }, base)
    const realTrainer = mergeTrainer(r.ports)
    const { gh, ci, leads, mainCalls, deps } = harness({
      git: realTrainer,
      assembled: [],
      verified: [],
      refreshed: [],
    })
    gh.mergeViews.set(`${REPO}#1`, prView(s1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(s2, `feat/two`))
    gh.mergeViews.set(`${REPO}#3`, prView(s3, `feat/three`))
    gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `counts.txt` }] })
    gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `counts.txt` }] })
    gh.pullFiles.set(`${REPO}#3`, { files: [{ path: `b.txt` }] })

    await mergeGreen([
      cand(1, s1, `2026-12-01T00:01:00Z`),
      cand(2, s2, `2026-12-01T00:02:00Z`),
      cand(3, s3, `2026-12-01T00:03:00Z`),
    ], deps())

    // PR 1 + PR 3 form the train; PR 2 is deferred and updated individually via mergeMain.
    expect(gh.createdPulls).toHaveLength(1)
    expect(gh.createdPulls[0].body).toContain(`- #1 at ${s1}`)
    expect(gh.createdPulls[0].body).toContain(`- #3 at ${s3}`)
    expect(gh.createdPulls[0].body).not.toContain(`- #2 at ${s2}`)
    expect(mainCalls.map((m) => m.pr)).toEqual([`${REPO}#2`])

    // Refreshed PR 2 comes back red -> starts normal repair once; repeat sweep starts 0 more.
    const refreshedHead = `7`.repeat(40)
    ci.pipelines.set(`3/40`, {
      commit: refreshedHead,
      status: `failure`,
      workflows: [{
        name: `ci`,
        state: `failure`,
        children: [{ name: `check`, state: `failure`, id: 7 }],
      }],
    })
    ci.logs.set(`3/40/7`, [`error: AssertionError: stale total`])
    gh.mergeViews.set(
      `${REPO}#2`,
      prView(refreshedHead, `feat/two`, {
        mergeStateStatus: `CLEAN`,
        statusCheckRollup: [{
          ...status(`ci/woodpecker/pr/ci`, `FAILURE`),
          targetUrl: pipelineUrl(40),
        }],
      }),
    )
    const repairRoom = roomOf(9, { inputs: inputs({ limits: new Map([[`shop`, 9]]) }) })
    await mergeGreen(
      [cand(2, refreshedHead, `2026-12-01T00:04:00Z`)],
      deps({ room: repairRoom }),
    )
    expect(leads.started).toHaveLength(1)
    expect(leads.started[0].issue).toBe(`${REPO}#2`)

    await mergeGreen(
      [cand(2, refreshedHead, `2026-12-01T00:04:00Z`)],
      deps({ room: repairRoom }),
    )
    expect(leads.started).toHaveLength(1)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`real git mergeTrainer treats bracket globs and pathspec magic filenames literally`, async () => {
  const r = await gitRig()
  try {
    const trainer = mergeTrainer(r.ports)
    // 1. Bracket glob: routes/[id].tsx must not match routes/i.tsx.
    const routeBase = await r.commit(
      `main`,
      {
        "routes/[id].tsx": `export const v = 1\n`,
        "routes/i.tsx": `k1\nk2\na=no\nk3\nk4\nk5\nb=no\n`,
      },
      r.base0,
    )
    const g1 = await r.commit(
      `feat/glob-1`,
      {
        "routes/[id].tsx": `export const v = 2\n`,
        "routes/i.tsx": `k1\nk2\na=yes\nk3\nk4\nk5\nb=no\n`,
      },
      routeBase,
    )
    const g2 = await r.commit(
      `feat/glob-2`,
      {
        "routes/[id].tsx": `export const v = 2\n`,
        "routes/i.tsx": `k1\nk2\na=no\nk3\nk4\nk5\nb=yes\n`,
      },
      routeBase,
    )
    const globTrain = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/glob-literal`,
      candidates: [
        { pr: `${REPO}#1`, head: g1, branch: `feat/glob-1`, issues: [] },
        { pr: `${REPO}#2`, head: g2, branch: `feat/glob-2`, issues: [] },
      ],
    })
    expect(globTrain).not.toBeNull()
    expect(globTrain!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(globTrain!.skipped).toEqual([])

    // 2. Pathspec magic: :(invalid)foo must not exit 128 and :(glob)* must not expand to other.txt.
    const magicBase = await r.commit(
      `main`,
      {
        ":(invalid)foo": `k1\nk2\na=no\nk3\nk4\nk5\nb=no\n`,
        ":(glob)*": `export const v = 1\n`,
        "other.txt": `k1\nk2\na=no\nk3\nk4\nk5\nb=no\n`,
      },
      routeBase,
    )
    const m1 = await r.commit(
      `feat/magic-1`,
      {
        ":(invalid)foo": `k1\nk2\na=yes\nk3\nk4\nk5\nb=no\n`,
        ":(glob)*": `export const v = 2\n`,
        "other.txt": `k1\nk2\na=yes\nk3\nk4\nk5\nb=no\n`,
      },
      magicBase,
    )
    const m2 = await r.commit(
      `feat/magic-2`,
      {
        ":(invalid)foo": `k1\nk2\na=no\nk3\nk4\nk5\nb=yes\n`,
        ":(glob)*": `export const v = 2\n`,
        "other.txt": `k1\nk2\na=no\nk3\nk4\nk5\nb=yes\n`,
      },
      magicBase,
    )
    const magicTrain = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/magic-literal`,
      candidates: [
        { pr: `${REPO}#1`, head: m1, branch: `feat/magic-1`, issues: [] },
        { pr: `${REPO}#2`, head: m2, branch: `feat/magic-2`, issues: [] },
      ],
    })
    expect(magicTrain).not.toBeNull()
    expect(magicTrain!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(magicTrain!.skipped).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`real git mergeTrainer detects convergent edits when diff.interHunkContext is non-zero`, async () => {
  const r = await gitRig()
  try {
    await gitCmd(r.main, `config`, `diff.interHunkContext`, `10`)
    const trainer = mergeTrainer(r.ports)
    const baseText = [`count=1`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const base = await r.commit(`main`, { "counts.txt": baseText }, r.base0)
    const leftText = [`count=2`, `k1`, `k2`, `a=yes`, `k3`, `k4`, `k5`, `b=no`].join(`\n`) + `\n`
    const rightText = [`count=2`, `k1`, `k2`, `a=no`, `k3`, `k4`, `k5`, `b=yes`].join(`\n`) + `\n`
    const s1 = await r.commit(`feat/ihc-1`, { "counts.txt": leftText }, base)
    const s2 = await r.commit(`feat/ihc-2`, { "counts.txt": rightText }, base)
    const s3 = await r.commit(`feat/ihc-3`, { "b.txt": `b3\n` }, base)

    const assembled = await trainer.assemble({
      repo: REPO,
      base: `main`,
      branch: `train/ihc-1`,
      candidates: [
        { pr: `${REPO}#1`, head: s1, branch: `feat/ihc-1`, issues: [] },
        { pr: `${REPO}#2`, head: s2, branch: `feat/ihc-2`, issues: [] },
        { pr: `${REPO}#3`, head: s3, branch: `feat/ihc-3`, issues: [] },
      ],
    })
    expect(assembled).not.toBeNull()
    expect(assembled!.included.map((c) => c.pr)).toEqual([`${REPO}#1`, `${REPO}#3`])
    expect(assembled!.skipped).toEqual([{ pr: `${REPO}#2`, reason: `convergent same-file edits` }])
  } finally {
    await r.cleanup()
  }
})

function seedRefreshTrain(
  gh: ReturnType<typeof fakeGh>,
  over: Record<string, unknown> = {},
  sources: readonly { pr: string; head: string; branch: string }[] = [
    { pr: `${REPO}#1`, head: H1, branch: `feat/one` },
    { pr: `${REPO}#2`, head: H2, branch: `feat/two` },
  ],
) {
  const trainPr = `${REPO}#50`
  const body = trainBody(
    `main`,
    BASE_SHA,
    sources.map((s) => ({ ...s, issues: [] })),
  )
  gh.titledPulls.set(REPO, [{
    number: 50,
    title: `[Train] Merge ${sources.length} reviewed PRs`,
    headRefName: `train/ccccccc-1`,
    headRefOid: TRAIN_HEAD,
    author: { login: `acme` },
    isCrossRepository: false,
    body,
  }])
  gh.mergeViews.set(
    trainPr,
    prView(TRAIN_HEAD, `train/ccccccc-1`, {
      title: `[Train] Merge ${sources.length} reviewed PRs`,
      mergeStateStatus: `BEHIND`,
      body,
      comments: [],
      ...over,
    }),
  )
  return { trainPr, body }
}

const postedRefreshMarker = (gh: ReturnType<typeof fakeGh>) =>
  gh.calls.some((c) =>
    c[1] === `pr` && c[2] === `comment` && c[3] === `50` &&
    c.some((arg) => arg.includes(TRAIN_REFRESH_MARKER))
  )

Deno.test(`BEHIND refresh closes without TrainFailed when a source merged, closed, changed head, or hit refresh cap`, async () => {
  const refreshComment = {
    author: { login: `acme` },
    body: `<!-- agent -->\n${TRAIN_REFRESH_MARKER}\nRefreshed.`,
    createdAt: `2026-12-01T00:10:00Z`,
  }
  const cases = [
    {
      name: `repair merged separately`,
      open: [cand(2, H2)],
      source1: prView(H1, `feat/one`, { state: `MERGED` }),
      trainOver: {},
    },
    {
      name: `source closed`,
      open: [cand(2, H2)],
      source1: prView(H1, `feat/one`, { state: `CLOSED` }),
      trainOver: {},
    },
    {
      name: `source head changed`,
      open: [cand(1, H3), cand(2, H2)],
      source1: prView(H3, `feat/one`),
      trainOver: {},
    },
    {
      name: `merged at MAX_TRAIN_REFRESHES`,
      open: [cand(2, H2)],
      source1: prView(H1, `feat/one`, { state: `MERGED` }),
      trainOver: { comments: Array.from({ length: MAX_TRAIN_REFRESHES }, () => refreshComment) },
    },
  ]

  for (const tc of cases) {
    const train = fakeTrainGit()
    const { gh, heads, logs, deps } = harness(train)
    seedRefreshTrain(gh, tc.trainOver)
    gh.mergeViews.set(`${REPO}#1`, tc.source1)
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`, { mergeStateStatus: `CLEAN` }))

    await mergeGreen(tc.open, deps())

    expect(train.refreshed, tc.name).toEqual([])
    expect(postedRefreshMarker(gh), tc.name).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`), tc.name).toBe(
      true,
    )
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed), tc.name).toBe(false)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed), tc.name).toBe(false)
    expect(logs.some((l) => l.includes(`${REPO}#50 closed:`)), tc.name).toBe(true)
    if (tc.name === `repair merged separately`) {
      // Remaining PR #2 returned to the single-PR queue in the same sweep.
      expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `2`)).toBe(true)
    }
  }
})

Deno.test(`overlapped and migrationsGained refreshes close without TrainFailed when a source is obsolete`, async () => {
  for (const kind of [`overlaps`, `migrations`] as const) {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    seedRefreshTrain(gh, { mergeStateStatus: `CLEAN` })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { state: `MERGED` }))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      overlaps: () => Promise.resolve(kind === `overlaps`),
      migrationsGained: () =>
        Promise.resolve(kind === `migrations` ? [`migrations/t_2026_12_31_new.sql`] : []),
    }

    await mergeGreen([cand(2, H2)], deps({ github }))

    expect(train.refreshed, kind).toEqual([])
    expect(postedRefreshMarker(gh), kind).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`), kind).toBe(
      true,
    )
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed), kind).toBe(false)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed), kind).toBe(false)
  }
})

const sourceSnap = (number: number, head: string, over: Record<string, unknown> = {}) => ({
  state: `OPEN`,
  number,
  title: `feat: pr ${number}`,
  author: { login: `acme` },
  isDraft: false,
  headRefOid: head,
  mergeable: `MERGEABLE`,
  mergeStateStatus: `CLEAN`,
  comments: { nodes: [], pageInfo: { hasNextPage: false } },
  labels: { nodes: [] },
  commits: {
    nodes: [{
      commit: {
        oid: head,
        committedDate: `2026-12-01T00:00:00Z`,
        statusCheckRollup: null,
      },
    }],
  },
  ...over,
})

Deno.test(`BEHIND_ERROR after mergePull forces fresh source reads and closes without TrainFailed`, async () => {
  const train = fakeTrainGit()
  const { gh, heads, deps } = harness(train)
  const { trainPr } = seedRefreshTrain(gh, { mergeStateStatus: `CLEAN` })
  gh.snapshots.set(`${REPO}#1`, sourceSnap(1, H1))
  gh.snapshots.set(`${REPO}#2`, sourceSnap(2, H2))
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
  gh.pullFiles.set(trainPr, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#1`, { files: [{ path: `src/a.ts` }] })
  gh.pullFiles.set(`${REPO}#2`, { files: [{ path: `src/b.ts` }] })

  const baseGh = ghCli(gh.exec)
  const sourceCalls: string[] = []
  let afterMergeAttempt = false
  let trainClosed = false
  const github = {
    ...baseGh,
    overlaps: () => Promise.resolve(false),
    migrationsGained: () => Promise.resolve([]),
    mergePull: (pr: string, head: string, mode?: `merge` | `squash`) => {
      if (pr === trainPr) {
        afterMergeAttempt = true
        return Promise.reject(
          new Error(`Head branch is out of date. Review and try the merge again.`),
        )
      }
      return baseGh.mergePull(pr, head, mode)
    },
    closePull: (pr: string, body: string) => {
      if (pr === trainPr) trainClosed = true
      return baseGh.closePull(pr, body)
    },
    mergeView: (pr: string) => {
      if (afterMergeAttempt && !trainClosed && pr === `${REPO}#1`) {
        sourceCalls.push(pr)
        return Promise.resolve(prView(H1, `feat/one`, { state: `MERGED` }) as never)
      }
      return baseGh.mergeView(pr)
    },
  }

  await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))

  expect(sourceCalls).toEqual([`${REPO}#1`])
  expect(train.refreshed).toEqual([])
  expect(postedRefreshMarker(gh)).toBe(false)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
  expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
  expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(false)
})

Deno.test(`healthy BEHIND train refreshes with zero source mergeView calls`, async () => {
  const train = fakeTrainGit()
  const { gh, deps } = harness(train)
  seedRefreshTrain(gh, { mergeStateStatus: `BEHIND` })
  gh.snapshots.set(`${REPO}#1`, sourceSnap(1, H1))
  gh.snapshots.set(`${REPO}#2`, sourceSnap(2, H2))
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
  const baseGh = ghCli(gh.exec)
  const sourceMergeViews: string[] = []
  const github = {
    ...baseGh,
    mergeView: (pr: string) => {
      if (pr === `${REPO}#1` || pr === `${REPO}#2`) sourceMergeViews.push(pr)
      return baseGh.mergeView(pr)
    },
  }

  await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))

  expect(train.refreshed).toHaveLength(1)
  expect(postedRefreshMarker(gh)).toBe(true)
  expect(sourceMergeViews).toEqual([])
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`)).toBe(false)
})

Deno.test(`missing snapshot confirms source via mergeView and failed read holds without closing`, async () => {
  // Missing snapshot + readable OPEN source at head -> refreshes normally
  {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    seedRefreshTrain(gh, { mergeStateStatus: `BEHIND` })
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    const baseGh = ghCli(gh.exec)
    const sourceMergeViews: string[] = []
    const github = {
      ...baseGh,
      mergeSnapshots: () => Promise.resolve(new Map()),
      mergeView: (pr: string) => {
        if (pr === `${REPO}#1` || pr === `${REPO}#2`) sourceMergeViews.push(pr)
        return baseGh.mergeView(pr)
      },
    }

    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))

    expect(sourceMergeViews).toEqual([`${REPO}#1`, `${REPO}#2`])
    expect(train.refreshed).toHaveLength(1)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`)).toBe(false)
  }

  // Failed read with no confirmed obsolete -> holds without closing, marker, or push
  {
    const train = fakeTrainGit()
    const { gh, heads, logs, deps } = harness(train)
    seedRefreshTrain(gh, { mergeStateStatus: `BEHIND` })
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      mergeSnapshots: () => Promise.resolve(new Map()),
      mergeView: (pr: string) => {
        if (pr === `${REPO}#1`) return Promise.reject(new Error(`boom`))
        return baseGh.mergeView(pr)
      },
    }

    await mergeGreen([cand(2, H2)], deps({ github }))

    expect(train.refreshed).toEqual([])
    expect(postedRefreshMarker(gh)).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`)).toBe(false)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
    expect(logs.some((l) => l.includes(`held: source ${REPO}#1 state could not be read`))).toBe(
      true,
    )
  }

  // Failed read on source 1 + confirmed obsolete on source 2 -> closes cleanly without TrainFailed
  {
    const train = fakeTrainGit()
    const { gh, heads, deps } = harness(train)
    seedRefreshTrain(gh, { mergeStateStatus: `BEHIND` })
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`, { state: `MERGED` }))
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      mergeSnapshots: () => Promise.resolve(new Map()),
      mergeView: (pr: string) => {
        if (pr === `${REPO}#1`) return Promise.reject(new Error(`boom`))
        return baseGh.mergeView(pr)
      },
    }

    await mergeGreen([cand(1, H1), cand(2, H2)], deps({ github }))

    expect(train.refreshed).toEqual([])
    expect(postedRefreshMarker(gh)).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
    expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
    expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(false)
  }
})

Deno.test(`source changing after a healthy refresh closes via final checks on the next green sweep`, async () => {
  const train = fakeTrainGit()
  const { gh, heads, deps } = harness(train)
  const { trainPr } = seedRefreshTrain(gh, { mergeStateStatus: `BEHIND` })
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`))
  gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))

  await mergeGreen([cand(1, H1), cand(2, H2)], deps())
  expect(train.refreshed).toHaveLength(1)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`)).toBe(false)

  // Now source 1 merges during CI; next green sweep closes train in final verification.
  seedRefreshTrain(gh, { mergeStateStatus: `CLEAN`, headRefOid: `8`.repeat(40) })
  gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { state: `MERGED` }))
  const baseGh = ghCli(gh.exec)
  const github = {
    ...baseGh,
    overlaps: () => Promise.resolve(false),
    migrationsGained: () => Promise.resolve([]),
  }

  await mergeGreen([cand(2, H2)], deps({ github }))
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close` && c[3] === `50`)).toBe(true)
  expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `merge` && c[3] === `50`)).toBe(false)
  expect(await heads.has(`${REPO}#1`, H1, RedAct.TrainFailed)).toBe(false)
  expect(await heads.has(`${REPO}#2`, H2, RedAct.TrainFailed)).toBe(false)
  expect(trainPr).toBe(`${REPO}#50`)
})

Deno.test(`draft, owner-labeled, and manualOnly trains preserve holds even with an obsolete source`, async () => {
  const cases = [
    { name: `draft`, trainOver: { isDraft: true }, manualOnly: false },
    {
      name: `owner-labeled`,
      trainOver: { labels: [{ name: `manual` }] },
      manualOnly: false,
    },
    {
      name: `manualOnly on green overlaps`,
      trainOver: { mergeStateStatus: `CLEAN` },
      manualOnly: true,
    },
  ]

  for (const tc of cases) {
    const train = fakeTrainGit()
    const { gh, deps } = harness(train)
    seedRefreshTrain(gh, tc.trainOver)
    gh.mergeViews.set(`${REPO}#1`, prView(H1, `feat/one`, { state: `MERGED` }))
    gh.mergeViews.set(`${REPO}#2`, prView(H2, `feat/two`))
    const baseGh = ghCli(gh.exec)
    const github = {
      ...baseGh,
      overlaps: () => Promise.resolve(true),
      migrationsGained: () => Promise.resolve([]),
    }

    await mergeGreen(
      [cand(2, H2)],
      deps({ github, manualOnly: () => Promise.resolve(tc.manualOnly) }),
    )

    expect(train.refreshed, tc.name).toEqual([])
    expect(postedRefreshMarker(gh), tc.name).toBe(false)
    expect(gh.calls.some((c) => c[1] === `pr` && c[2] === `close`), tc.name).toBe(false)
  }
})
