import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { dirname, join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "./github.ts"
import type { CheckRule } from "./merge-green.ts"
import { runtimeScratchFiles, type ScratchPorts, type ScratchRun } from "./scratch-tree.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { trunkLandCli, type TrunkLandDeps } from "./trunk-land.ts"
import {
  formatLandingMessage,
  readTrunkLandings,
  TRUNK_BRANCH_TRAILER,
  TRUNK_ISSUE_TRAILER,
  TRUNK_REFS_ONLY_TRAILER,
  TRUNK_REVERTS_TRAILER,
  TRUNK_REVIEWED_TRAILER,
} from "./trunk-landings.ts"

const ISSUE = `acme/shop#42`
const BRANCH = `feat/widget`
const TITLE = `feat(shop): add widget`
const SECRET_VALUE = `sk_live_SUPER_SECRET_TOKEN_1234567890`

const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=test@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })
const fail = (stderr: string, code = 1): RunCommandResult => ({
  success: false,
  code,
  stdout: ``,
  stderr,
})

interface RigOptions {
  trunkCheck?: string
  quickCheck?: () => RunCommandResult
  scan?: (text: string) => Promise<boolean>
  onRun?: (argv: string[], cwd?: string) => Promise<RunCommandResult | null>
}

async function setupRig(options: RigOptions = {}) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  await git(main, `config`, `user.name`, `Test`)
  await git(main, `config`, `user.email`, `test@example.com`)
  await git(main, `config`, `commit.gpgsign`, `false`)

  const commitFiles = async (branch: string, files: Record<string, string>, message?: string) => {
    const exists = await runCommand([
      `git`,
      `-C`,
      main,
      `show-ref`,
      `--verify`,
      `refs/heads/${branch}`,
    ])
    if (exists.success) await git(main, `checkout`, `-q`, branch)
    else await git(main, `checkout`, `-q`, `-b`, branch)
    for (const [path, text] of Object.entries(files)) {
      const file = join(main, path)
      await Deno.mkdir(dirname(file), { recursive: true })
      await Deno.writeTextFile(file, text)
    }
    await git(main, `add`, `-A`)
    await git(main, `commit`, `-q`, `-m`, message ?? `change on ${branch}`)
    await git(main, `push`, `-q`, `origin`, branch)
    const sha = await git(main, `rev-parse`, `HEAD`)
    await git(main, `checkout`, `-q`, `main`)
    return sha
  }

  await commitFiles(`main`, { "README.md": `initial\n`, "shared.txt": `line1\n` }, `initial commit`)

  const fake = fakeGh()
  fake.defaultBranches.set(`acme/shop`, `main`)

  const syncCompare = async () => {
    const hasTrunk = await runCommand([
      `git`,
      `-C`,
      bare,
      `show-ref`,
      `--verify`,
      `refs/heads/trunk`,
    ])
    if (!hasTrunk.success) {
      fake.compareCommits.delete(`acme/shop:main...trunk`)
      return
    }
    const raw = await git(bare, `log`, `--reverse`, `--format=%H%x1f%B%x1e`, `main..trunk`)
    const commits = raw
      .split(`\x1e`)
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const [sha, ...rest] = entry.split(`\x1f`)
        return { sha, message: rest.join(`\x1f`).trimEnd() }
      })
    fake.compareCommits.set(`acme/shop:main...trunk`, {
      totalCommits: commits.length,
      commits,
    })
  }

  const run: ScratchRun = async (argv, { signal, cwd }) => {
    if (options.onRun) {
      const intercepted = await options.onRun(argv, cwd)
      if (intercepted !== null) return intercepted
    }
    // Intercept `timeout ... deno task <check>` so tests do not spawn nested deno.
    if (argv[0] === `timeout` && argv.includes(`deno`)) {
      return options.quickCheck ? options.quickCheck() : ok(`quick check passed`)
    }
    // Pass git identity when committing inside scratch worktrees.
    const actual = argv[0] === `git` && argv.includes(`commit`)
      ? [argv[0], ...argv.slice(1, 3), ...IDENTITY, ...argv.slice(3)]
      : argv
    return await runCommand(actual, { signal, ...(cwd ? { cwd } : {}) })
  }

  const ports: ScratchPorts = {
    run,
    files: runtimeScratchFiles,
    home,
  }

  const rules = new Map<string, CheckRule>()
  if (options.trunkCheck !== undefined) {
    rules.set(`shop`, {
      required: [],
      withoutCi: false,
      merging: true,
      trunkCheck: options.trunkCheck,
    })
  }

  const github = ghCli(fake.exec)
  const deps: TrunkLandDeps = {
    github,
    checkRules: () => Promise.resolve(rules),
    ports,
    scan: options.scan ?? (() => Promise.resolve(true)),
  }

  const gateOn = (
    issue: string,
    sha: string,
    extraComments: { author: { login: string }; body: string }[] = [],
  ) => {
    const number = Number(issue.slice(issue.indexOf(`#`) + 1))
    fake.views.set(issue, {
      number,
      title: `Issue ${number}`,
      state: `OPEN`,
      url: `https://github.com/acme/shop/issues/${number}`,
      body: `issue body`,
      labels: [],
      author: { login: TEST_INSTALL.owner },
      milestone: null,
      createdAt: `2026-01-01T00:00:00Z`,
      updatedAt: `2026-01-01T00:00:00Z`,
      comments: [
        {
          author: { login: TEST_INSTALL.owner },
          body: `<!-- agent -->\n<!-- gate-passed ${sha} -->`,
        },
        ...extraComments,
      ],
    })
  }

  return {
    home,
    main,
    bare,
    fake,
    deps,
    commitFiles,
    syncCompare,
    gateOn,
    cleanup: () => Deno.remove(home, { recursive: true }).catch(() => {}),
  }
}

Deno.test(`engine:land refuses invalid arguments, flags, branch names, titles and --reverts`, async () => {
  const rig = await setupRig({ trunkCheck: `check:fast` })
  try {
    for (
      const args of [
        [],
        [ISSUE, BRANCH],
        [ISSUE, BRANCH, TITLE, `--unknown`],
        [`not-an-issue`, BRANCH, TITLE],
        [ISSUE, `trunk`, TITLE],
        [ISSUE, `main`, TITLE],
        [ISSUE, `bad#branch`, TITLE],
        [ISSUE, BRANCH, ``],
        [ISSUE, BRANCH, `line1\nline2`],
        [ISSUE, BRANCH, `feat: fixes #12`],
        [ISSUE, BRANCH, TITLE, `--reverts`],
        [ISSUE, BRANCH, TITLE, `--reverts`, `not-a-sha`],
      ]
    ) {
      const out = await trunkLandCli(args, rig.deps)
      expect(out.code).toBe(1)
      expect(out.body.success).toBe(false)
    }
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`engine:land refuses when project has no trunk_check or branch is missing`, async () => {
  const rigNoCheck = await setupRig({})
  try {
    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigNoCheck.deps)
    expect(out.code).toBe(1)
    expect(out.body).toEqual({
      success: false,
      error: expect.stringContaining(`no trunk_check configured`),
    })
  } finally {
    await rigNoCheck.cleanup()
  }

  const rigMissingBranch = await setupRig({ trunkCheck: `check:fast` })
  try {
    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigMissingBranch.deps)
    expect(out.code).toBe(1)
    expect(out.body).toEqual({
      success: false,
      error: expect.stringContaining(`does not exist`),
    })
  } finally {
    await rigMissingBranch.cleanup()
  }
})

Deno.test(`engine:land refuses when branch has a newer commit than the gate or gate was revoked`, async () => {
  const rig = await setupRig({ trunkCheck: `check:fast` })
  try {
    const oldSha = `1`.repeat(40)
    const newSha = `2`.repeat(40)
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, newSha)
    rig.gateOn(ISSUE, oldSha)

    const newerOut = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(newerOut.code).toBe(1)
    expect(newerOut.body.success).toBe(false)
    if (!newerOut.body.success) {
      expect(newerOut.body.error).toContain(newSha)
      expect(newerOut.body.error).toContain(oldSha)
    }

    // Revoked gate: newer agent comment says needs-fix
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, oldSha)
    rig.gateOn(ISSUE, oldSha, [
      { author: { login: TEST_INSTALL.owner }, body: `<!-- agent -->\nReview verdict: needs-fix.` },
    ])
    const revokedOut = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(revokedOut.code).toBe(1)
    expect(revokedOut.body.success).toBe(false)
    if (!revokedOut.body.success) {
      expect(revokedOut.body.error).toContain(`revoked`)
    }
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`engine:land refuses on secret finding without printing secret and refuses when scanner fails`, async () => {
  let scannedText = ``
  const rigFinding = await setupRig({
    trunkCheck: `check:fast`,
    scan: (text) => {
      scannedText = text
      return Promise.resolve(!text.includes(SECRET_VALUE))
    },
  })
  try {
    const tip = await rigFinding.commitFiles(BRANCH, { "secret.txt": `token=${SECRET_VALUE}\n` })
    rigFinding.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rigFinding.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigFinding.deps)
    expect(scannedText).toContain(SECRET_VALUE)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).not.toContain(SECRET_VALUE)
      expect(out.body.error).toContain(`gitleaks git --redact --verbose`)
      expect(out.body.error).toContain(`exposed`)
    }
  } finally {
    await rigFinding.cleanup()
  }

  // Missing/failing scanner (throws) must fail closed
  const rigBrokenScan = await setupRig({
    trunkCheck: `check:fast`,
    scan: () => Promise.reject(new Error(`gitleaks not found`)),
  })
  try {
    const tip = await rigBrokenScan.commitFiles(BRANCH, { "clean.txt": `hello\n` })
    rigBrokenScan.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rigBrokenScan.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigBrokenScan.deps)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).toContain(`gitleaks git --redact --verbose`)
    }
  } finally {
    await rigBrokenScan.cleanup()
  }
})

Deno.test(`engine:land scans added files containing a NUL byte and refuses on secret finding`, async () => {
  let scannedText = ``
  const rig = await setupRig({
    trunkCheck: `check:fast`,
    scan: (text) => {
      scannedText = text
      return Promise.resolve(!text.includes(SECRET_VALUE))
    },
  })
  try {
    const tip = await rig.commitFiles(BRANCH, {
      "blob.bin": `header\0token=${SECRET_VALUE}\n`,
    })
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rig.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(scannedText).toContain(SECRET_VALUE)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).not.toContain(SECRET_VALUE)
      expect(out.body.error).toContain(`gitleaks git --redact --verbose`)
    }
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`engine:land scans added files suppressed by .gitattributes -diff and refuses on secret finding`, async () => {
  let scannedText = ``
  const rig = await setupRig({
    trunkCheck: `check:fast`,
    scan: (text) => {
      scannedText = text
      return Promise.resolve(!text.includes(SECRET_VALUE))
    },
  })
  try {
    const tip = await rig.commitFiles(BRANCH, {
      ".gitattributes": `*.dat -diff\n`,
      "payload.dat": `token=${SECRET_VALUE}\n`,
    })
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rig.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(scannedText).toContain(SECRET_VALUE)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).not.toContain(SECRET_VALUE)
      expect(out.body.error).toContain(`gitleaks git --redact --verbose`)
    }
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`engine:land refuses on squash conflict and on red quick check`, async () => {
  // Conflict on squash
  const rigConflict = await setupRig({ trunkCheck: `check:fast` })
  try {
    const tip = await rigConflict.commitFiles(BRANCH, { "shared.txt": `branch change\n` })
    await rigConflict.commitFiles(`trunk`, { "shared.txt": `trunk change\n` })
    await rigConflict.syncCompare()
    rigConflict.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rigConflict.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigConflict.deps)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).toContain(`conflict`)
      expect(out.body.error).toContain(`merge origin/trunk`)
    }
  } finally {
    await rigConflict.cleanup()
  }

  // Red quick check
  const rigRed = await setupRig({
    trunkCheck: `check:fast`,
    quickCheck: () => fail(`lint failed: unused var`),
  })
  try {
    const tip = await rigRed.commitFiles(BRANCH, { "feature.txt": `ok\n` })
    rigRed.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rigRed.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE], rigRed.deps)
    expect(out.code).toBe(1)
    expect(out.body.success).toBe(false)
    if (!out.body.success) {
      expect(out.body.error).toContain(`check:fast`)
      expect(out.body.error).toContain(`merge origin/trunk`)
    }
  } finally {
    await rigRed.cleanup()
  }
})

Deno.test(`real git: reviewed branch squashes onto main when trunk does not exist yet, creates trunk with trailers and keeps source branch`, async () => {
  const rig = await setupRig({ trunkCheck: `check:fast` })
  try {
    await rig.commitFiles(BRANCH, { "a.txt": `one\n` }, `wip 1`)
    const tip = await rig.commitFiles(BRANCH, { "b.txt": `two\n` }, `wip 2`)
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rig.gateOn(ISSUE, tip)

    const out = await trunkLandCli([ISSUE, BRANCH, TITLE, `--refs-only`], rig.deps)
    if (!out.body.success) throw new Error(out.body.error)
    expect(out.code).toBe(0)
    expect(out.body.alreadyLanded).toBe(false)
    expect(out.body.reviewed).toBe(tip)

    // Verify trunk has exactly 1 commit ahead of main with trailers
    const count = await git(rig.bare, `rev-list`, `--count`, `main..trunk`)
    expect(count).toBe(`1`)
    const msg = await git(rig.bare, `log`, `-1`, `--format=%B`, `trunk`)
    expect(msg).toContain(TITLE)
    expect(msg).toContain(`${TRUNK_ISSUE_TRAILER}: ${ISSUE}`)
    expect(msg).toContain(`${TRUNK_REVIEWED_TRAILER}: ${tip}`)
    expect(msg).toContain(`${TRUNK_BRANCH_TRAILER}: ${BRANCH}`)
    expect(msg).toContain(`${TRUNK_REFS_ONLY_TRAILER}: true`)

    // Source branch must NOT be deleted
    const sourceStillThere = await git(rig.bare, `rev-parse`, `refs/heads/${BRANCH}`)
    expect(sourceStillThere).toBe(tip)
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`real git: idempotent repeat for already-landed commit returns success without adding a commit, and reverted commit can be re-landed`, async () => {
  const rig = await setupRig({ trunkCheck: `check:fast` })
  try {
    const tip = await rig.commitFiles(BRANCH, { "a.txt": `one\n` })
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    rig.gateOn(ISSUE, tip)

    const first = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    if (!first.body.success) throw new Error(first.body.error)
    expect(first.code).toBe(0)
    await rig.syncCompare()

    // Repeat landing of the exact same reviewed commit
    const second = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(second.code).toBe(0)
    expect(second.body).toEqual({
      success: true,
      alreadyLanded: true,
      commit: first.body.commit,
      reviewed: tip,
    })
    expect(await git(rig.bare, `rev-list`, `--count`, `main..trunk`)).toBe(`1`)

    // Now land a revert commit targeting first.body.commit
    const revertBranch = `fix/revert-widget`
    const revertTip = await rig.commitFiles(revertBranch, { "revert.txt": `undo\n` })
    rig.fake.branchRefs.set(`acme/shop:${revertBranch}`, revertTip)
    rig.gateOn(`acme/shop#43`, revertTip)
    const revertOut = await trunkLandCli(
      [`acme/shop#43`, revertBranch, `revert: undo widget`, `--reverts`, first.body.commit],
      rig.deps,
    )
    expect(revertOut.code).toBe(0)
    if (!revertOut.body.success) throw new Error(revertOut.body.error)
    const revertMsg = await git(rig.bare, `log`, `-1`, `--format=%B`, `trunk`)
    expect(revertMsg).toContain(`${TRUNK_REVERTS_TRAILER}: ${first.body.commit}`)
    await rig.syncCompare()

    // Because first.body.commit was reverted, re-landing a new commit (or the same commit if clean)
    // is NOT treated as already landed. Here `a.txt` is still in trunk unless reverted, so remove a.txt
    // on trunk or test that `findActiveLanding` doesn't block re-landing.
    // Let's verify via a fresh branch that re-lands the reverted change (or remove a.txt in revert).
    // Even better: check with a second branch whose commit reverts a.txt removal:
    const tip2 = await rig.commitFiles(BRANCH, { "a2.txt": `reland\n` })
    // Actually test re-landing the exact original `tip` after `a.txt` is removed on trunk!
    await git(rig.main, `fetch`, `origin`, `trunk:trunk`)
    await git(rig.main, `checkout`, `-q`, `trunk`)
    await Deno.remove(join(rig.main, `a.txt`))
    await git(rig.main, `add`, `-A`)
    await git(
      rig.main,
      `commit`,
      `-q`,
      `-m`,
      formatLandingMessage({
        title: `revert: remove a.txt`,
        issue: `acme/shop#44`,
        reviewed: tip2,
        branch: `fix/remove-a`,
        reverts: first.body.commit,
      }),
    )
    await git(rig.main, `push`, `-q`, `origin`, `trunk`)
    await git(rig.main, `checkout`, `-q`, `main`)
    await rig.syncCompare()

    // Now re-land original `tip` (which adds a.txt) — it must succeed and NOT return alreadyLanded!
    rig.fake.branchRefs.set(`acme/shop:${BRANCH}`, tip)
    await git(rig.main, `push`, `-q`, `--force`, `origin`, `${tip}:refs/heads/${BRANCH}`)
    const reland = await trunkLandCli([ISSUE, BRANCH, TITLE], rig.deps)
    expect(reland.code).toBe(0)
    expect(reland.body.success).toBe(true)
    if (reland.body.success) {
      expect(reland.body.alreadyLanded).toBe(false)
      expect(reland.body.commit).not.toBe(first.body.commit)
    }
  } finally {
    await rig.cleanup()
  }
})

Deno.test(`real git: two racing landings both arrive on trunk via the retry loop`, async () => {
  let racingPushed = false
  let triggerRace: (() => Promise<void>) | null = null

  const rig = await setupRig({
    trunkCheck: `check:fast`,
    onRun: async (argv) => {
      // Intercept the first push of landing B and advance origin/trunk with landing A first!
      if (
        !racingPushed &&
        argv[0] === `timeout` &&
        argv.includes(`push`) &&
        argv.includes(`HEAD:refs/heads/trunk`) &&
        triggerRace
      ) {
        racingPushed = true
        await triggerRace()
      }
      return null
    },
  })

  try {
    const tipA = await rig.commitFiles(`feat/one`, { "one.txt": `1\n` })
    const tipB = await rig.commitFiles(`feat/two`, { "two.txt": `2\n` })
    rig.fake.branchRefs.set(`acme/shop:feat/one`, tipA)
    rig.fake.branchRefs.set(`acme/shop:feat/two`, tipB)
    rig.gateOn(`acme/shop#10`, tipA)
    rig.gateOn(`acme/shop#11`, tipB)

    // When B is about to push, A lands on trunk first so B's first push hits non-fast-forward.
    triggerRace = async () => {
      const outA = await trunkLandCli([`acme/shop#10`, `feat/one`, `feat: one`], rig.deps)
      expect(outA.code).toBe(0)
      await rig.syncCompare()
    }

    const outB = await trunkLandCli([`acme/shop#11`, `feat/two`, `feat: two`], rig.deps)
    if (!outB.body.success) throw new Error(outB.body.error)
    expect(racingPushed).toBe(true)
    expect(outB.code).toBe(0)
    await rig.syncCompare()

    const compared = rig.fake.compareCommits.get(`acme/shop:main...trunk`)
    expect(compared?.commits).toHaveLength(2)
    const { landings } = readTrunkLandings(compared!.commits)
    expect(landings.map((l) => l.issue)).toEqual([`acme/shop#10`, `acme/shop#11`])
  } finally {
    await rig.cleanup()
  }
})
