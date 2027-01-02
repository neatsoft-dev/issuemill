import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { dirname, fromFileUrl } from "@std/path"
import { FakeTime } from "@std/testing/time"
import { BodyReadTimeoutError } from "@spy4x/net/bounded-body"
import type { RunCommandOptions, RunCommandResult } from "@spy4x/platform/server/run-command"
import { type MemoryFileSystem, memoryFileSystem } from "@spy4x/platform/server/testing"
import { encryptValue, generateAgeKey } from "@spy4x/server/env-age64"
import { DEPLOY_MARKER_MAX_MS, type MainCommit } from "../../libs/server/engine-queue/+lib.ts"
import { POSTGRES_UPGRADE_NEEDED } from "./postgres-data.ts"
import {
  afterDeploy,
  afterSkip,
  childEnv,
  decide,
  type EnvRepoConfig,
  exitCode,
  type Facts,
  HOLD_MS,
  LAUNCH_MS,
  MAX_FAILURES,
  NOTHING_DEPLOYED,
  PERMISSIONS,
  readUpdateState,
  releaseTarget,
  REPEAT_MS,
  REPO,
  REPORTED_FAILURE,
  SkipReason,
  stoppedDeploys,
  UpdateAct,
  type UpdateDeps,
  updateDeps,
  updatePass,
  updatePaths,
  type UpdateState,
} from "./engine-update.ts"

const NEW = `a`.repeat(40)
const OLD = `b`.repeat(40)
/** The fake clock's start: 2026-11-27 12:00 UTC. */
const T0 = Date.UTC(2026, 10, 27, 12)
const HISTORY = `git log --first-parent --reverse --format=%ct ${OLD}..${NEW}`

const facts = (over: Partial<Facts> = {}): Facts => ({
  target: NEW,
  originUrl: `git@github.com:spy4x/ringmaster.git`,
  branch: `main`,
  dirty: false,
  inMain: true,
  fastForward: true,
  checks: { state: `SUCCESS` },
  state: { deployed: OLD, tried: OLD, failures: 0 },
  ...over,
})

Deno.test(`decide deploys main only when it is ahead, green and the checkout is clean`, () => {
  const { Deployed, FailedTwice, Origin, Branch, Dirty, NoFastForward, Checks } = SkipReason
  const cases: [string, Partial<Facts>, [SkipReason, string] | null][] = [
    [`ahead and green`, {}, null],
    [`nothing deployed yet`, { state: NOTHING_DEPLOYED }, null],
    [`one earlier failure`, { state: { deployed: OLD, tried: NEW, failures: 1 } }, null],
    [`over HTTPS`, { originUrl: `https://github.com/spy4x/ringmaster` }, null],
    [
      `nothing new`,
      { state: { deployed: NEW, tried: NEW, failures: 0 } },
      [Deployed, `aaaaaaa is deployed already`],
    ],
    [
      `two failures`,
      { state: { deployed: OLD, tried: NEW, failures: MAX_FAILURES } },
      [FailedTwice, `aaaaaaa failed to deploy 2 times; waiting for a newer commit`],
    ],
    [
      `another repository`,
      { originUrl: `git@github.com:someone/ringmaster.git` },
      [Origin, `the checkout's origin is not spy4x/issuemill`],
    ],
    [
      `the prototype's repository`,
      { originUrl: `git@github.com:spy4x/ringmaster-prototype.git` },
      [Origin, `the checkout's origin is not spy4x/issuemill`],
    ],
    [
      `another branch off main`,
      { branch: `feat/x`, inMain: false },
      [Branch, `the checkout is on feat/x, not main`],
    ],
    [
      `a detached head off main`,
      { branch: null, inMain: false },
      [Branch, `the checkout is on a detached head, not main`],
    ],
    [
      `a dirty detached head`,
      { branch: null, dirty: true },
      [Branch, `the checkout is on a detached head, not main`],
    ],
    [`dirty`, { dirty: true }, [Dirty, `the checkout has uncommitted or untracked changes`]],
    [
      `diverged`,
      { fastForward: false },
      [NoFastForward, `the checkout cannot fast-forward to aaaaaaa`],
    ],
    [`running`, { checks: { state: `PENDING` } }, [Checks, `the checks of aaaaaaa still run`]],
    [`expected`, { checks: { state: `EXPECTED` } }, [Checks, `the checks of aaaaaaa still run`]],
    [`red`, { checks: { state: `FAILURE` } }, [Checks, `the checks of aaaaaaa are red`]],
    [`errored`, { checks: { state: `ERROR` } }, [Checks, `the checks of aaaaaaa are red`]],
    [`no checks`, { checks: { state: null } }, [Checks, `aaaaaaa has no checks`]],
    [
      `not on GitHub`,
      { checks: { missing: true } },
      [Checks, `aaaaaaa is not among the newest commits of spy4x/issuemill on GitHub`],
    ],
    [
      `unreadable checks`,
      { checks: { error: `gh: timeout` } },
      [Checks, `the checks of aaaaaaa could not be read: gh: timeout`],
    ],
  ]
  for (const [name, over, skip] of cases) {
    const expected = skip === null
      ? { act: UpdateAct.Deploy, commit: NEW }
      : { act: UpdateAct.Skip, reason: skip[0], why: skip[1] }
    expect({ name, action: decide(facts(over)) }).toEqual({ name, action: expected })
  }
})

Deno.test(`decide deploys from an origin renamed to spy4x/issuemill, over SSH and HTTPS`, () => {
  const renamed = [`git@github.com:spy4x/issuemill.git`, `https://github.com/spy4x/issuemill`]
  for (const originUrl of renamed) {
    expect({ originUrl, action: decide(facts({ originUrl })) }).toEqual({
      originUrl,
      action: { act: UpdateAct.Deploy, commit: NEW },
    })
  }
})

Deno.test(`decide switches a clean checkout off main back to main when its head is in main`, () => {
  for (const branch of [null, `feat/x`]) {
    expect(decide(facts({ branch }))).toEqual({ act: UpdateAct.Switch })
    // Main deployed already: nothing to bring, so the checkout is left as it is.
    const deployed = { deployed: NEW, tried: NEW, failures: 0 }
    expect(decide(facts({ branch, state: deployed })).act).toBe(UpdateAct.Skip)
  }
})

Deno.test(`afterDeploy pushes once, on the second failure of one commit`, () => {
  const fresh: UpdateState = { deployed: OLD, tried: OLD, failures: 0 }
  const first = afterDeploy(fresh, NEW, false)
  expect(first).toEqual({
    state: { deployed: OLD, tried: NEW, failures: 1, inRow: 1 },
    push: false,
  })
  const second = afterDeploy(first.state, NEW, false)
  expect(second).toEqual({
    state: { deployed: OLD, tried: NEW, failures: 2, inRow: 2 },
    push: true,
  })
  expect(afterDeploy(second.state, NEW, false).push).toBe(false)
  expect(afterDeploy(second.state, OLD, false).state.failures).toBe(1)
  expect(afterDeploy(first.state, NEW, true)).toEqual({
    state: { deployed: NEW, tried: NEW, failures: 0, held: null },
    push: false,
  })
})

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })
const no = (code = 1, stderr = ``): RunCommandResult => ({
  success: false,
  code,
  stdout: ``,
  stderr,
})

/** The update's own clone, and the main checkout's age key it copies, on the fake host. */
const CLONE = `/h/clone`
const MAIN_KEY = `/code/ringmaster/.age/key.txt`
const CLONE_KEY = `${CLONE}/.age/key.txt`
const CLONE_COMMAND = `git clone --quiet git@github.com:spy4x/issuemill.git ${CLONE}`
/** The running installation on the fake host, and the push command it runs from there. */
const INSTALL = `/apps/issuemill`
const PUSH = `deno task --config=${INSTALL}/deno.jsonc engine:push`

/** Where the fake host keeps the deploy's hold. */
const HOLD = `/h/deploy-held`
const UPDATE_HOLD = `/h/.local/state/issuemill/update-held`
const MARKER = `/h/deploying`
const MANUAL = JSON.stringify({ commit: NEW, since: T0 })

/** A disk on which the clone exists already. */
const cloned = (files: Record<string, string> = {}) =>
  memoryFileSystem({ [`${CLONE}/.git/HEAD`]: `ref: refs/heads/main\n`, ...files })

/**
 * A host whose git, gh, deploy and push are fakes; `answers` overrides a command by its argv. `cwds`
 * records each command's working folder by its argv.
 */
function host(
  answers: Record<string, RunCommandResult> = {},
  commits: MainCommit[] = [{ oid: NEW, state: `SUCCESS`, contexts: [pushCheck] }],
  state: UpdateState = { deployed: OLD, tried: OLD, failures: 0 },
  fs: MemoryFileSystem = cloned(),
) {
  const ran: string[] = []
  const cwds = new Map<string, string>()
  const written: UpdateState[] = []
  const lines: string[] = []
  const clock = { now: T0 }
  const defaults: Record<string, RunCommandResult> = {
    [HISTORY]: ok(`${T0 / 1000}\n`),
    "git rev-parse --verify --quiet origin/main^{commit}": ok(`${NEW}\n`),
    "git remote get-url origin": ok(`git@github.com:spy4x/ringmaster.git\n`),
    "git symbolic-ref --quiet --short HEAD": ok(`main\n`),
  }
  let current = state
  const deps: UpdateDeps = {
    checkout: CLONE,
    installation: INSTALL,
    key: MAIN_KEY,
    envRepo: null,
    hold: HOLD,
    updateHold: UPDATE_HOLD,
    fs,
    run(argv, _ms, cwd) {
      const key = argv.join(` `)
      ran.push(key)
      if (cwd !== undefined) cwds.set(key, cwd)
      // A push's argv ends in its body, so a push is answered by its first four words (PUSH).
      const command = argv.slice(0, 4).join(` `)
      return Promise.resolve(answers[key] ?? answers[command] ?? defaults[key] ?? ok())
    },
    releaseTarget: (_deps, target) => Promise.resolve({ target, images: false }),
    issues: {
      openIssueByTitle: () => Promise.resolve(null),
      createIssue: () => Promise.resolve(`${REPO}#42`),
      commentIssue: () => Promise.resolve(),
      viewIssue: () => Promise.reject(new Error(`no issue to view`)),
    },
    ci: {
      accountsFile: `/accounts`,
      readText: () => Promise.resolve(`WOODPECKER_CI_TOKEN=test-token`),
      fetch: () => Promise.resolve(Response.json({ id: 15, cancel_previous_pipeline_events: [] })),
    },
    github: {
      mainCommits(repo) {
        expect(repo).toBe(REPO)
        return Promise.resolve(commits)
      },
    },
    readState: () => Promise.resolve(current),
    writeState(next) {
      written.push(next)
      current = next
      return Promise.resolve()
    },
    log: (line) => lines.push(line),
    now: () => clock.now,
  }
  return { deps, ran, cwds, written, clock, lines, fs }
}

/** Record the requests and answer the lookup, repository read and optional patch in order. */
function withCi(events: string[], failure?: `GET` | `PATCH`) {
  const fake = host()
  const requests: string[] = []
  fake.deps.ci.fetch = (url, init) => {
    requests.push(`${init?.method} ${url}`)
    if (requests.length === 1) return Promise.resolve(Response.json({ id: 15 }))
    if (init?.method === failure) return Promise.resolve(new Response(null, { status: 503 }))
    if (init?.method === `PATCH`) {
      requests.push(String(init.body))
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return Promise.resolve(Response.json({ cancel_previous_pipeline_events: events }))
  }
  return { ...fake, requests }
}

const CI_READS = [
  `GET https://ci.example.com/api/repos/lookup/${REPO}`,
  `GET https://ci.example.com/api/repos/15`,
]

Deno.test(`#1538: the update keeps push pipelines and reports the repair once`, async () => {
  const { deps, ran, requests } = withCi([`pull_request`, `push`, `tag`])
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(requests).toEqual([
    ...CI_READS,
    `PATCH https://ci.example.com/api/repos/15`,
    JSON.stringify({ cancel_previous_pipeline_events: [`pull_request`, `tag`] }),
  ])
  const pushes = ran.filter((command) => command.startsWith(PUSH))
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain(`${PUSH} --notice --title`)
  expect(pushes[0]).toContain(`Removed push from Cancel previous pipelines`)
})

Deno.test(`the update checks Woodpecker but leaves a list without push alone`, async () => {
  const { deps, ran, requests } = withCi([`pull_request`])
  await updatePass(deps)
  expect(requests).toEqual(CI_READS)
  expect(ran.some((command) => command.startsWith(PUSH))).toBe(false)
})

for (const method of [`GET`, `PATCH`] as const) {
  Deno.test(`a failed Woodpecker ${method} is logged and the update still deploys`, async () => {
    const { deps, ran, lines, requests } = withCi([`push`], method)
    expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
    const step = method === `GET` ? `repository read failed` : `repository update failed`
    expect(lines).toContain(
      `Could not check or repair Woodpecker push cancellation for ${REPO}: ${step}`,
    )
    expect(requests).toHaveLength(method === `GET` ? 2 : 3)
    expect(ran.some((command) => command.startsWith(PUSH))).toBe(false)
  })
}

/** The deploy, under a `timeout` that kills its whole process group at the 30-minute deadline. */
const DEPLOY_FULL = `timeout --kill-after=10s 1800s deno task deploy`
const DEPLOY = `${DEPLOY_FULL} --since ${OLD}`

const DEPLOY_STEPS = [
  `git merge --ff-only --quiet ${NEW}`,
  `deno task env:decrypt`,
  DEPLOY,
]

Deno.test(`the deploy's timeout kills its process group before the pass aborts it`, async () => {
  const { deps } = host()
  const deadlines = new Map<string, number>()
  const run = deps.run
  deps.run = (argv, ms, cwd) => {
    deadlines.set(argv.join(` `), ms)
    return run(argv, ms, cwd)
  }
  expect((await updatePass(deps)).success).toBe(true)
  // The abort kills only `timeout`, so it waits out the 1800 s and the 10 s to KILL.
  expect(deadlines.get(DEPLOY)).toBeGreaterThan(1810_000)
})

for (
  const [kind, reason] of [
    [`reason`, `investigate regression`],
    [`empty file`, ``],
    [`whitespace`, ` \n`],
    [`read error`, null],
  ] as const
) {
  Deno.test(`a rollback hold survives updater restarts (${kind})`, async () => {
    const fs = cloned({ [UPDATE_HOLD]: reason ?? `private reason`, [HOLD]: `migration failed` })
    for (let pass = 0; pass < 2; pass++) {
      const { deps, written, ran, lines } = host({}, undefined, undefined, fs)
      if (reason === null) {
        deps.fs = {
          ...fs,
          readText: (path) =>
            path === UPDATE_HOLD ? Promise.reject(new Error(`private reason`)) : fs.readText(path),
        }
      }
      const result = await updatePass(deps)
      expect(ran).toEqual([])
      expect(result).toEqual(
        reason === null
          ? { success: false, error: `could not read the manual update hold` }
          : { success: true, output: `deployed nothing: manual update hold` },
      )
      expect(written).toEqual([])
      expect(await fs.readText(UPDATE_HOLD)).toBe(reason ?? `private reason`)
      expect(await fs.readText(HOLD)).toBe(`migration failed`)
      if (reason?.trim()) expect(lines.join(`\n`)).not.toContain(reason)
    }
  })
}

Deno.test(`#3101: hourly checks report a problem one second past six hours without a deploy failure`, async () => {
  const { deps, clock, written } = host()
  deps.releaseTarget = () => Promise.resolve(null)
  clock.now += 21_601_000
  expect(await updatePass(deps)).toEqual({
    success: false,
    error: `hourly checks only. Oldest pending commit on main has waited 6h 0m 1s`,
  })
  expect(written).toHaveLength(1)
  expect(written[0].held?.reason).toBe(SkipReason.Error)
  expect(written[0].failures).toBe(0)
})

Deno.test(`#3101: an overdue skip retries the unsent failure alert without retrying deploy`, async () => {
  const { deps, clock, ran } = host({}, undefined, owing())
  clock.now += 21_601_000
  expect((await updatePass(deps)).success).toBe(false)
  expect(failurePushes(ran)).toEqual([OWED_PUSH])
  expect(ran).not.toContain(DEPLOY)
  expect((await deps.readState()).held?.reason).toBe(SkipReason.Error)
})

Deno.test(`#3101: an older green release already live reports the oldest pending merge at exactly six hours`, async () => {
  const { deps, clock } = host({ [HISTORY]: ok(`${T0 / 1000}\n${T0 / 1000 + 60}\n`) })
  deps.releaseTarget = () => Promise.resolve({ target: OLD, images: false })
  clock.now += 21_600_000
  expect(await updatePass(deps)).toEqual({
    success: true,
    output:
      `deployed nothing: bbbbbbb is deployed already. Oldest pending commit on main has waited 6h 0m 0s`,
  })
})

Deno.test(`#3101: a final check skip shows the shorter wait and keeps the reason`, async () => {
  const commits = main([NEW, `SUCCESS`])
  const { deps, clock } = host({}, commits)
  deps.releaseTarget = () => {
    commits[0] = main([NEW, `FAILURE`])[0]
    return Promise.resolve({ target: NEW, images: false })
  }
  clock.now += 61_000
  expect(await updatePass(deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checks of aaaaaaa are red. Oldest pending commit on main has waited 0h 1m 1s`,
  })
})

Deno.test(`#3101: unavailable history preserves the skip reason`, async () => {
  const { deps } = host({ [HISTORY]: no(1) }, main([NEW, `FAILURE`]))
  expect(await updatePass(deps)).toEqual({
    success: true,
    output: `deployed nothing: the checks of aaaaaaa are red. Main wait unavailable`,
  })
})

for (const deployed of [NEW, null]) {
  Deno.test(`#3101: ${deployed ? `current` : `unknown`} live revision needs no history even after days`, async () => {
    const { deps, clock, ran } = host({}, undefined, { deployed, tried: null, failures: 0 })
    deps.releaseTarget = () => Promise.resolve(null)
    clock.now += 172_800_000
    expect(await updatePass(deps)).toEqual({ success: true, output: `hourly checks only` })
    expect(ran.some((key) => key.startsWith(`git log`))).toBe(false)
  })
}

Deno.test(`releasing a rollback hold still requires green checks`, async () => {
  const commits = main([NEW, `SUCCESS`])
  const fs = cloned({ [UPDATE_HOLD]: `investigate regression` })
  const { deps, ran } = host({}, commits, undefined, fs)
  await updatePass(deps)
  expect(ran).not.toContain(DEPLOY)
  await fs.remove(UPDATE_HOLD)
  commits[0] = main([NEW, `FAILURE`])[0]
  expect(await updatePass(deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checks of aaaaaaa are red. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  expect(ran).not.toContain(DEPLOY)
  commits[0] = main([NEW, `SUCCESS`])[0]
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(ran).toContain(DEPLOY)
})

Deno.test(`a pass with main ahead and green deploys it and records the commit`, async () => {
  const { deps, ran, written } = host()
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  expect(written).toEqual([{ deployed: NEW, tried: NEW, failures: 0, held: null }])
})

// #2504: preparation runs outside the deploy lock. Another deploy may also take it after ours.
for (const step of DEPLOY_STEPS) {
  for (const outcome of [`fails`, `throws`, ...(step === DEPLOY ? [`succeeds`] : [])]) {
    Deno.test(`a manual deploy keeps its marker when ${step} ${outcome}`, async () => {
      const { deps, fs, ran } = host({ [step]: outcome === `fails` ? no(1, `failed`) : ok() })
      const run = deps.run
      deps.run = async (argv, ms, cwd) => {
        const result = await run(argv, ms, cwd)
        if (argv.join(` `) === step) {
          await fs.writeText(MARKER, MANUAL)
          if (outcome === `throws`) throw new Error(`spawn failed`)
        }
        return result
      }
      const result = await updatePass(deps)
      expect(ran.includes(DEPLOY)).toBe(step === DEPLOY)
      expect(result.success).toBe(outcome === `succeeds`)
      if (outcome === `throws`) expect(result).toEqual({ success: false, error: `spawn failed` })
      expect(await fs.readText(MARKER)).toBe(MANUAL)
    })
  }
}

Deno.test(`a pass with red checks or a dirty checkout deploys nothing, touches no deploy marker and says why`, async () => {
  const red = host({}, [{ oid: NEW, state: `FAILURE`, contexts: [] }])
  await red.fs.writeText(MARKER, MANUAL)
  expect(await updatePass(red.deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checks of aaaaaaa are red. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  const dirty = host({ "git status --porcelain": ok(`?? stray.txt\n`) })
  expect(await updatePass(dirty.deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checkout has uncommitted or untracked changes. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  const diverged = host({ [`git merge-base --is-ancestor HEAD ${NEW}`]: no(1) })
  expect((await updatePass(diverged.deps)).success).toBe(true)
  const reasons = [SkipReason.Checks, SkipReason.Dirty, SkipReason.NoFastForward]
  for (const [i, { ran, written, fs }] of [red, dirty, diverged].entries()) {
    expect(ran.filter((key) => DEPLOY_STEPS.includes(key))).toEqual([])
    expect(await fs.readText(MARKER)).toBe(fs === red.fs ? MANUAL : null)
    expect(written.map(({ held }) => held?.reason)).toEqual([reasons[i]])
  }
})

const BRANCH_READ = `git symbolic-ref --quiet --short HEAD`
const CHECKOUT_MAIN = `git checkout --quiet main`

/** A host whose checkout is on a detached head until `git checkout main` runs. */
function detached(answers: Record<string, RunCommandResult> = {}, commits?: MainCommit[]) {
  const fake = host({ [BRANCH_READ]: no(1), ...answers }, commits)
  const run = fake.deps.run
  fake.deps.run = (argv, ms) =>
    argv.join(` `) === BRANCH_READ && fake.ran.includes(CHECKOUT_MAIN)
      ? (fake.ran.push(BRANCH_READ), Promise.resolve(ok(`main\n`)))
      : run(argv, ms)
  return fake
}

Deno.test(`a clean detached checkout whose head is in main goes back to main and deploys in the same pass`, async () => {
  const { deps, ran, written, lines } = detached()
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(ran.filter((key) => key === CHECKOUT_MAIN)).toHaveLength(1)
  expect(ran.indexOf(CHECKOUT_MAIN)).toBeLessThan(ran.indexOf(DEPLOY_STEPS[0]))
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  expect(written).toEqual([{ deployed: NEW, tried: NEW, failures: 0, held: null }])
  expect(lines.map((line) => JSON.parse(line))).toContainEqual({
    msg: `engine-update step`,
    step: CHECKOUT_MAIN,
    success: true,
  })
})

Deno.test(`a detached checkout with local changes stays where it is and deploys nothing`, async () => {
  const { deps, ran, written } = detached({ "git status --porcelain": ok(` M deno.jsonc\n`) })
  expect(await updatePass(deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checkout is on a detached head, not main. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  expect(ran).not.toContain(CHECKOUT_MAIN)
  expect(ran.filter((key) => DEPLOY_STEPS.includes(key))).toEqual([])
  expect(written.map(({ held }) => held?.reason)).toEqual([SkipReason.Branch])
})

Deno.test(`a detached head whose commit is not in main stays where it is and deploys nothing`, async () => {
  const { deps, ran, written } = detached({ [`git merge-base --is-ancestor HEAD ${NEW}`]: no(1) })
  expect(await updatePass(deps)).toEqual({
    success: true,
    output:
      `deployed nothing: the checkout is on a detached head, not main. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  expect(ran).not.toContain(CHECKOUT_MAIN)
  expect(ran.filter((key) => DEPLOY_STEPS.includes(key))).toEqual([])
  expect(written.map(({ held }) => held?.reason)).toEqual([SkipReason.Branch])
})

Deno.test(`a checkout that fails to go back to main fails the pass, logs its output and deploys nothing`, async () => {
  const { deps, ran, lines } = detached({ [CHECKOUT_MAIN]: no(1, `error: pathspec 'main'`) })
  expect(await updatePass(deps)).toEqual({
    success: false,
    error: `git checkout failed: error: pathspec 'main'`,
  })
  expect(ran.filter((key) => DEPLOY_STEPS.includes(key))).toEqual([])
  expect(lines).toContain(`stdout:\n\nstderr:\nerror: pathspec 'main'`)
})

const MID = `d`.repeat(40)
const main = (...rows: [string, string | null][]): MainCommit[] =>
  rows.map(([oid, state]) => ({
    oid,
    state,
    contexts: [{ ...pushCheck, state: state ?? `PENDING` }],
  }))

Deno.test(`#2580 no fallback to an older green commit or an unrelated green check`, async () => {
  for (const state of [`PENDING`, `FAILURE`, `SUCCESS`]) {
    const commits = main([NEW, state], [MID, `SUCCESS`], [OLD, `SUCCESS`])
    if (state === `SUCCESS`) commits[0].contexts[0].context = `ci/woodpecker/cron/ci`
    const { deps, ran } = host({}, commits)
    await updatePass(deps)
    expect(ran).not.toContain(DEPLOY)
  }
})

Deno.test(`a deploy that fails twice for one commit pushes once and is not tried again`, async () => {
  const { deps, ran, written } = host({ [DEPLOY]: no(1, `ssh: refused`) })
  const first = await updatePass(deps)
  expect(first).toEqual({
    success: false,
    error: `deploy of aaaaaaa failed (1 of 2): deno task deploy: ssh: refused`,
  })
  await updatePass(deps)
  const third = await updatePass(deps)
  expect(third).toEqual({
    success: true,
    output:
      `deployed nothing: aaaaaaa failed to deploy 2 times; waiting for a newer commit. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  const pushes = ran.filter((key) => key.startsWith(`${PUSH} --urgent`))
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain(`aaaaaaa`)
  expect(ran.filter((key) => key === DEPLOY)).toHaveLength(2)
  expect(written.map(({ failures }) => failures)).toEqual([1, 2])
})

Deno.test(`a failed deploy step logs all it printed, past the short error`, async () => {
  for (const command of DEPLOY_STEPS) {
    const out = `OUT-START ${`o`.repeat(500)} OUT-END`
    const err = `ERR-START ${`e`.repeat(500)} ERR-END`
    const { deps, lines } = host({
      [command]: { success: false, code: 1, stdout: out, stderr: err },
    })
    const result = await updatePass(deps)
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error).not.toContain(`ERR-START`)
    const log = lines.join(`\n`)
    // The deploy is logged as `deno task deploy`, without its `timeout`.
    const step = command.replace(/^timeout \S+ \S+ /, ``).split(` `).slice(0, 3).join(` `)
    expect(log).toContain(JSON.stringify({ msg: `engine-update step output`, step }))
    expect(log).toContain(out)
    expect(log).toContain(err)
  }
})

Deno.test(`a deploy whose steps succeed logs no step output`, async () => {
  const { deps, lines } = host()
  expect((await updatePass(deps)).success).toBe(true)
  expect(lines.filter((line) => line.includes(`engine-update step output`))).toEqual([])
})

const MIN = 60_000
const NEWER = `c`.repeat(40)
const LIVE = `Commit ${NEWER} is already live with this environment.`
const DONE = `Deploy completed.`
const RESTART = `Warning: systemctl --user try-restart issuemill-engine-chat.service failed.`

Deno.test(`a successful deploy journals unit warnings and sends one safe notice`, async () => {
  const { deps, lines, ran } = host({
    [DEPLOY]: {
      ...ok(`private output\n${RESTART}\r\n${DONE}\n`),
      stderr:
        `Warning: private output\nWarning: systemctl --user daemon-reload failed, so systemd may still run the old unit files. Run it by hand.`,
    },
  })
  await updatePass(deps)
  const journal = lines.join(`\n`)
  expect(journal).toContain(`try-restart`)
  expect(journal).toContain(`daemon-reload`)
  const notices = ran.filter((key) => key.startsWith(PUSH))
  expect(notices).toHaveLength(1)
  expect(notices[0]).toContain(`--notice`)
  expect(notices[0]).toContain(`journalctl`)
  expect(journal + notices.join()).not.toContain(`private output`)
})

Deno.test(`a linked timer is journaled without another notice`, async () => {
  const timer = `issuemill-engine-update.timer`
  const { deps, lines, ran } = host({
    [DEPLOY]: ok(
      `Linked the new issuemill-engine-update.service.\r\nLinked the new ${timer}. Start it with: systemctl --user enable --now ${timer}\r\n${DONE}`,
    ),
  })
  await updatePass(deps)
  expect(lines.join()).toContain(`Linked a new timer`)
  expect(lines.join()).toContain(`Linked a new service`)
  expect(ran.some((key) => key.startsWith(PUSH))).toBe(false)
})

const CHAT_UNIT = `issuemill-engine-chat.service`
const CHAT_LOG = `Read why: journalctl --user -u ${CHAT_UNIT} -n 50 --no-pager`
const TIMERS = `issuemill-engine-review.timer issuemill-engine-update.timer`
for (
  const [warning, summary] of [
    [
      `could not link the new issuemill-x.timer. Link it as docs/homelab-engine-jobs.md says.`,
      `could not link`,
    ],
    [
      `the push about ${TIMERS} did not go out. Enable it with: systemctl --user enable --now ${TIMERS}`,
      `timer notice failed`,
    ],
    [`could not start the failed ${CHAT_UNIT}. ${CHAT_LOG}`, `could not start`],
    [`${CHAT_UNIT} is failed after its restart. ${CHAT_LOG}`, `not active after its restart`],
    [
      `infra/scripts/deploy-units.sh did not run, so the engine units were not reloaded.`,
      `deploy-units.sh did not run`,
    ],
  ]
) {
  Deno.test(`a successful deploy journals and notifies once for "${summary}"`, async () => {
    const { deps, lines, ran } = host({ [DEPLOY]: ok(`Warning: ${warning}\r\n${DONE}`) })
    await updatePass(deps)
    expect(lines.join()).toContain(summary)
    expect(ran.filter((key) => key.startsWith(`${PUSH} --notice`))).toHaveLength(1)
  })
}

Deno.test(`only the verified skipped build changes the reported and saved live revision`, async () => {
  const { deps, written, lines } = host({
    [DEPLOY]: ok(
      `Wrote 5 changes from aaaaaaaaaaaa to apps/mpa/changelog.json\nAnother deploy of this app is running, waiting for it to finish (up to 30 minutes).\n\x1b[32m${LIVE}\x1b[0m\n${DONE}\n`,
    ),
  })
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ccccccc` })
  expect(written).toEqual([{ deployed: NEWER, tried: NEW, failures: 0, held: null }])
  expect(lines.join()).toContain(LIVE)
})

Deno.test(`ordinary builds and ambiguous or malformed output keep the requested revision quietly`, async () => {
  for (
    const out of [
      DONE,
      `${LIVE}\nBuilding...\n${DONE}`,
      `${LIVE}\n${LIVE}\n${DONE}`,
      `${LIVE.replace(NEWER, NEWER.toUpperCase())}\n${DONE}`,
      `${LIVE.replace(NEWER, `ccccccc`)}\n${DONE}`,
      `Warning: systemctl --user try-restart private output failed.\n${DONE}`,
    ]
  ) {
    const { deps, written, ran, lines } = host({ [DEPLOY]: ok(out) })
    expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
    expect(written[0].deployed).toBe(NEW)
    expect(ran.some((key) => key.startsWith(PUSH))).toBe(false)
    expect(lines.join()).not.toContain(`private output`)
  }
})

Deno.test(`a failed warning notice after a Postgres upgrade leaves the deploy successful`, async () => {
  const answers = { [DEPLOY]: no(POSTGRES_UPGRADE_NEEDED), [PUSH]: no() }
  const { deps, ran, lines, written } = host(answers)
  const run = deps.run
  deps.run = (argv, ms, cwd) => {
    if (argv.join(` `) === UPGRADE_CMD) answers[DEPLOY_FULL] = ok(`${RESTART}\n${DONE}`)
    return run(argv, ms, cwd)
  }
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(lines.join()).toContain(`try-restart`)
  expect(ran.filter((key) => key.startsWith(PUSH))).toHaveLength(1)
  expect(written[0].deployed).toBe(NEW)
})

Deno.test(`unit warning notices keep stderr and JSON errors out of the journal`, async () => {
  for (
    const failure of [no(1, `private output`), { ...no(), stdout: `{"error":"private output"}` }]
  ) {
    const { deps, lines } = host({ [DEPLOY]: ok(RESTART), [PUSH]: failure })
    expect((await updatePass(deps)).success).toBe(true)
    expect(lines.join()).not.toContain(`private output`)
  }
})

Deno.test(`a warning push that throws leaves the saved deploy successful`, async () => {
  const { deps, lines, written } = host({ [DEPLOY]: ok(`${RESTART}\n${DONE}`) })
  const run = deps.run
  deps.run = (argv, ms, cwd) => {
    if (argv.includes(`engine:push`)) throw new Error(`private output`)
    return run(argv, ms, cwd)
  }
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(lines.join()).toContain(`Could not send`)
  expect(lines.join()).not.toContain(`private output`)
  expect(written).toEqual([{ deployed: NEW, tried: NEW, failures: 0, held: null }])
})

const DIRTY = { "git status --porcelain": ok(`?? stray.txt\n`) }
const DIRTY_WHY = `the checkout has uncommitted or untracked changes`
type Held = NonNullable<UpdateState[`held`]>
const dirtySince = (since: number, pushed = false): Held => ({
  reason: SkipReason.Dirty,
  why: DIRTY_WHY,
  since,
  pushed,
})
const holding = (held: Held | null, over: Partial<UpdateState> = {}): UpdateState => ({
  deployed: OLD,
  tried: OLD,
  failures: 0,
  held,
  ...over,
})
/** The stuck pushes a fake host ran: the installation's urgent `engine:push` with that title. */
const stuckPushes = (ran: string[]) =>
  ran.filter((key) => key.startsWith(`${PUSH} --urgent --title issuemill: update stuck`))

Deno.test(`a first skip starts a hold at now and pushes nothing`, async () => {
  const { deps, ran, written } = host(DIRTY)
  expect(await updatePass(deps)).toEqual({
    success: true,
    output: `deployed nothing: ${DIRTY_WHY}. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  expect(written).toEqual([holding(dirtySince(T0))])
  expect(stuckPushes(ran)).toEqual([])
})

Deno.test(`a hold of 59 minutes pushes nothing and keeps its start`, async () => {
  const { deps, ran, written, clock } = host(DIRTY, undefined, holding(dirtySince(T0)))
  clock.now = T0 + 59 * MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toEqual([])
  expect(await deps.readState()).toEqual(holding(dirtySince(T0)))
  expect(written).toEqual([])
})

Deno.test(`a hold of 60 minutes pushes once, urgent, and records the push`, async () => {
  const { deps, ran, written, clock } = host(DIRTY, undefined, holding(dirtySince(T0)))
  clock.now = T0 + HOLD_MS
  expect((await updatePass(deps)).success).toBe(true)
  const pushes = stuckPushes(ran)
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain(DIRTY_WHY)
  expect(pushes[0]).toContain(`since 2026-11-27T12:00:00.000Z`)
  expect(pushes[0]).toContain(`journalctl --user -u issuemill-engine-update.service`)
  expect(written).toEqual([holding({ ...dirtySince(T0, true), pushedAt: T0 + HOLD_MS })])
})

Deno.test(`a stuck update pushes again once every 24 hours after its first push`, async () => {
  const first = { ...dirtySince(T0, true), pushedAt: T0 + HOLD_MS }
  const { deps, ran, clock } = host(DIRTY, undefined, holding(first))
  clock.now = T0 + HOLD_MS + REPEAT_MS - MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toEqual([])
  clock.now = T0 + HOLD_MS + REPEAT_MS
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
  expect(stuckPushes(ran)[0]).toContain(`since 2026-11-27T12:00:00.000Z`)
  expect((await deps.readState()).held).toEqual({
    ...first,
    pushedAt: clock.now,
    reason: SkipReason.Error,
    why: `deployed nothing: ${DIRTY_WHY}. Oldest pending commit on main has waited 25h 0m 0s`,
  })
  clock.now += REPEAT_MS - MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
  clock.now += MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(2)
})

Deno.test(`deploys count as stopped once a hold has lasted an hour, and never without a hold`, () => {
  const held = dirtySince(T0)
  expect(stoppedDeploys(holding(held), T0 + HOLD_MS - MIN)).toBeNull()
  expect(stoppedDeploys(holding(held), T0 + HOLD_MS)).toEqual({ since: T0, why: DIRTY_WHY })
  expect(stoppedDeploys(holding(null), T0 + REPEAT_MS)).toBeNull()
  expect(stoppedDeploys({ deployed: OLD, tried: OLD, failures: 0 }, T0 + REPEAT_MS)).toBeNull()
})

Deno.test(`a hold pushed before the repeat existed pushes again a day after its first push was due`, async () => {
  const { deps, ran, clock } = host(DIRTY, undefined, holding(dirtySince(T0, true)))
  clock.now = T0 + HOLD_MS + REPEAT_MS - MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toEqual([])
  clock.now = T0 + HOLD_MS + REPEAT_MS
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
})

Deno.test(`a hold pushed already pushes nothing three hours on`, async () => {
  const { deps, ran, clock } = host(DIRTY, undefined, holding(dirtySince(T0, true)))
  clock.now = T0 + 180 * MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toEqual([])
})

const ERROR_WHY = `git fetch failed: no network`

Deno.test(`afterSkip with no hold starts one at now and pushes nothing`, () => {
  expect(afterSkip(holding(null), SkipReason.Dirty, DIRTY_WHY, T0)).toEqual({
    state: holding(dirtySince(T0)),
    push: false,
  })
})

Deno.test(`afterSkip with the same reason under an hour keeps the hold and pushes nothing`, () => {
  const state = holding(dirtySince(T0))
  const next = afterSkip(state, SkipReason.Dirty, DIRTY_WHY, T0 + 59 * MIN)
  expect(next).toEqual({ state, push: false })
})

Deno.test(`afterSkip with another reason under an hour keeps the start and takes the new reason`, () => {
  const next = afterSkip(holding(dirtySince(T0)), SkipReason.Error, ERROR_WHY, T0 + 30 * MIN)
  expect(next).toEqual({
    state: holding({ reason: SkipReason.Error, why: ERROR_WHY, since: T0, pushed: false }),
    push: false,
  })
})

Deno.test(`afterSkip with another reason after an hour pushes, naming the new reason`, () => {
  const next = afterSkip(holding(dirtySince(T0)), SkipReason.Error, ERROR_WHY, T0 + 61 * MIN)
  expect(next).toEqual({
    state: holding({ reason: SkipReason.Error, why: ERROR_WHY, since: T0, pushed: false }),
    push: true,
  })
})

Deno.test(`afterSkip with another reason keeps the last push and repeats it only a day on`, () => {
  const pushed = { ...dirtySince(T0, true), pushedAt: T0 + HOLD_MS }
  const kept = holding({ ...pushed, reason: SkipReason.Error, why: ERROR_WHY })
  const soon = T0 + HOLD_MS + REPEAT_MS - MIN
  expect(afterSkip(holding(pushed), SkipReason.Error, ERROR_WHY, soon)).toEqual({
    state: kept,
    push: false,
  })
  const due = T0 + HOLD_MS + REPEAT_MS
  expect(afterSkip(holding(pushed), SkipReason.Error, ERROR_WHY, due)).toEqual({
    state: kept,
    push: true,
  })
})

Deno.test(`afterSkip with a quiet reason clears the hold`, () => {
  for (const reason of [SkipReason.Deployed, SkipReason.FailedTwice]) {
    expect(afterSkip(holding(dirtySince(T0)), reason, `quiet`, T0 + HOLD_MS)).toEqual({
      state: holding(null),
      push: false,
    })
  }
})

Deno.test(`two reasons that take turns every pass push once after an hour`, async () => {
  const answers: Record<string, RunCommandResult> = {}
  const { deps, ran, clock } = host(answers, [{ oid: NEW, state: `PENDING`, contexts: [] }])
  for (let pass = 0; pass * 5 * MIN <= 65 * MIN; pass++) {
    clock.now = T0 + pass * 5 * MIN
    if (pass % 2) answers[`git fetch --quiet origin main`] = no(128, `no network`)
    else delete answers[`git fetch --quiet origin main`]
    await updatePass(deps)
  }
  expect(stuckPushes(ran)).toHaveLength(1)
  expect((await deps.readState()).held?.since).toBe(T0)
})

Deno.test(`main deployed already or failed twice clears the hold without a push`, async () => {
  const states = [
    holding(dirtySince(T0), { deployed: NEW, tried: NEW }),
    holding(dirtySince(T0), { tried: NEW, failures: MAX_FAILURES }),
  ]
  for (const state of states) {
    const { deps, ran, written, clock } = host(DIRTY, undefined, state)
    clock.now = T0 + HOLD_MS
    await updatePass(deps)
    expect(written).toEqual([{ ...state, held: null }])
    expect(ran.filter((key) => key.includes(`engine:push`))).toEqual([])
  }
})

Deno.test(`a red commit with no green one after it holds the pass and pushes after an hour`, async () => {
  const commits = main([NEW, `FAILURE`], [MID, `SUCCESS`], [OLD, `SUCCESS`])
  const { deps, ran, clock } = host({}, commits)
  const why = `the checks of aaaaaaa are red`
  expect(await updatePass(deps)).toEqual({
    success: true,
    output: `deployed nothing: ${why}. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  expect(ran.filter((key) => key.startsWith(`git merge --ff-only`))).toEqual([])
  expect(stuckPushes(ran)).toHaveLength(1)
  expect(stuckPushes(ran)[0]).toContain(why)
})

Deno.test(`a hold is one reason, however its text changes as main moves`, async () => {
  const commits: MainCommit[] = [{ oid: NEW, state: `PENDING`, contexts: [] }]
  const answers: Record<string, RunCommandResult> = {}
  const { deps, ran, written, clock } = host(answers, commits)
  await updatePass(deps)
  answers[`git rev-parse --verify --quiet origin/main^{commit}`] = ok(`${NEWER}\n`)
  commits.unshift({ oid: NEWER, state: `PENDING`, contexts: [] })
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
  expect(stuckPushes(ran)[0]).toContain(`the checks of ccccccc still run`)
  expect(written.at(-1)?.held).toEqual({
    reason: SkipReason.Checks,
    why: `the checks of ccccccc still run`,
    since: T0,
    pushed: true,
    pushedAt: T0 + HOLD_MS,
  })
})

Deno.test(`a stuck push that fails is not recorded and goes out next pass`, async () => {
  const answers: Record<string, RunCommandResult> = {
    ...DIRTY,
    [PUSH]: no(1, `ntfy down`),
  }
  const { deps, ran, clock } = host(answers, undefined, holding(dirtySince(T0)))
  clock.now = T0 + HOLD_MS
  expect((await updatePass(deps)).success).toBe(true)
  expect(stuckPushes(ran)).toHaveLength(1)
  expect((await deps.readState()).held?.pushed).toBe(false)
  delete answers[PUSH]
  clock.now += 5 * MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(2)
  expect((await deps.readState()).held?.pushed).toBe(true)
})

Deno.test(`a due stuck push is stored as sent before it goes out, and sent once`, async () => {
  const { deps, ran, written, clock } = host(DIRTY, undefined, holding(dirtySince(T0)))
  const sent: number[] = []
  const run = deps.run
  deps.run = (argv, ms, cwd) => {
    if (argv.includes(`engine:push`)) sent.push(written.length)
    return run(argv, ms, cwd)
  }
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
  expect(sent).toEqual([1])
  expect(written).toEqual([holding({ ...dirtySince(T0, true), pushedAt: T0 + HOLD_MS })])
})

Deno.test(`a due stuck push whose state cannot be written is not sent and the pass reports it`, async () => {
  const { deps, ran, lines, clock } = host(DIRTY, undefined, holding(dirtySince(T0)))
  deps.writeState = () => Promise.reject(new Error(`disk full`))
  clock.now = T0 + HOLD_MS
  expect((await updatePass(deps)).success).toBe(false)
  expect(stuckPushes(ran)).toEqual([])
  const records = lines.map((line) => JSON.parse(line)).filter(({ msg }) =>
    msg === `engine-update record failed`
  )
  expect(records).toEqual([{ msg: `engine-update record failed`, error: `disk full` }])
})

Deno.test(`a stuck push that went out is not sent again when later writes fail`, async () => {
  const { deps, ran, clock } = host(DIRTY, undefined, holding(dirtySince(T0)))
  const write = deps.writeState
  let writes = 0
  deps.writeState = (state) =>
    ++writes === 1 ? write(state) : Promise.reject(new Error(`disk full`))
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  clock.now += 5 * MIN
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
})

/** The `engine-update push` line a stuck push answered by `result` logs. */
async function stuckPushLog(result: RunCommandResult) {
  const { deps, lines, clock } = host(
    { ...DIRTY, [PUSH]: result },
    undefined,
    holding(dirtySince(T0)),
  )
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  return lines.map((line) => JSON.parse(line)).find((line) => line.msg === `engine-update push`)
}
const ECHO = `Task engine:push deno run engine-push.ts`
const failed = (stdout: string) => ({ ...no(1, ECHO), stdout })

Deno.test(`a stuck push that goes out logs no error`, async () => {
  const line = await stuckPushLog(ok(`{"success":true}\n`))
  expect(line).toEqual({
    msg: `engine-update push`,
    title: `issuemill: update stuck`,
    success: true,
  })
})

Deno.test(`a held stuck push logs the error engine:push answered, not the task echo`, async () => {
  const held = `held: 3 good-news pushes went out today`
  const line = await stuckPushLog(failed(`{"success":false,"error":"${held}"}\n`))
  expect(line.error).toBe(held)
})

Deno.test(`a failed push with no JSON answer logs what the task said`, async () => {
  expect((await stuckPushLog(failed(``))).error).toBe(ECHO)
  expect((await stuckPushLog(failed(`not json\n`))).error).toBe(ECHO)
})

Deno.test(`a failed push whose JSON answer has no error text logs what the task said`, async () => {
  expect((await stuckPushLog(failed(`{"success":false,"error":3}\n`))).error).toBe(ECHO)
})

Deno.test(`a pass that fails for an hour pushes once and still fails`, async () => {
  const { deps, ran, written, clock } = host({
    "git fetch --quiet origin main": no(128, `no network`),
  })
  const failed = { success: false, error: `git fetch failed: no network` }
  expect(await updatePass(deps)).toEqual(failed)
  clock.now = T0 + HOLD_MS
  expect(await updatePass(deps)).toEqual(failed)
  expect(stuckPushes(ran)).toHaveLength(1)
  expect(stuckPushes(ran)[0]).toContain(`git fetch failed: no network`)
  expect(written.at(-1)?.held).toEqual({
    reason: SkipReason.Error,
    why: `git fetch failed: no network`,
    since: T0,
    pushed: true,
    pushedAt: T0 + HOLD_MS,
  })
})

/** A hold of the error `why` since T0, not pushed yet. */
const erredSince = (why: string): Held => ({
  reason: SkipReason.Error,
  why,
  since: T0,
  pushed: false,
})

/**
 * Runs a due stuck pass on `fs` with `answers`, and checks its one push ran the installation's
 * `engine:push` from the installation and was stored as sent.
 */
async function expectStuckPushFromInstallation(
  answers: Record<string, RunCommandResult>,
  fs: MemoryFileSystem,
) {
  const { deps, ran, cwds, clock } = host(answers, undefined, holding(erredSince(`x`)), fs)
  clock.now = T0 + HOLD_MS
  await updatePass(deps)
  const pushes = stuckPushes(ran)
  expect(pushes).toHaveLength(1)
  expect(cwds.get(pushes[0])).toBe(INSTALL)
  expect((await deps.readState()).held?.pushed).toBe(true)
}

Deno.test(`a stuck update whose clone cannot be made pushes from the installation`, async () => {
  await expectStuckPushFromInstallation(
    { [CLONE_COMMAND]: no(128, `Permission denied (publickey).`) },
    memoryFileSystem(),
  )
})

Deno.test(`a stuck update whose clone cannot decrypt its env pushes from the installation`, async () => {
  await expectStuckPushFromInstallation(
    { "deno task env:decrypt": no(1, `no identity matched`) },
    cloned({ [MAIN_KEY]: `AGE-SECRET-KEY-NEW\n` }),
  )
})

Deno.test(`a stuck update whose clone is fine pushes from the installation`, async () => {
  await expectStuckPushFromInstallation(DIRTY, cloned())
})

Deno.test(`a deploy that fails twice pushes from the installation`, async () => {
  const { deps, ran, cwds } = host({ [DEPLOY]: no(1, `ssh: refused`) })
  await updatePass(deps)
  await updatePass(deps)
  const pushes = ran.filter((key) => key.startsWith(`${PUSH} --urgent --title issuemill: deploy`))
  expect(pushes).toHaveLength(1)
  expect(cwds.get(pushes[0])).toBe(INSTALL)
})

Deno.test(`a failed pass whose state cannot be written still reports its own error`, async () => {
  const { deps } = host({ "git fetch --quiet origin main": no(128, `no network`) })
  deps.writeState = () => Promise.reject(new Error(`disk full`))
  expect(await updatePass(deps)).toEqual({ success: false, error: `git fetch failed: no network` })
})

Deno.test(`a deploy clears the hold, so a later skip pushes again an hour on`, async () => {
  const commits: MainCommit[] = [{ oid: NEW, state: `SUCCESS`, contexts: [pushCheck] }]
  const answers: Record<string, RunCommandResult> = {}
  const { deps, ran, written, clock } = host(answers, commits, holding(dirtySince(T0, true)))
  clock.now = T0 + 180 * MIN
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(written.at(-1)).toEqual({ deployed: NEW, tried: NEW, failures: 0, held: null })
  Object.assign(answers, DIRTY, {
    "git rev-parse --verify --quiet origin/main^{commit}": ok(`${NEWER}\n`),
  })
  commits.unshift({ oid: NEWER, state: `SUCCESS`, contexts: [pushCheck] })
  await updatePass(deps)
  expect(written.at(-1)?.held).toEqual(dirtySince(T0 + 180 * MIN))
  clock.now += HOLD_MS
  await updatePass(deps)
  expect(stuckPushes(ran)).toHaveLength(1)
})

Deno.test(`a deploy that fails once leaves the hold as it was`, async () => {
  const held = dirtySince(T0, true)
  const { deps, written } = host({ [DEPLOY]: no(1, `ssh: refused`) }, undefined, {
    ...holding(held),
  })
  expect((await updatePass(deps)).success).toBe(false)
  expect(written).toEqual([holding(held, { tried: NEW, failures: 1, inRow: 1 })])
})

Deno.test(`a skip that changes nothing writes no state`, async () => {
  const state = holding({
    reason: SkipReason.Checks,
    why: `the checks of aaaaaaa still run`,
    since: T0,
    pushed: false,
  })
  const { deps, ran, written, clock } = host(
    {},
    [{ oid: NEW, state: `PENDING`, contexts: [] }],
    state,
  )
  clock.now = T0 + 5 * MIN
  expect((await updatePass(deps)).success).toBe(true)
  expect(written).toEqual([])
  expect(stuckPushes(ran)).toEqual([])
})

Deno.test(`a commit id that is not 40 hex characters reaches no command`, async () => {
  const { deps, ran } = host({
    "git rev-parse --verify --quiet origin/main^{commit}": ok(`$(rm -rf ~)\n`),
  })
  const result = await updatePass(deps)
  expect(result.success).toBe(false)
  expect(ran.some((key) => key.includes(`rm -rf`))).toBe(false)
})

Deno.test(`a failed fetch fails the pass and deploys nothing`, async () => {
  const { deps, ran } = host({ "git fetch --quiet origin main": no(128, `no network`) })
  expect(await updatePass(deps)).toEqual({
    success: false,
    error: `git fetch failed: no network`,
  })
  expect(ran).toEqual([`git fetch --quiet origin main`])
})

Deno.test(`a missing or unreadable state file means nothing deployed yet`, async () => {
  const files = new Map<string, string>([
    [`/s/bad.json`, `{ not json`],
    [`/s/wrong.json`, JSON.stringify({ deployed: `x`, tried: null, failures: 0 })],
    [`/s/good.json`, JSON.stringify({ deployed: NEW, tried: NEW, failures: 0 })],
  ])
  // deno-lint-ignore no-explicit-any
  const fs = { readText: (path: string) => Promise.resolve(files.get(path) ?? null) } as any
  expect(await readUpdateState(fs, `/s/none.json`)).toEqual(NOTHING_DEPLOYED)
  expect(await readUpdateState(fs, `/s/bad.json`)).toEqual(NOTHING_DEPLOYED)
  expect(await readUpdateState(fs, `/s/wrong.json`)).toEqual(NOTHING_DEPLOYED)
  expect(await readUpdateState(fs, `/s/good.json`)).toEqual({
    deployed: NEW,
    tried: NEW,
    failures: 0,
  })
})

Deno.test(`a state file written before the hold existed reads as is`, async () => {
  // The live file's shape on the day the hold was added: no `held` key.
  const live = { deployed: NEW, tried: NEW, failures: 0 }
  const held = holding(dirtySince(T0, true))
  const files = new Map([[`/s/live.json`, JSON.stringify(live)], [
    `/s/held.json`,
    JSON.stringify(held),
  ]])
  // deno-lint-ignore no-explicit-any
  const fs = { readText: (path: string) => Promise.resolve(files.get(path) ?? null) } as any
  const read = await readUpdateState(fs, `/s/live.json`)
  expect(read).toEqual(live)
  expect(`held` in read).toBe(false)
  expect(await readUpdateState(fs, `/s/held.json`)).toEqual(held)
})

Deno.test(`a state file whose hold alone is malformed keeps what it deployed and drops the hold`, async () => {
  const kept = { deployed: NEW, tried: OLD, failures: 1 }
  const files = new Map([
    [`/s/reason.json`, JSON.stringify({ ...kept, held: { reason: 99 } })],
    [`/s/partial.json`, JSON.stringify({ ...kept, held: { reason: `x` } })],
    [`/s/number.json`, JSON.stringify({ ...kept, held: 5 })],
    [`/s/bad-deployed.json`, JSON.stringify({ ...kept, deployed: `x`, held: 5 })],
  ])
  // deno-lint-ignore no-explicit-any
  const fs = { readText: (path: string) => Promise.resolve(files.get(path) ?? null) } as any
  for (const path of [`/s/reason.json`, `/s/partial.json`, `/s/number.json`]) {
    expect(await readUpdateState(fs, path)).toEqual({ ...kept, held: null })
  }
  expect(await readUpdateState(fs, `/s/bad-deployed.json`)).toEqual(NOTHING_DEPLOYED)
})

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })
/** This repository's root, resolved from this file. */
const ROOT = dirname(fromFileUrl(new URL(`../../deno.jsonc`, import.meta.url)))

Deno.test(`the checkout is the update's own clone under HOME, not the main checkout in the code root`, () => {
  expect(updatePaths(env({ HOME: `/h`, ENGINE_CODE_ROOT: `/srv/code` }))).toEqual({
    checkout: `/h/.local/share/issuemill/checkout`,
    installation: ROOT,
    key: `/srv/code/issuemill/.age/key.txt`,
    envRepo: null,
    state: `/h/.local/state/issuemill/engine-update.json`,
    hold: `/h/.local/state/issuemill/deploy-held`,
    updateHold: UPDATE_HOLD,
  })
})

Deno.test(`ENGINE_UPDATE_CHECKOUT and ENGINE_UPDATE_STATE name their paths, and the hold stays under HOME`, () => {
  expect(
    updatePaths(env({
      HOME: `/h`,
      ENGINE_UPDATE_CHECKOUT: `/c`,
      ENGINE_UPDATE_STATE: `/s.json`,
    })),
  ).toEqual({
    checkout: `/c`,
    installation: ROOT,
    key: null,
    envRepo: null,
    state: `/s.json`,
    hold: `/h/.local/state/issuemill/deploy-held`,
    updateHold: UPDATE_HOLD,
  })
})

Deno.test(`the installation is this repository's root, the folder of its deno.jsonc`, async () => {
  const { installation } = updatePaths(env({ HOME: `/h` }))
  expect(installation).toBe(ROOT)
  expect((await Deno.stat(`${installation}/deno.jsonc`)).isFile).toBe(true)
})

Deno.test(`a pass with no HOME and no ENGINE_UPDATE_CHECKOUT has no checkout and says HOME is missing`, () => {
  expect(() =>
    updatePaths(env({
      ENGINE_CODE_ROOT: `/srv/code`,
      ENGINE_UPDATE_STATE: `/s.json`,
    }))
  ).toThrow(`Missing environment variable: HOME`)
})

Deno.test(`a pass with no clone clones the repository once, from its parent folder, then gathers in the clone`, async () => {
  const { deps, ran, cwds } = host({}, undefined, undefined, memoryFileSystem())
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(ran.filter((key) => key.startsWith(`git clone`))).toEqual([CLONE_COMMAND])
  expect(ran[0]).toBe(CLONE_COMMAND)
  expect(ran[1]).toBe(`git fetch --quiet origin main`)
  // Every command but the clone runs in the clone, where `run` runs a command that names no folder.
  expect([...cwds]).toEqual([[CLONE_COMMAND, `/h`]])
})

Deno.test(`a pass with its clone in place clones nothing`, async () => {
  const { deps, ran } = host()
  await updatePass(deps)
  expect(ran.some((key) => key.startsWith(`git clone`))).toBe(false)
})

Deno.test(`a clone that fails fails the pass, logs its output, records the error and deploys nothing`, async () => {
  const { deps, ran, written, fs, lines } = host(
    { [CLONE_COMMAND]: no(128, `Permission denied (publickey).`) },
    undefined,
    undefined,
    memoryFileSystem(),
  )
  expect(await updatePass(deps)).toEqual({
    success: false,
    error: `git clone failed: Permission denied (publickey).`,
  })
  expect(ran).toEqual([CLONE_COMMAND])
  expect(lines).toContain(`stdout:\n\nstderr:\nPermission denied (publickey).`)
  expect(await fs.readText(MARKER)).toBeNull()
  expect(written.at(-1)?.held?.reason).toBe(SkipReason.Error)
})

Deno.test(`the main checkout's age key reaches the clone, mode 0600, when the clone lacks it or has another`, async () => {
  for (const before of [null, `# rotated away\nAGE-SECRET-KEY-OLD\n`]) {
    const fs = cloned({ [MAIN_KEY]: `AGE-SECRET-KEY-NEW\n` })
    if (before !== null) {
      await fs.mkdirp(`${CLONE}/.age`)
      await fs.writeText(CLONE_KEY, before, { mode: 0o644 })
    }
    const { deps, ran } = host({}, undefined, undefined, fs)
    expect((await updatePass(deps)).success).toBe(true)
    expect(fs.files.get(CLONE_KEY)).toBe(`AGE-SECRET-KEY-NEW\n`)
    expect(fs.modes.get(CLONE_KEY)).toBe(0o600)
    // The new key proven on the clone's env files before anything else.
    expect(ran[0]).toBe(`deno task env:decrypt`)
  }
})

Deno.test(`an age key the clone has already is not written again and decrypts nothing early`, async () => {
  const fs = cloned({ [MAIN_KEY]: `AGE-SECRET-KEY-SAME\n`, [CLONE_KEY]: `AGE-SECRET-KEY-SAME\n` })
  const { deps, ran } = host({}, undefined, undefined, fs)
  expect((await updatePass(deps)).success).toBe(true)
  expect(fs.calls.filter(({ op }) => op !== `exists` && op !== `readText`)).toEqual([])
  expect(ran[0]).toBe(`git fetch --quiet origin main`)
})

Deno.test(`a copied age key that does not decrypt fails the pass, logs its output, before it gathers`, async () => {
  const fs = cloned({ [MAIN_KEY]: `AGE-SECRET-KEY-NEW\n` })
  const { deps, ran, lines } = host(
    { "deno task env:decrypt": no(1, `no identity matched`) },
    undefined,
    undefined,
    fs,
  )
  expect(await updatePass(deps)).toEqual({
    success: false,
    error: `deno task env:decrypt failed: no identity matched`,
  })
  expect(ran).toEqual([`deno task env:decrypt`])
  expect(lines).toContain(`stdout:\n\nstderr:\nno identity matched`)
  expect(await fs.readText(MARKER)).toBeNull()
})

Deno.test(`a main checkout with no age key leaves the clone's key as it is and the pass goes on`, async () => {
  const fs = cloned({ [CLONE_KEY]: `AGE-SECRET-KEY-KEPT\n` })
  const { deps, ran } = host({}, undefined, undefined, fs)
  expect((await updatePass(deps)).success).toBe(true)
  expect(fs.files.get(CLONE_KEY)).toBe(`AGE-SECRET-KEY-KEPT\n`)
  expect(ran).toContain(DEPLOY)
})

Deno.test(`every command of a pass without a push runs in the update's own clone, never in the main checkout`, async () => {
  const paths = {
    checkout: CLONE,
    installation: INSTALL,
    key: MAIN_KEY,
    envRepo: null,
    state: `/h/state.json`,
    hold: HOLD,
    updateHold: UPDATE_HOLD,
  }
  const fs = memoryFileSystem({
    [MAIN_KEY]: `AGE-SECRET-KEY-NEW\n`,
    [paths.state]: JSON.stringify({ deployed: OLD, tried: OLD, failures: 0 }),
  })
  const seen: [string, string | undefined][] = []
  const answers: Record<string, string> = {
    "git rev-parse --verify --quiet origin/main^{commit}": `${NEW}\n`,
    "git remote get-url origin": `git@github.com:spy4x/ringmaster.git\n`,
    "git symbolic-ref --quiet --short HEAD": `main\n`,
  }
  const exec = (argv: readonly string[], options: RunCommandOptions = {}) => {
    const key = argv.join(` `)
    seen.push([key, options.cwd])
    return Promise.resolve(ok(answers[key] ?? ``))
  }
  const deps: UpdateDeps = {
    ...updateDeps(paths, exec, fs, parentEnv),
    releaseTarget: (_deps, target) => Promise.resolve({ target, images: false }),
    github: {
      mainCommits: () => Promise.resolve([{ oid: NEW, state: `SUCCESS`, contexts: [pushCheck] }]),
    },
  }
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(seen.map(([key]) => key)).toEqual([
    CLONE_COMMAND,
    `deno task env:decrypt`,
    `git fetch --quiet origin main`,
    `git rev-parse --verify --quiet origin/main^{commit}`,
    `git remote get-url origin`,
    `git symbolic-ref --quiet --short HEAD`,
    `git status --porcelain`,
    `git merge-base --is-ancestor HEAD ${NEW}`,
    `git merge-base --is-ancestor ${OLD} ${NEW}`,
    ...DEPLOY_STEPS,
  ])
  expect(seen.filter(([, cwd]) => cwd !== CLONE)).toEqual([[CLONE_COMMAND, `/h`]])
  expect(fs.files.get(CLONE_KEY)).toBe(`AGE-SECRET-KEY-NEW\n`)
})

Deno.test(`the host's push runs in the installation while the clone cannot be made`, async () => {
  const paths = {
    checkout: CLONE,
    installation: INSTALL,
    key: null,
    envRepo: null,
    state: `/h/s`,
    hold: HOLD,
    updateHold: UPDATE_HOLD,
  }
  const held = { ...erredSince(`x`), since: Date.now() - HOLD_MS - MIN }
  const fs = memoryFileSystem({ [paths.state]: JSON.stringify(holding(held)) })
  const seen: [string, string | undefined][] = []
  const exec = (argv: readonly string[], options: RunCommandOptions = {}) => {
    seen.push([argv.join(` `), options.cwd])
    return Promise.resolve(argv[1] === `clone` ? no(128, `Permission denied`) : ok())
  }
  await updatePass(updateDeps(paths, exec, fs, parentEnv))
  expect(seen.filter(([key]) => key.startsWith(PUSH)).map(([, cwd]) => cwd)).toEqual([INSTALL])
})

/**
 * The permission flags in `command`, without its env files' flags, the key substitution's
 * included. A `$(…)` inside a flag holds spaces, so a word runs on until the substitution closes.
 */
const flagsOf = (command: string): string[] =>
  (command.replace(/--env-file=\$\(.*?\) /g, ``).match(/(?:\$\([^)]*\)|\S)+/g) ?? [])
    .filter((word) => word.startsWith(`-`))

Deno.test(`the engine:update task may run git, gh, deno and timeout, and read and write only its own folders, with read access to the age key and accounts file`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const command = config.tasks[`engine:update`].command
  expect(command).toContain(
    `-E=ENGINE_WOODPECKER_URL ./infra/scripts/engine-net-hosts.ts --woodpecker)`,
  )
  const flags = flagsOf(command)
  expect(flags).toEqual(flagsOf(PERMISSIONS.join(` `)))
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-R=$HOME/.local/share/issuemill,$HOME/.local/state/issuemill$(deno run --no-prompt -E=ENGINE_CODE_ROOT ./infra/scripts/engine-read-paths.ts key),./infra/envs/.env.accounts$(deno run --no-prompt -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`,
    `-W=$HOME/.local/share/issuemill,$HOME/.local/state/issuemill`,
    `--allow-run=git,gh,deno,timeout`,
  ])
})

const UNIT = `infra/systemd/issuemill-engine-update.service`
// %Y is the unit file's real folder, so the handler is the installation's own copy.
const HANDLER = `/bin/sh %Y/../scripts/engine-unit-failed.sh`

/** The values of `key` in a unit file, in order. */
function values(unit: string, key: string): string[] {
  return [...unit.matchAll(new RegExp(`^${key}=(.*)$`, `gm`))].map((match) => match[1])
}

Deno.test(`a pass that ran exits 0 or REPORTED_FAILURE, never the 1 of a script that cannot load`, () => {
  expect(exitCode({ success: true, output: `deployed aaaaaaa` })).toBe(0)
  expect(exitCode({ success: false, error: `git fetch failed: no network` })).toBe(REPORTED_FAILURE)
  expect(REPORTED_FAILURE).not.toBe(1)
})

Deno.test(`a reported failure succeeds the update unit, and only a pass that cannot run starts its failed handler`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(values(unit, `SuccessExitStatus`)).toEqual([String(REPORTED_FAILURE)])
  const [failed] = values(unit, `OnFailure`)
  expect(failed).toBe(`issuemill-engine-failed@%N.service`)
  const handler = await Deno.readTextFile(`infra/systemd/issuemill-engine-failed@.service`)
  // `-`: a handler that fails never fails its own unit.
  expect(values(handler, `ExecStart`)).toEqual([`-${HANDLER} failed %i`])
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, unknown>
  }
  expect(Object.keys(config.tasks)).toContain(`engine:push`)
})

Deno.test(`a pass that ran ends the failing streak of the update's failed handler`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(values(unit, `ExecStartPost`)).toEqual([`-${HANDLER} ok %N`])
})

Deno.test(`the unit allows 45 minutes for browsers before the deploy marker lifetime`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  const [timeout] = values(unit, `TimeoutStartSec`)
  expect(timeout).toMatch(/^\d+min$/)
  expect(Number.parseInt(timeout) * 60_000).toBe(DEPLOY_MARKER_MAX_MS + 45 * MIN)
})

Deno.test(`the update unit releases held writers without removing another deploy's marker`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(values(unit, `ExecStopPost`)).toEqual([
    `-/bin/sh %Y/../scripts/engine-db-env.sh /bin/sh -c 'test -f %Y/../../.db-upgrade/held-writers.json && cd %Y/../.. && %h/.deno/bin/deno task --config=%Y/../../deno.jsonc db:upgrade --release'`,
  ])
})

/** An environment that holds a secret no child may get, besides every variable some child gets. */
const PARENT_ENV = new Map([
  [`PATH`, `/bin`],
  [`HOME`, `/h`],
  [`SSH_AUTH_SOCK`, `/run/ssh`],
  [`GH_TOKEN`, `ghp_x`],
  [`DBUS_SESSION_BUS_ADDRESS`, `unix:path=/run/bus`],
  [`XDG_RUNTIME_DIR`, `/run/user/1`],
  [`DB_HOST`, `127.0.0.1`],
  [`DB_PORT`, `5442`],
  [`ENGINE_SECRET`, `s3cret`],
])
const parentEnv = { get: (name: string) => PARENT_ENV.get(name) }

/** What `exec` receives for the one command `start` runs through the deps. */
async function childOf(
  start: (deps: UpdateDeps) => Promise<unknown>,
): Promise<{ env?: Record<string, string>; clearEnv?: boolean }> {
  const seen: { env?: Record<string, string>; clearEnv?: boolean }[] = []
  const exec = (_argv: readonly string[], { env, clearEnv }: RunCommandOptions = {}) => {
    seen.push({ clearEnv, env })
    return Promise.resolve(ok())
  }
  const paths = {
    checkout: CLONE,
    installation: INSTALL,
    key: null,
    envRepo: null,
    state: `/h/s`,
    hold: HOLD,
    updateHold: UPDATE_HOLD,
  }
  await start(updateDeps(paths, exec, memoryFileSystem({}), parentEnv)).catch(() => {})
  expect(seen).toHaveLength(1)
  return seen[0]
}

const ran = (argv: string[]) => childOf((deps) => deps.run(argv, 1000))

Deno.test(`git gets PATH, HOME and SSH_AUTH_SOCK only`, async () => {
  expect(await ran([`git`, `fetch`])).toMatchObject({
    clearEnv: true,
    env: { PATH: `/bin`, HOME: `/h`, SSH_AUTH_SOCK: `/run/ssh` },
  })
  expect(Object.keys((await ran([`git`, `fetch`])).env!)).toHaveLength(3)
})

Deno.test(`gh gets the token and the keyring's session bus besides PATH and HOME`, async () => {
  const child = await childOf((deps) => deps.github.mainCommits(`owner/repo`))
  expect(child).toEqual({
    clearEnv: true,
    env: {
      PATH: `/bin`,
      HOME: `/h`,
      GH_TOKEN: `ghp_x`,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/bus`,
      XDG_RUNTIME_DIR: `/run/user/1`,
    },
  })
})

Deno.test(`deno task env:decrypt gets PATH and HOME only`, async () => {
  expect(await ran([`deno`, `task`, `env:decrypt`])).toEqual({
    clearEnv: true,
    env: { PATH: `/bin`, HOME: `/h` },
  })
})

Deno.test(`deno task deploy gets PATH, HOME and SSH_AUTH_SOCK only`, async () => {
  expect(await ran([`deno`, `task`, `deploy`])).toEqual({
    clearEnv: true,
    env: { PATH: `/bin`, HOME: `/h`, SSH_AUTH_SOCK: `/run/ssh` },
  })
})

Deno.test(`deno task deploy under timeout gets the variables of deno task deploy`, async () => {
  expect(await ran(DEPLOY.split(` `))).toEqual({
    clearEnv: true,
    env: { PATH: `/bin`, HOME: `/h`, SSH_AUTH_SOCK: `/run/ssh` },
  })
})

Deno.test(`engine:push gets PATH, HOME, DB_HOST and DB_PORT only`, async () => {
  expect(await ran([`deno`, `task`, `--config=${INSTALL}/deno.jsonc`, `engine:push`, `x`])).toEqual(
    {
      clearEnv: true,
      env: { PATH: `/bin`, HOME: `/h`, DB_HOST: `127.0.0.1`, DB_PORT: `5442` },
    },
  )
})

Deno.test(`any other command gets PATH and HOME only`, async () => {
  expect(await ran([`deno`, `task`, `other`])).toEqual({
    clearEnv: true,
    env: { PATH: `/bin`, HOME: `/h` },
  })
})

Deno.test(`a variable unset in the parent is left out, never set empty`, async () => {
  const env = childEnv([`git`, `fetch`], { get: (name) => name === `PATH` ? `/bin` : undefined })
  expect(env).toEqual({ PATH: `/bin` })
})

Deno.test(`db:upgrade gets PATH, HOME, XDG_CONFIG_HOME, XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS only`, async () => {
  const child = await ran([
    `timeout`,
    `--kill-after=60s`,
    `3600s`,
    `deno`,
    `task`,
    `--config=${INSTALL}/deno.jsonc`,
    `db:upgrade`,
  ])
  expect(child).toEqual({
    clearEnv: true,
    env: {
      PATH: `/bin`,
      HOME: `/h`,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/bus`,
      XDG_RUNTIME_DIR: `/run/user/1`,
    },
  })
  const withConfig = childEnv([`deno`, `task`, `db:upgrade`], {
    get: (name) =>
      ({ PATH: `/bin`, HOME: `/h`, XDG_CONFIG_HOME: `/cfg`, ENGINE_SECRET: `s` })[name],
  })
  expect(withConfig).toEqual({ PATH: `/bin`, HOME: `/h`, XDG_CONFIG_HOME: `/cfg` })
})

const UPGRADE_CMD =
  `timeout --kill-after=60s 3600s deno task --config=${INSTALL}/deno.jsonc db:upgrade`

Deno.test(`a deploy refused for unmoved older Postgres runs db:upgrade once in the installation and deploys again`, async () => {
  let deploys = 0
  const { deps, ran, cwds, written, fs } = host()
  const run = deps.run
  deps.run = async (argv, ms, cwd) => {
    const key = argv.join(` `)
    if (key === DEPLOY || key === DEPLOY_FULL) {
      ran.push(key)
      deploys++
      if (deploys === 1) return no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`)
      await fs.writeText(MARKER, MANUAL)
      return ok()
    }
    return run(argv, ms, cwd)
  }
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(ran.slice(-3)).toEqual([DEPLOY, UPGRADE_CMD, DEPLOY_FULL])
  expect(cwds.get(UPGRADE_CMD)).toBe(INSTALL)
  expect(written).toEqual([{ deployed: NEW, tried: NEW, failures: 0, held: null }])
  expect(await fs.readText(MARKER)).toBe(MANUAL)
})

Deno.test(`a second deploy returning POSTGRES_UPGRADE_NEEDED does not run db:upgrade a second time`, async () => {
  const { deps, ran, written } = host({
    [DEPLOY]: no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`),
    [DEPLOY_FULL]: no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`),
  })
  const result = await updatePass(deps)
  expect(result.success).toBe(false)
  expect(ran.filter((key) => key === DEPLOY)).toHaveLength(1)
  expect(ran.filter((key) => key === DEPLOY_FULL)).toHaveLength(1)
  expect(ran.filter((key) => key === UPGRADE_CMD)).toHaveLength(1)
  expect(written.at(-1)?.failures).toBe(1)
})

Deno.test(`a deploy with nothing deployed yet omits --since`, async () => {
  const { deps, ran } = host(
    { [DEPLOY_FULL]: ok(DONE) },
    undefined,
    NOTHING_DEPLOYED,
  )
  expect((await updatePass(deps)).success).toBe(true)
  expect(ran).toContain(DEPLOY_FULL)
  expect(ran.some((key) => key.includes(`--since`))).toBe(false)
})

Deno.test(`a deploy failing with exit 1 (rollback or newer version) never runs db:upgrade`, async () => {
  const { deps, ran } = host({ [DEPLOY]: no(1, `Refusing to start: rollback`) })
  const result = await updatePass(deps)
  expect(result.success).toBe(false)
  expect(ran.filter((key) => key === UPGRADE_CMD)).toHaveLength(0)
})

Deno.test(`a failed db:upgrade skips the commit immediately, does not retry, and sends one urgent push`, async () => {
  const { deps, ran, written } = host({
    [DEPLOY]: no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`),
    [UPGRADE_CMD]: no(1, `restore failed`),
  })
  const first = await updatePass(deps)
  expect(first).toEqual({
    success: false,
    error: `deploy of aaaaaaa failed (2 of 2): deno task db:upgrade: restore failed`,
  })
  expect(ran.filter((key) => key === DEPLOY)).toHaveLength(1)
  expect(ran.filter((key) => key === UPGRADE_CMD)).toHaveLength(1)
  expect(written.at(-1)?.failures).toBe(MAX_FAILURES)
  const pushes = ran.filter((key) =>
    key.startsWith(`${PUSH} --urgent --title issuemill: Postgres upgrade failed`)
  )
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain(`aaaaaaa`)
  expect(pushes[0]).toContain(REPO)
  expect(pushes[0]).toContain(`skips it until main moves`)
  // Next pass skips the commit without retrying deploy or db:upgrade.
  const second = await updatePass(deps)
  expect(second).toEqual({
    success: true,
    output:
      `deployed nothing: aaaaaaa failed to deploy 2 times; waiting for a newer commit. Oldest pending commit on main has waited 0h 0m 0s`,
  })
  expect(ran.filter((key) => key === DEPLOY)).toHaveLength(1)
  expect(ran.filter((key) => key === UPGRADE_CMD)).toHaveLength(1)
  expect(
    ran.filter((key) =>
      key.startsWith(`${PUSH} --urgent --title issuemill: Postgres upgrade failed`)
    ),
  ).toHaveLength(1)
})

Deno.test(`afterDeploy with stopNow marks MAX_FAILURES and pushes once`, () => {
  const fresh: UpdateState = { deployed: OLD, tried: OLD, failures: 0 }
  expect(afterDeploy(fresh, NEW, false, true)).toEqual({
    state: { deployed: OLD, tried: NEW, failures: MAX_FAILURES, inRow: MAX_FAILURES },
    push: true,
  })
})

Deno.test(`afterDeploy pushes on the second failure in a row when each is another commit`, () => {
  const fresh: UpdateState = { deployed: OLD, tried: OLD, failures: 0 }
  const commits = [`a`, `b`, `c`].map((letter) => letter.repeat(40))
  let state = fresh
  const pushes = commits.map((commit) => {
    const next = afterDeploy(state, commit, false)
    state = next.state
    return next.push
  })
  expect(pushes).toEqual([false, true, false])
  const worked = afterDeploy(state, NEW, true).state
  expect(afterDeploy(worked, commits[0], false).push).toBe(false)
})

/** The pushes of deploys that all fail, one per commit named by a letter. */
function pushesOf(letters: string, from: UpdateState): boolean[] {
  let state = from
  return [...letters].map((letter) => {
    const next = afterDeploy(state, letter.repeat(40), false)
    state = next.state
    return next.push
  })
}

Deno.test(`afterDeploy pushes once for a run of failures, also when a commit fails twice in it`, () => {
  const fresh: UpdateState = { deployed: OLD, tried: OLD, failures: 0 }
  expect(pushesOf(`abb`, fresh)).toEqual([false, true, false])
  expect(pushesOf(`aabbcc`, fresh)).toEqual([false, true, false, false, false, false])
  const upgrade = afterDeploy(fresh, NEW, false, true)
  expect(pushesOf(`ab`, upgrade.state)).toEqual([false, false])
})

Deno.test(`a failure push that never went out goes out again at each new failed commit, until it does`, async () => {
  const answers: Record<string, RunCommandResult> = {
    [DEPLOY]: no(1, `ssh: refused`),
    [PUSH]: no(1, `ntfy down`),
  }
  let state: UpdateState = { deployed: OLD, tried: `c`.repeat(40), failures: 1, inRow: 1 }
  const sent: number[] = []
  for (const letter of [`d`, `e`, `f`, `a`]) {
    const oid = letter.repeat(40)
    if (letter === `f`) answers[PUSH] = ok()
    const { deps, ran } = host(
      { ...answers, "git rev-parse --verify --quiet origin/main^{commit}": ok(`${oid}\n`) },
      [{ oid, state: `SUCCESS`, contexts: [pushCheck] }],
      state,
    )
    await updatePass(deps)
    sent.push(failurePushes(ran).length)
    state = await deps.readState()
  }
  expect(sent).toEqual([1, 1, 1, 0])
  expect(state.unsent).toBeUndefined()
})

Deno.test(`a pass whose deploy fails after another commit's did pushes that both failed`, async () => {
  const { deps, ran } = host(
    { [DEPLOY]: no(1, `ssh: refused`) },
    undefined,
    { deployed: OLD, tried: `c`.repeat(40), failures: 1, inRow: 1 },
    cloned({}),
  )
  await updatePass(deps)
  const push = ran.find((command) => command.startsWith(PUSH))
  expect(push).toContain(`last 2 deploys`)
  expect(push).toContain(`tries again at the next hourly release`)
})

/** A pass whose deploy fails for the second time, so it pushes; answers the push and the result. */
async function failedDeploy(
  files: Record<string, string>,
  answers: Record<string, RunCommandResult> = { [DEPLOY]: no(1, `ssh: refused`) },
  readHold?: () => Promise<never>,
) {
  const { deps, ran } = host(
    answers,
    undefined,
    { deployed: OLD, tried: NEW, failures: 1 },
    cloned(files),
  )
  if (readHold) {
    const { fs } = deps
    deps.fs = {
      ...fs,
      exists: (path) => fs.exists(path),
      readText: (path) => path === HOLD ? readHold() : fs.readText(path),
    }
  }
  const result = await updatePass(deps)
  const push = ran.find((key) => key.startsWith(`${PUSH} --urgent`)) ?? ``
  return { push, error: result.success ? `` : result.error }
}

const HELD = `The engine starts nothing until a deploy succeeds: a migration stopped.`

for (
  const [title, answers] of [
    [`deploy failed`, undefined],
    [`Postgres upgrade failed`, {
      [DEPLOY]: no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`),
      [UPGRADE_CMD]: no(1, `restore failed`),
    }],
  ] as const
) {
  Deno.test(`the "${title}" push and the pass's error say the engine is held, and why`, async () => {
    const { push, error } = await failedDeploy({ [HOLD]: `a migration stopped\n` }, answers)
    expect(push).toContain(title)
    expect(push).toContain(`until main moves. ${HELD} Read why:`)
    expect(error).toContain(`. ${HELD}`)
  })
}

Deno.test(`a failed deploy that left no hold says nothing about one`, async () => {
  const { push, error } = await failedDeploy({})
  expect(push).toContain(`until main moves. Read why:`)
  expect(error).toBe(`deploy of aaaaaaa failed (2 of 2): deno task deploy: ssh: refused`)
})

Deno.test(`an empty hold file still counts, without a reason`, async () => {
  const { push } = await failedDeploy({ [HOLD]: `` })
  expect(push).toContain(`until a deploy succeeds: no reason was written. Read why:`)
})

Deno.test(`a hold that cannot be read keeps the push and says the engine may be held`, async () => {
  const denied = () => Promise.reject(new Error(`Permission denied`))
  const { push, error } = await failedDeploy({}, undefined, denied)
  expect(push).toContain(`The engine may be held: the hold file could not be read. Read why:`)
  expect(error).toContain(`deploy of aaaaaaa failed`)
})

const FAILED_TITLE = `issuemill: deploy failed`
const UPGRADE_TITLE = `issuemill: Postgres upgrade failed`
/** The failure pushes a fake host ran, either title. */
const failurePushes = (ran: string[]) =>
  ran.filter((key) =>
    [FAILED_TITLE, UPGRADE_TITLE].some((title) =>
      key.startsWith(`${PUSH} --urgent --title ${title}`)
    )
  )
/** A commit that failed twice, whose failure push has not gone out. */
const owing = (over: Partial<UpdateState> = {}): UpdateState => ({
  deployed: OLD,
  tried: NEW,
  failures: MAX_FAILURES,
  unsent: { title: FAILED_TITLE, body: `could not deploy aaaaaaa` },
  ...over,
})
const OWED_PUSH = `${PUSH} --urgent --title ${FAILED_TITLE} could not deploy aaaaaaa`
/** A host whose next deploy of NEW is its second failure, and whose push fails. */
function failingTwice() {
  const answers: Record<string, RunCommandResult> = {
    [DEPLOY]: no(1, `ssh: refused`),
    [PUSH]: no(1, `ntfy down`),
  }
  return { answers, ...host(answers, undefined, { deployed: OLD, tried: NEW, failures: 1 }) }
}
/** `answers` and commits under which origin/main is NEWER with `state`. */
const newer = (state: string, answers: Record<string, RunCommandResult> = {}) =>
  host(
    { "git rev-parse --verify --quiet origin/main^{commit}": ok(`${NEWER}\n`), ...answers },
    [{ oid: NEWER, state, contexts: [pushCheck] }],
    owing(),
  )

Deno.test(`a deploy failed push that cannot go out is marked unsent with the failures`, async () => {
  const { deps, ran } = failingTwice()
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(1)
  const state = await deps.readState()
  expect(state.failures).toBe(MAX_FAILURES)
  expect(state.unsent?.title).toBe(FAILED_TITLE)
  expect(failurePushes(ran)[0]).toBe(
    `${PUSH} --urgent --title ${FAILED_TITLE} ${state.unsent?.body}`,
  )
})

Deno.test(`an unsent deploy failed push goes out on the next pass, once`, async () => {
  const { deps, ran, answers } = failingTwice()
  await updatePass(deps)
  delete answers[PUSH]
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(2)
  expect(failurePushes(ran)[1]).toBe(failurePushes(ran)[0])
  expect((await deps.readState()).unsent).toBeUndefined()
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(2)
})

Deno.test(`an unsent push that fails again stays marked and goes out on the pass after`, async () => {
  const { deps, ran, answers } = failingTwice()
  await updatePass(deps)
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(2)
  expect((await deps.readState()).unsent?.title).toBe(FAILED_TITLE)
  delete answers[PUSH]
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(3)
  expect((await deps.readState()).unsent).toBeUndefined()
})

Deno.test(`an unsent Postgres upgrade failed push is retried with its own title`, async () => {
  const answers: Record<string, RunCommandResult> = {
    [DEPLOY]: no(POSTGRES_UPGRADE_NEEDED, `Refusing to start`),
    [UPGRADE_CMD]: no(1, `restore failed`),
    [PUSH]: no(1, `ntfy down`),
  }
  const { deps, ran } = host(answers)
  await updatePass(deps)
  delete answers[PUSH]
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(2)
  expect(failurePushes(ran)[1]).toBe(failurePushes(ran)[0])
  expect(failurePushes(ran)[1]).toContain(`--title ${UPGRADE_TITLE}`)
})

Deno.test(`a pass that fails keeps the unsent push for the next failed twice pass`, async () => {
  const answers: Record<string, RunCommandResult> = {
    "git fetch --quiet origin main": no(128, `no network`),
  }
  const { deps, ran } = host(answers, undefined, owing())
  expect((await updatePass(deps)).success).toBe(false)
  expect(failurePushes(ran)).toEqual([])
  expect((await deps.readState()).unsent).toEqual(owing().unsent)
  delete answers[`git fetch --quiet origin main`]
  await updatePass(deps)
  expect(failurePushes(ran)).toEqual([OWED_PUSH])
})

Deno.test(`a skip for pending checks keeps the unsent push and sends nothing`, async () => {
  const { deps, ran } = newer(`PENDING`)
  await updatePass(deps)
  expect(failurePushes(ran)).toEqual([])
  expect((await deps.readState()).unsent).toEqual(owing().unsent)
})

Deno.test(`main back at the deployed commit sends no unsent push`, async () => {
  const { deps, ran } = host({}, undefined, { ...owing(), deployed: NEW, tried: OLD })
  await updatePass(deps)
  expect(failurePushes(ran)).toEqual([])
})

Deno.test(`a newer commit that deploys drops the unsent push`, async () => {
  const { deps, ran } = newer(`SUCCESS`)
  await updatePass(deps)
  expect(failurePushes(ran)).toEqual([])
  const state = await deps.readState()
  expect(state.deployed).toBe(NEWER)
  expect(state.unsent).toBeUndefined()
})

Deno.test(`a newer commit that fails sends its own push in place of the unsent one`, async () => {
  const { deps, ran } = newer(`SUCCESS`, { [DEPLOY]: no(1, `ssh: refused`) })
  await updatePass(deps)
  expect(failurePushes(ran)).toHaveLength(1)
  expect(failurePushes(ran)[0]).toContain(`last 3 deploys`)
  const state = await deps.readState()
  expect(state).toMatchObject({ tried: NEWER, failures: 1 })
  expect(state.unsent).toBeUndefined()
})

Deno.test(`sending an unsent push clears a hold`, async () => {
  const { deps, ran } = host({}, undefined, owing({ held: dirtySince(T0) }))
  await updatePass(deps)
  expect(failurePushes(ran)).toEqual([OWED_PUSH])
  expect((await deps.readState()).held).toBeNull()
})

Deno.test(`a failed write of the unsent mark still stores it, and the commit is not deployed again`, async () => {
  const { deps, ran } = failingTwice()
  const write = deps.writeState
  let failed = false
  deps.writeState = (state) => {
    if (failed || !state.unsent) return write(state)
    failed = true
    return Promise.reject(new Error(`disk full`))
  }
  expect(await updatePass(deps)).toEqual({ success: false, error: `disk full` })
  const state = await deps.readState()
  expect(state.failures).toBe(MAX_FAILURES)
  expect(state.unsent?.title).toBe(FAILED_TITLE)
  await updatePass(deps)
  expect(ran.filter((key) => key === DEPLOY)).toHaveLength(1)
})

Deno.test(`a failed first write after a deploy sends nothing and stores the failures with the mark`, async () => {
  const { deps, ran } = failingTwice()
  const write = deps.writeState
  let failed = false
  deps.writeState = (state) => {
    if (failed) return write(state)
    failed = true
    return Promise.reject(new Error(`disk full`))
  }
  expect(await updatePass(deps)).toEqual({ success: false, error: `disk full` })
  expect(failurePushes(ran)).toEqual([])
  const state = await deps.readState()
  expect(state.failures).toBe(MAX_FAILURES)
  expect(state.unsent?.title).toBe(FAILED_TITLE)
})

Deno.test(`a state file whose unsent push alone is malformed keeps what it deployed and drops it`, async () => {
  const kept = { deployed: NEW, tried: OLD, failures: 1 }
  for (const unsent of [5, null, { title: `issuemill: deploy failed` }]) {
    const fs = memoryFileSystem({ "/s/state.json": JSON.stringify({ ...kept, unsent }) })
    const read = await readUpdateState(fs, `/s/state.json`)
    expect(read).toMatchObject(kept)
    expect(read.unsent).toBeUndefined()
  }
})

Deno.test(`a state file whose hold is malformed drops its unsent push too`, async () => {
  const fs = memoryFileSystem({ "/s/state.json": JSON.stringify({ ...owing(), held: 5 }) })
  const read = await readUpdateState(fs, `/s/state.json`)
  expect(read).toMatchObject({ tried: NEW, failures: MAX_FAILURES, held: null })
  expect(read.unsent).toBeUndefined()
})

Deno.test(`a state file with an unsent push reads as is`, async () => {
  const fs = memoryFileSystem({ "/s/state.json": JSON.stringify(owing()) })
  expect(await readUpdateState(fs, `/s/state.json`)).toEqual(owing())
})

Deno.test(`an unsent push of a held engine keeps the hold's reason for its retry`, async () => {
  const answers: Record<string, RunCommandResult> = {
    [DEPLOY]: no(1, `ssh: refused`),
    [PUSH]: no(1, `ntfy down`),
  }
  const tried = { deployed: OLD, tried: NEW, failures: 1 }
  const { deps, ran } = host(answers, undefined, tried, cloned({ [HOLD]: `a migration stopped\n` }))
  await updatePass(deps)
  delete answers[PUSH]
  await updatePass(deps)
  const sent = failurePushes(ran)
  expect(sent).toHaveLength(2)
  expect(sent[1]).toContain(HELD)
  expect(sent[1]).toBe(sent[0])
})

const pushCheck = { context: `ci/woodpecker/push/ci`, state: `SUCCESS`, targetUrl: null }
const run = { number: 71, event: `manual`, ref: `refs/heads/main`, commit: NEW }
const steps = [
  { name: `browser`, state: `success`, id: 20 },
  { name: `lighthouse`, state: `success` },
]
const workflow = { name: `ci-browser`, state: `success`, children: steps }
const server = {
  name: `ci`,
  state: `success`,
  children: [`check`, `secrets`, `integration`, `runtimes`].map((name) => ({
    name,
    state: `success`,
  })),
}
const shard = {
  name: `e2e-nightly`,
  state: `success`,
  children: [{ name: `e2e-full`, state: `success`, id: 21 }],
}
const secondShard = {
  ...shard,
  children: [{ ...shard.children[0], id: 22 }],
}
const passed = { ...run, status: `success`, workflows: [workflow, server, shard, secondShard] }

/** Answer the real update pass with one pinned manual pipeline and count its starts. */
function candidate(result: unknown, started = run) {
  const commits: MainCommit[] = [{ oid: NEW, state: `SUCCESS`, contexts: [pushCheck] }]
  const fake = host({}, commits)
  fake.deps.releaseTarget = releaseTarget
  fake.clock.now = Date.UTC(2026, 11, 28, 5) // Noon in Vietnam
  const starts: string[] = []
  fake.deps.ci.fetch = (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === `/api/repos/15/pipelines` && init?.method === `POST`) {
      starts.push(JSON.parse(String(init.body)).branch)
      return Promise.resolve(Response.json(started))
    }
    if (path === `/api/repos/15/pipelines/71`) return Promise.resolve(Response.json(result))
    if (/\/api\/repos\/15\/logs\/71\/(20|21|22)$/.test(path)) {
      return Promise.resolve(Response.json([{ data: btoa(`  5 passed (3.2s)`) }]))
    }
    return Promise.resolve(Response.json({ id: 15, cancel_previous_pipeline_events: [] }))
  }
  return { ...fake, starts, commits }
}

const cancelled = { ...pushCheck, state: `ERROR`, description: `Pipeline was canceled` }
const images = [`image-api`, `image-spa-prod`, `image-admin-prod`, `image-mpa-prod`]
  .map((name) => ({ name, state: `success` }))
const built = { ...server, children: [...server.children, ...images] }
const verified = { ...passed, workflows: [workflow, built, shard, secondShard] }
const suiteFile = `${dirname(UPDATE_HOLD)}/hourly-suite.json`

/** Run the suite while the push is pending, then answer exact lookups after cancellation. */
async function afterCancellation(result = verified, push = cancelled) {
  const fake = candidate(result, result)
  const { deps, commits } = fake
  commits[0] = main([NEW, `PENDING`])[0]
  await updatePass(deps)
  commits[0] = main([NEW, `ERROR`])[0]
  const contexts = { totalCount: 1, nodes: [push] as object[] }
  const object = { oid: NEW, statusCheckRollup: { contexts } }
  const lookups: string[][] = []
  const original = deps.run
  deps.run = (argv, ms, cwd) => {
    if (argv[2] !== `graphql`) return original(argv, ms, cwd)
    lookups.push([...argv])
    return Promise.resolve(ok(JSON.stringify({ data: { repository: { object } } })))
  }
  return { ...fake, contexts, object, lookups }
}

for (const where of [`at the same tip`, `outside history`]) {
  Deno.test(`#3079 a verified cancellation deploys next pass ${where}`, async () => {
    const { deps, commits, fs, starts, ran, lookups } = await afterCancellation()
    expect(JSON.parse((await fs.readText(suiteFile))!).waiting).toBe(NEW)
    if (where === `outside history`) commits.length = 0
    expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
    expect(JSON.parse((await fs.readText(suiteFile))!)).toMatchObject({ green: NEW, waiting: null })
    expect(starts).toEqual([`main`])
    expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
    expect(lookups).toHaveLength(2)
    for (const argv of lookups) expect(argv.join(` `)).toContain(NEW)
  })
}

Deno.test(`a push cancelled before it started deploys next pass`, async () => {
  const skipped = { ...cancelled, description: `Pipeline was skipped` }
  const { deps, ran } = await afterCancellation(verified, skipped)
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`#3079 a green push outside history needs no image proof with 100 passing checks`, async () => {
  const { deps, commits, contexts, ran } = await afterCancellation(passed)
  commits.length = 0
  contexts.nodes = [
    { ...pushCheck, description: null },
    { context: `nightly`, state: `SUCCESS`, description: null },
    ...Array.from({ length: 98 }, (_, index) => ({
      name: `check-${index}`,
      status: `COMPLETED`,
      conclusion: `SUCCESS`,
    })),
  ]
  contexts.totalCount = 100
  await updatePass(deps)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`#3079 a late failure outside history stops a verified deployment`, async () => {
  const { deps, commits, contexts, ran, lookups } = await afterCancellation()
  commits.length = 0
  await releaseTarget(deps, NEW, false)
  expect(lookups).toHaveLength(1)
  contexts.nodes.push({ name: `late`, status: `COMPLETED`, conclusion: `FAILURE` })
  contexts.totalCount++
  await updatePass(deps)
  expect(lookups).toHaveLength(2)
  expect(ran).not.toContain(DEPLOY)
})

for (
  const [reason, nodes] of Object.entries({
    failure: [{ ...cancelled, state: `FAILURE` }],
    ambiguous: [{ ...cancelled, description: `Pipeline was canceled?` }],
    pending: [{ ...cancelled, state: `PENDING` }],
    absent: [{ ...cancelled, context: `another`, state: `SUCCESS` }],
    duplicate: [cancelled, cancelled],
    unrelated: [cancelled, { context: `another`, state: `FAILURE`, description: null }],
    running: [cancelled, { name: `another`, status: `IN_PROGRESS`, conclusion: `SUCCESS` }],
    malformed: [cancelled, {}],
    truncated: [cancelled],
    mismatch: [cancelled],
  })
) {
  Deno.test(`#3079 ${reason} in exact checks cannot promote waiting`, async () => {
    const { deps, contexts, object, fs, ran } = await afterCancellation()
    contexts.nodes = nodes
    contexts.totalCount = nodes.length + Number(reason === `truncated`)
    if (reason === `mismatch`) object.oid = MID
    await updatePass(deps)
    expect(JSON.parse((await fs.readText(suiteFile))!).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
  })
}

for (
  const [reason, result] of Object.entries({
    incomplete: { ...verified, workflows: [workflow, built, shard] },
    failed: { ...verified, status: `failure` },
    legacy: passed,
  })
) {
  Deno.test(`#3079 ${reason} suite cannot excuse cancellation`, async () => {
    const { deps, fs, ran } = await afterCancellation(result)
    await updatePass(deps)
    expect(JSON.parse((await fs.readText(suiteFile))!).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
  })
}

for (const state of [`missing`, `skipped`, `failure`, `duplicate`]) {
  Deno.test(`#3079 a ${state} image cannot excuse cancellation`, async () => {
    const result = structuredClone(verified)
    const children = result.workflows[1].children
    if (state === `missing`) children.pop()
    else if (state === `duplicate`) children.push(images[0])
    else children[server.children.length].state = state
    const { deps, fs, ran } = await afterCancellation(result)
    await updatePass(deps)
    expect(JSON.parse((await fs.readText(suiteFile))!).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
  })
}

for (const proof of [`legacy`, `another SHA`]) {
  Deno.test(`#3079 saved evidence from ${proof} cannot excuse cancellation`, async () => {
    const { deps, commits, fs, ran } = await afterCancellation()
    const gate = JSON.parse((await fs.readText(suiteFile))!)
    gate.waitingImages = proof === `legacy` ? undefined : MID
    await fs.writeText(suiteFile, JSON.stringify(gate))
    commits.length = 0
    await updatePass(deps)
    expect(JSON.parse((await fs.readText(suiteFile))!).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
  })
}

for (const newer of [`waiting`, `failed`, `pending`]) {
  Deno.test(`#3079 green image proof survives a newer ${newer} run`, async () => {
    const result = structuredClone(verified)
    const { deps, commits, clock, ran } = await afterCancellation(result)
    await releaseTarget(deps, NEW, false)
    result.commit = MID
    if (newer === `failed`) result.status = `failure`
    if (newer === `waiting`) result.workflows[1].children.pop()
    commits.unshift(...main([MID, `PENDING`]))
    clock.now += HOLD_MS
    const original = deps.run
    deps.run = (argv, ms, cwd) =>
      argv[1] === `rev-parse` ? Promise.resolve(ok(MID)) : original(argv, ms, cwd)
    const fetch = deps.ci.fetch
    deps.ci.fetch = (url, init) => {
      if (newer === `pending` && String(url).endsWith(`/pipelines/71`)) clock.now += 60 * MIN
      return fetch(url, init)
    }
    await updatePass(deps)
    expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
    expect((await deps.readState()).deployed).toBe(NEW)
  })
}

Deno.test(`#2966 hourly and daily ticks resume the actual launch after finishing an older run`, async () => {
  for (const daily of [false, true]) {
    const launched = { ...run, commit: NEWER }
    const { deps, clock, fs, starts, ran } = candidate({ ...passed, commit: NEWER }, launched)
    if (!daily) clock.now -= HOLD_MS
    const file = `${dirname(UPDATE_HOLD)}/hourly-suite.json`
    const pending = { ...run, number: 70, commit: MID }
    await fs.mkdirp(dirname(file))
    const gate = { hour: -1, last: null, green: null, pending, waiting: null }
    await fs.writeText(file, JSON.stringify(gate))
    const fetch = deps.ci.fetch
    deps.ci.fetch = (url, init) => {
      if (String(url).endsWith(`/pipelines/70`)) {
        expect(starts).toEqual([])
        return Promise.resolve(Response.json({ ...passed, ...pending }))
      }
      if (String(url).endsWith(`/pipelines/71`)) {
        deps.ci.fetch = fetch
        clock.now += 45 * MIN
        return Promise.reject(new DOMException(`timeout`, `TimeoutError`))
      }
      return fetch(url, init)
    }
    expect(await updatePass(deps)).toEqual({
      success: false,
      error: `browser and integration pipeline 71 for ${NEWER.slice(0, 7)} timed out`,
    })
    expect(JSON.parse((await fs.readText(file))!)).toMatchObject({ last: MID, pending: launched })
    await updatePass(deps)
    expect(JSON.parse((await fs.readText(file))!)).toMatchObject({ last: NEWER, pending: null })
    expect(starts).toEqual([`main`])
    expect(ran).not.toContain(DEPLOY)
  }
})

Deno.test(`#2966 a hotfix rejects a different launch commit before saving it`, async () => {
  const { deps, fs, ran } = candidate(passed, { ...run, commit: NEWER })
  expect(await updatePass(deps, true)).toEqual({
    success: false,
    error: `browser run missing or main moved before launch`,
  })
  const file = `${dirname(UPDATE_HOLD)}/hourly-suite.json`
  expect(JSON.parse((await fs.readText(file))!).pending).toBeNull()
  expect(ran).not.toContain(DEPLOY)
})

Deno.test(`#2966 invalid manual launches fail for both the timer and hotfixes`, async () => {
  for (const hotfix of [false, true]) {
    for (const invalid of [{ number: 0 }, { event: `push` }, { ref: `other` }, { commit: `bad` }]) {
      const { deps } = candidate(passed, { ...run, ...invalid })
      expect(await updatePass(deps, hotfix)).toEqual({
        success: false,
        error: `browser run missing or main moved before launch`,
      })
    }
  }
})

Deno.test(`#2580 a new tip during the browser run cannot replace the tested commit`, async () => {
  const { deps, commits, ran, starts } = candidate(passed)
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    if (init?.method === `POST`) commits.unshift({ ...commits[0], oid: MID })
    return fetch(url, init)
  }
  await updatePass(deps)
  expect(starts).toEqual([`main`])
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  await updatePass(deps)
  expect(starts).toHaveLength(1)
})

Deno.test(`#2836 a suite lookup timeout names the request and starts nothing`, async () => {
  const { deps, starts } = candidate(passed)
  const fetch = deps.ci.fetch
  let lookups = 0
  deps.ci.fetch = (url, init) => {
    // The push cancellation check looks up the same repository first.
    if (String(url).includes(`/repos/lookup/`) && ++lookups === 2) {
      return Promise.reject(new DOMException(`timeout`, `TimeoutError`))
    }
    return fetch(url, init)
  }
  expect(await updatePass(deps)).toEqual({ success: false, error: `Woodpecker lookup timed out` })
  expect(starts).toEqual([])
})

Deno.test(`#2836 a launch timeout waits until the next hour to start again`, async () => {
  const { deps, clock, starts, ran } = candidate(passed)
  clock.now -= HOLD_MS
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    const response = fetch(url, init)
    if (init?.method === `POST` && starts.length === 1) {
      return Promise.reject(new DOMException(`timeout`, `TimeoutError`))
    }
    return response
  }
  expect(await updatePass(deps)).toEqual({ success: false, error: `Woodpecker launch timed out` })
  await updatePass(deps)
  expect(starts).toEqual([`main`])
  clock.now += HOLD_MS
  await updatePass(deps)
  expect(starts).toEqual([`main`, `main`])
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

/** Advance fake time in 30-second poll intervals until the pass settles. */
async function settleWithFakeTime<T>(time: FakeTime, promise: Promise<T>): Promise<T> {
  let done = false
  promise.finally(() => {
    done = true
  })
  for (let i = 0; i < 20 && !done; i++) {
    await time.tickAsync(30_000)
  }
  return await promise
}

Deno.test(`#2836 a poll body timeout resumes the pending pipeline without relaunching`, async () => {
  using time = new FakeTime()
  const { deps, starts, ran, lines } = candidate(passed)
  const fetch = deps.ci.fetch
  let polls = 0
  deps.ci.fetch = (url, init) => {
    if (String(url).endsWith(`/pipelines/71`) && ++polls === 1) {
      return Promise.resolve(
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new BodyReadTimeoutError(30_000)),
          }),
        ),
      )
    }
    return fetch(url, init)
  }
  expect(await settleWithFakeTime(time, updatePass(deps))).toEqual({
    success: true,
    output: `deployed ${NEW.slice(0, 7)}`,
  })
  expect(polls).toBe(2)
  expect(starts).toEqual([`main`])
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  expect(lines.filter((line) => line.includes(`Woodpecker poll`))).toHaveLength(1)
  expect(lines.some((line) => line.includes(`Woodpecker poll timed out`))).toBe(true)
})

Deno.test(`#3556 one poll timeout or network error deploys in the same pass`, async () => {
  const cases = [
    {
      error: new DOMException(`timeout`, `TimeoutError`),
      expected: `Woodpecker poll timed out`,
    },
    { error: new TypeError(`fetch failed`), expected: `fetch failed` },
  ]
  for (const { error, expected } of cases) {
    using time = new FakeTime()
    const { deps, starts, ran, lines } = candidate(passed)
    const fetch = deps.ci.fetch
    let polls = 0
    deps.ci.fetch = (url, init) => {
      if (String(url).endsWith(`/pipelines/71`) && ++polls === 1) {
        return Promise.reject(error)
      }
      return fetch(url, init)
    }
    expect(await settleWithFakeTime(time, updatePass(deps))).toEqual({
      success: true,
      output: `deployed ${NEW.slice(0, 7)}`,
    })
    expect(polls).toBe(2)
    expect(starts).toEqual([`main`])
    expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
    const logged = lines.filter((line) => line.includes(`Woodpecker poll`))
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain(expected)
  }
})

Deno.test(`#3556 repeated poll failures end at the deadline and resume next pass`, async () => {
  using time = new FakeTime()
  const { deps, clock, fs, starts, ran, lines } = candidate(passed)
  const fetch = deps.ci.fetch
  const file = `${dirname(UPDATE_HOLD)}/hourly-suite.json`
  let polls = 0
  let failing = true
  deps.ci.fetch = (url, init) => {
    if (String(url).endsWith(`/pipelines/71`) && failing) {
      polls++
      clock.now += 15 * MIN
      return Promise.reject(new TypeError(`network down`))
    }
    return fetch(url, init)
  }
  expect(await settleWithFakeTime(time, updatePass(deps))).toEqual({
    success: false,
    error: `browser and integration pipeline 71 for ${NEW.slice(0, 7)} timed out`,
  })
  expect(polls).toBe(3)
  expect(lines.filter((line) => line.includes(`Woodpecker poll`))).toHaveLength(3)
  expect(lines.filter((line) => line.includes(`network down`))).toHaveLength(3)
  expect(JSON.parse((await fs.readText(file))!).pending).toMatchObject({ number: 71, commit: NEW })
  expect(ran).not.toContain(DEPLOY)
  failing = false
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(starts).toEqual([`main`])
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`#3556 a missing or stale poll response fails immediately without retrying`, async () => {
  for (const bad of [null, { ...passed, commit: MID }, { ...passed, number: 70 }]) {
    using _time = new FakeTime()
    const { deps, lines } = candidate(bad)
    const fetch = deps.ci.fetch
    let polls = 0
    deps.ci.fetch = (url, init) => {
      if (String(url).endsWith(`/pipelines/71`)) polls++
      return fetch(url, init)
    }
    expect(await updatePass(deps)).toEqual({
      success: false,
      error: `browser and integration pipeline 71 for ${NEW.slice(0, 7)} missing or stale`,
    })
    expect(polls).toBe(1)
    expect(lines.filter((line) => line.includes(`Woodpecker poll`))).toHaveLength(0)
  }
})

Deno.test(`#2836 a launch failure unrelated to timeouts keeps its message`, async () => {
  const { deps } = candidate(passed)
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) =>
    init?.method === `POST` ? Promise.reject(new Error(`offline`)) : fetch(url, init)
  expect(await updatePass(deps)).toEqual({ success: false, error: `offline` })
})

Deno.test(`a browser run that takes long to start is still recorded and released`, async () => {
  const { deps, ran, starts } = candidate(passed)
  const limits = new Map<AbortSignal, number>()
  const timeout = AbortSignal.timeout
  AbortSignal.timeout = (ms) => {
    const signal = timeout(ms)
    limits.set(signal, ms)
    return signal
  }
  const fetch = deps.ci.fetch
  let launch = 0
  deps.ci.fetch = (url, init) => {
    if (init?.method === `POST`) launch = limits.get(init.signal!) ?? 0
    return fetch(url, init)
  }
  try {
    await updatePass(deps)
  } finally {
    AbortSignal.timeout = timeout
  }
  expect(starts).toEqual([`main`])
  expect(launch).toBe(LAUNCH_MS)
  expect(LAUNCH_MS).toBeGreaterThanOrEqual(60_000)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`#2580 no missing, killed, stale, skipped or failed browser result deploys`, async () => {
  for (
    const result of [
      null,
      { ...passed, workflows: [workflow, shard, shard] },
      { ...passed, workflows: [workflow, server, shard] },
      { ...passed, workflows: [workflow, server, shard, { ...shard, children: [] }] },
      {
        ...passed,
        workflows: [workflow, shard, shard, {
          ...server,
          children: server.children.filter((s) => s.name !== `integration`),
        }],
      },
      { ...passed, status: `killed` },
      { ...passed, status: `failure` },
      { ...passed, commit: MID },
      { ...passed, number: 70 },
      { ...passed, event: `cron` },
      { ...passed, workflows: [server, shard, shard, { ...workflow, children: steps.slice(1) }] },
      {
        ...passed,
        workflows: [server, shard, shard, {
          ...workflow,
          children: [...steps.slice(0, 1), { name: `lighthouse`, state: `skipped` }],
        }],
      },
    ]
  ) {
    const { deps, ran, starts, clock } = candidate(result)
    await updatePass(deps)
    await updatePass(deps)
    expect(ran).not.toContain(DEPLOY)
    expect(starts).toEqual([`main`])
    clock.now += HOLD_MS
    await updatePass(deps)
    expect(starts).toHaveLength(1)
    expect(ran).not.toContain(DEPLOY)
    if (result === null) expect(stuckPushes(ran)).toHaveLength(1)
  }
})

Deno.test(`#2580 a different tip at launch or a lost green push during the run holds deployment`, async () => {
  for (const change of [`launch`, `red`, `missing`, `rollback`]) {
    const { deps, ran, commits, fs } = candidate(
      passed,
      change === `launch` ? { ...run, commit: MID } : run,
    )
    const fetch = deps.ci.fetch
    deps.ci.fetch = async (url, init) => {
      if (init?.method === `POST`) {
        if (change === `red`) commits[0].state = `FAILURE`
        if (change === `missing`) commits[0].contexts = []
        if (change === `rollback`) await fs.writeText(UPDATE_HOLD, `stop`)
      }
      return await fetch(url, init)
    }
    await updatePass(deps)
    expect({ change, deployed: ran.includes(DEPLOY) }).toEqual({ change, deployed: false })
  }
})

Deno.test(`#2580 retry a red browser on a green push and require both green at the end`, async () => {
  const { deps, commits, ran, starts } = candidate(passed)
  commits[0].state = `FAILURE`
  commits[0].contexts.push({
    context: `ci/woodpecker/manual/ci`,
    state: `FAILURE`,
    targetUrl: null,
  })
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    if (init?.method === `POST`) {
      commits[0].state = `SUCCESS`
      commits[0].contexts[1].state = `SUCCESS`
    }
    return fetch(url, init)
  }
  await updatePass(deps)
  expect(starts).toEqual([`main`])
  expect(ran).toContain(DEPLOY)
})

Deno.test(`#2972 a noon pass releases immediately and repeated passes do not redeploy`, async () => {
  const { deps, clock, starts, ran } = candidate(passed)
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  await updatePass(deps)
  clock.now += HOLD_MS
  await updatePass(deps)
  expect(starts).toEqual([`main`])
  expect(ran.filter((step) => step === DEPLOY)).toHaveLength(1)
})

Deno.test(`#2972 a saved green cannot replace a newer live revision ahead of the clone`, async () => {
  const { deps, ran, clock } = candidate(passed)
  clock.now = Date.UTC(2026, 11, 28, 20)
  await releaseTarget(deps, NEW, false)
  await deps.writeState({ deployed: NEWER, tried: NEW, failures: 0 })
  const original = deps.run
  deps.run = (argv, ms, cwd) =>
    argv.join(` `) === `git merge-base --is-ancestor ${NEWER} ${NEW}`
      ? Promise.resolve(no(1))
      : original(argv, ms, cwd)
  await updatePass(deps)
  expect(ran).not.toContain(DEPLOY)
  expect((await deps.readState()).deployed).toBe(NEWER)
})

Deno.test(`#2580 a hotfix tests the tip immediately and never substitutes a previous green`, async () => {
  const { deps, clock, ran, starts } = candidate(passed)
  clock.now -= HOLD_MS
  await updatePass(deps, true)
  expect(starts).toEqual([`main`])
  expect(ran).toContain(DEPLOY)
})

Deno.test(`#2580 hourly promotion keeps the last full green across a newer red, reported once per tip`, async () => {
  const { deps, clock, ran, starts, commits, writes } = recovering({
    21: flakyLog([]),
    22: flakyLog([]),
  })
  await releaseTarget(deps, NEW, false)
  const original = deps.run
  let tip = MID
  deps.run = (argv, ms, cwd) =>
    argv[1] === `rev-parse` ? Promise.resolve(ok(tip)) : original(argv, ms, cwd)
  const fetch = deps.ci.fetch
  deps.ci.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname
    const number = tip === MID ? 72 : 73
    if (path.endsWith(`/logs/${number}/12`)) {
      return Response.json(
        [` FAILURES`, `schema snapshot => ./db.test.ts:1:1`].map((line) => ({ data: btoa(line) })),
      )
    }
    const answer = await fetch(url, init)
    if (init?.method === `POST`) return Response.json({ ...run, number, commit: tip })
    if (path.endsWith(`/pipelines/${number}`)) {
      return Response.json({
        ...run,
        number,
        commit: tip,
        status: `failure`,
        workflows: [{
          name: `ci`,
          state: `failure`,
          children: [{ name: `integration`, state: `failure`, id: 12 }],
        }],
      })
    }
    return answer
  }
  for (const next of [MID, MID, `c`.repeat(40)]) {
    tip = next
    if (commits[0].oid !== tip) commits.unshift({ ...commits[0], oid: tip })
    clock.now += HOLD_MS
    await updatePass(deps)
  }
  expect(starts).toHaveLength(3)
  expect(writes.map(({ to }) => to)).toEqual([SUITE_TITLE, `${REPO}#50`])
  const reports = writes.map(({ body }) => body)
  expect(reports[0]).toContain(`schema snapshot`)
  expect(reports[0]).toContain(`${NEW}...${MID}`)
  expect(reports[1]).toContain(`${NEW}...${tip}`)
  expect(ran.filter((step) => DEPLOY_STEPS.includes(step))).toEqual(DEPLOY_STEPS)
})

const SUITE_TITLE = `Repair Issuemill's hourly main suite`
const FLAKY_TITLE = `Repair flaky tests in Issuemill's hourly suite`
type IssueView = Awaited<ReturnType<UpdateDeps[`issues`][`viewIssue`]>>
/** A Playwright log whose summary counts `count` recovered tests and names `titles`. */
const flakyLog = (titles: string[], count = titles.length) => [
  `  ${count} flaky`,
  ...titles.map((title) => `    [chromium] › e2e/a.e2e.ts:3:1 › ${title} ─────`),
  `  1 passed (3.2s)`,
]

/**
 * {@link candidate} with Playwright step ids on `browser` (20) and both e2e shards (21 and 22)
 * and the logs those ids answer with; `20` defaults to a clean passing log unless given, and a
 * missing or `null` log is a 404. Records every issue write.
 */
function recovering(
  logs: Record<number, readonly string[] | null>,
  result: typeof passed = passed,
) {
  const fake = candidate(result)
  const writes: { to: string; body: string; labels?: readonly string[] }[] = []
  const open = new Map<string, { ref: string; body: string; comments: IssueView[`comments`] }>()
  fake.deps.issues = {
    openIssueByTitle: (_repo, title) => Promise.resolve(open.get(title)?.ref ?? null),
    createIssue(_repo, title, body, labels) {
      const ref = `${REPO}#${open.size + 50}`
      writes.push({ to: title, body, labels })
      open.set(title, { ref, body, comments: [] })
      return Promise.resolve(ref)
    },
    commentIssue(ref, body) {
      writes.push({ to: ref, body })
      const issue = [...open.values()].find((found) => found.ref === ref)!
      issue.comments.push({ author: { login: REPO.split(`/`)[0] }, body })
      return Promise.resolve()
    },
    viewIssue(ref) {
      const issue = [...open.values()].find((found) => found.ref === ref)!
      return Promise.resolve(issue as unknown as IssueView)
    },
  }
  const fetch = fake.deps.ci.fetch
  fake.deps.ci.fetch = (url, init) => {
    const step = new URL(String(url)).pathname.match(/\/logs\/71\/(\d+)$/)?.[1]
    if (!step) return fetch(url, init)
    const id = Number(step)
    const lines = id in logs ? logs[id] : id === 20 ? [`  5 passed (3.2s)`] : undefined
    if (!lines) return Promise.resolve(new Response(``, { status: 404 }))
    return Promise.resolve(Response.json(lines.map((line) => ({
      data: btoa(String.fromCharCode(...new TextEncoder().encode(line))),
    }))))
  }
  const gate = async () => JSON.parse((await fake.fs.readText(suiteFile))!)
  return { ...fake, writes, open, gate }
}

/** Fail the first save of the suite state that follows an issue write. */
function loseOneSave(fake: ReturnType<typeof recovering>) {
  const rename = fake.fs.rename.bind(fake.fs)
  let lost = false
  fake.fs.rename = (from, to) => {
    if (lost || to !== suiteFile || !fake.writes.length) return rename(from, to)
    lost = true
    return Promise.reject(new Error(`disk full`))
  }
}

const red = {
  ...passed,
  status: `failure`,
  workflows: passed.workflows.map((flow) =>
    flow.name === `ci` ? { ...flow, state: `failure` } : flow
  ),
}

Deno.test(`a green suite records browser and each shard's recovered test on one issue and still deploys`, async () => {
  const { deps, writes, ran } = recovering({
    20: flakyLog([`browser-one`]),
    21: flakyLog([`one`]),
    22: flakyLog([`two`]),
  })
  await updatePass(deps)
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({
    to: FLAKY_TITLE,
    labels: [`bug`, `p1-tooling`, `origin-agent`],
  })
  for (
    const part of [
      `e2e/a.e2e.ts › browser-one`,
      `e2e/a.e2e.ts › one`,
      `e2e/a.e2e.ts › two`,
      NEW,
      `pipeline 71`,
    ]
  ) {
    expect(writes[0].body).toContain(part)
  }
  expect(
    writes[0].body.startsWith(
      `<!-- agent -->\n<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"other","why":"The hourly suite found flaky tests."} -->\n<!-- recovered-tests 71 -->\n`,
    ),
  ).toBe(true)
  expect(writes[0].body).not.toContain(`could not be read`)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

for (
  const [name, flowName, stepName, logs] of [
    [`browser`, `ci-browser`, `browser`, { 20: null }],
    [`e2e-full`, `e2e-nightly`, `e2e-full`, { 21: null }],
    [`browser rejected`, `ci-browser`, `browser`, { 21: flakyLog([]), 22: flakyLog([]) }],
    [`browser empty`, `ci-browser`, `browser`, { 20: [] }],
    [`e2e-full empty`, `e2e-nightly`, `e2e-full`, { 21: [] }],
  ] as const
) {
  Deno.test(`a green suite with unreadable ${name} retry log blocks deploy and reports the step`, async () => {
    const { deps, writes, ran, gate, lines } = recovering(logs)
    if (name === `browser rejected`) {
      const fetch = deps.ci.fetch
      deps.ci.fetch = (url, init) =>
        String(url).endsWith(`/logs/71/20`)
          ? Promise.reject(new Error(`offline`))
          : fetch(url, init)
    }
    await updatePass(deps)
    expect((await gate()).waiting).toBeNull()
    expect((await gate()).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
    expect(writes.map(({ labels }) => labels)).toEqual([[`bug`, `p1-critical`, `origin-agent`]])
    expect(writes[0].body).toContain(`${flowName} ${stepName}: retry log unreadable`)
    expect(lines).toContain(
      `no log for ${flowName} ${stepName} of pipeline 71: recovered tests unread`,
    )
  })
}

for (const target of [`ci-browser`, `e2e-nightly`] as const) {
  const stepName = target === `ci-browser` ? `browser` : `e2e-full`
  Deno.test(`a green suite with missing ${target} ${stepName} step id blocks deploy and reports the step`, async () => {
    const workflows = passed.workflows.map((flow) => {
      if (flow.name !== target) return flow
      return {
        ...flow,
        children: flow.children.map((step) =>
          step.name === stepName ? { name: step.name, state: step.state } : step
        ),
      }
    })
    const { deps, writes, ran, gate, lines } = recovering({}, {
      ...passed,
      workflows: workflows as typeof passed.workflows,
    })
    await updatePass(deps)
    expect((await gate()).waiting).toBeNull()
    expect((await gate()).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
    expect(writes.map(({ labels }) => labels)).toEqual([[`bug`, `p1-critical`, `origin-agent`]])
    expect(writes[0].body).toContain(`${target} ${stepName}: retry log missing step id`)
    expect(lines).toContain(
      `no log for ${target} ${stepName} of pipeline 71: recovered tests unread`,
    )
  })
}

for (
  const [label, flowName, stepName, logs] of [
    [`browser`, `ci-browser`, `browser`, { 20: flakyLog([`one`], 2) }],
    [`e2e-full`, `e2e-nightly`, `e2e-full`, { 21: flakyLog([`one`], 2) }],
  ] as const
) {
  Deno.test(`a green suite with incomplete ${label} retry summary posts both issues and blocks deploy`, async () => {
    const { deps, writes, ran, gate } = recovering(logs)
    await updatePass(deps)
    expect((await gate()).waiting).toBeNull()
    expect((await gate()).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
    expect(writes.map(({ labels }) => labels)).toEqual([
      [`bug`, `p1-tooling`, `origin-agent`],
      [`bug`, `p1-critical`, `origin-agent`],
    ])
    expect(writes[0].body).toContain(`Some names could not be read`)
    expect(writes[1].body).toContain(`${flowName} ${stepName}: retry result incomplete`)
  })
}

for (
  const [title, marker, result, priority] of [
    [SUITE_TITLE, `hourly-suite`, red, `p1-critical`],
    [FLAKY_TITLE, `recovered-tests`, passed, `p1-tooling`],
  ] as const
) {
  const logs = { 21: flakyLog(result === red ? [] : [`one`]), 22: flakyLog([]) }
  Deno.test(`#3144 ${marker} issue body prevents a duplicate after a lost save`, async () => {
    const fake = recovering(logs, result)
    loseOneSave(fake)
    expect(await updatePass(fake.deps)).toEqual({ success: false, error: `disk full` })
    expect((await fake.gate()).pending).not.toBeNull()
    await updatePass(fake.deps)
    expect(fake.writes.map(({ to, labels }) => [to, labels])).toEqual([[
      title,
      [`bug`, priority, `origin-agent`],
    ]])
    expect(fake.writes[0].body).toContain(`<!-- issue-origin `)
    expect(fake.writes[0].body).toContain(`<!-- ${marker} 71 -->`)
    expect((await fake.gate()).pending).toBeNull()
  })

  Deno.test(`#3144 only the owner's ${marker} comment for this pipeline prevents a repeat`, async () => {
    const fake = recovering(logs, result)
    fake.open.set(title, {
      ref: `${REPO}#13`,
      body: `<!-- ${marker} 70 -->`,
      comments: [{ author: { login: `outsider` }, body: `<!-- ${marker} 71 -->` }],
    })
    loseOneSave(fake)
    expect(await updatePass(fake.deps)).toEqual({ success: false, error: `disk full` })
    await updatePass(fake.deps)
    expect(fake.writes.map(({ to }) => to)).toEqual([`${REPO}#13`])
    expect(fake.writes[0].body.startsWith(`<!-- agent -->\n<!-- ${marker} 71 -->\n`)).toBe(true)
    expect(fake.writes[0].body).not.toContain(`issue-origin`)
    expect((await fake.gate()).pending).toBeNull()
  })

  Deno.test(`a failed ${marker} write keeps the run pending for the next pass`, async () => {
    const fake = recovering(logs, result)
    const create = fake.deps.issues.createIssue
    fake.deps.issues.createIssue = () => {
      fake.deps.issues.createIssue = create
      return Promise.reject(new Error(`GitHub is down`))
    }
    expect(await updatePass(fake.deps)).toEqual({ success: false, error: `GitHub is down` })
    expect((await fake.gate()).pending).not.toBeNull()
    expect(fake.ran).not.toContain(DEPLOY)
    await updatePass(fake.deps)
    expect(fake.writes).toHaveLength(1)
    if (result === passed) expect(fake.ran.slice(-3)).toEqual(DEPLOY_STEPS)
    else expect(fake.ran).not.toContain(DEPLOY)
  })
}

Deno.test(`a green suite without recovered tests makes no issue call`, async () => {
  const log = [`  5 passed (3.2s)`]
  const { deps, ran } = recovering({ 21: log, 22: log })
  const called = () => Promise.reject(new Error(`issue call`))
  deps.issues = {
    openIssueByTitle: called,
    createIssue: called,
    commentIssue: called,
    viewIssue: called,
  }
  await updatePass(deps)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`a failed suite with recovered tests reports both issues and stays blocked`, async () => {
  const { deps, writes, ran, gate } = recovering({ 21: flakyLog([`one`]), 22: flakyLog([]) }, red)
  await updatePass(deps)
  expect(writes.map(({ labels }) => labels)).toEqual([
    [`bug`, `p1-tooling`, `origin-agent`],
    [`bug`, `p1-critical`, `origin-agent`],
  ])
  expect((await gate()).green).toBeNull()
  expect(ran).not.toContain(DEPLOY)
})

for (
  const [evidence, logs] of Object.entries({
    "fewer names than counted": { 21: flakyLog([`one`], 2), 22: flakyLog([]) } as Record<
      number,
      string[]
    >,
    "an unreadable log": { 22: flakyLog([]) } as Record<number, string[]>,
  })
) {
  Deno.test(`a failed suite with ${evidence} stays blocked`, async () => {
    const { deps, writes, ran, gate, lines } = recovering(logs, red)
    await updatePass(deps)
    expect((await gate()).green).toBeNull()
    expect(ran).not.toContain(DEPLOY)
    if (`21` in logs) expect(writes[0].body).toContain(`Some names could not be read`)
    else {
      expect(writes.map(({ labels }) => labels)).toEqual([[`bug`, `p1-critical`, `origin-agent`]])
      expect(lines).toContain(
        `no log for e2e-nightly e2e-full of pipeline 71: recovered tests unread`,
      )
    }
  })
}

Deno.test(`#3144 neither report embeds Markdown images from test names`, async () => {
  const title = String.raw`![plain](https://example.com) \\![escaped](https://example.com)`
  const failed = {
    ...server,
    state: `failure`,
    children: [{ name: `integration`, state: `failure`, id: 12 }],
  }
  const { deps, writes } = recovering({
    21: flakyLog([title]),
    22: flakyLog([]),
    12: [` FAILURES`, `${title} => ./db.test.ts:1:1`],
  }, { ...red, workflows: [workflow, failed, shard, secondShard] })
  await updatePass(deps)
  expect(writes).toHaveLength(2)
  for (const { body } of writes) {
    expect(body).toContain(`[plain]`)
    expect(body).toContain(`[escaped]`)
    expect(body).not.toContain(`![`)
  }
})

Deno.test(`a recovered test's name cannot mention, hide or draw anything`, async () => {
  const { deps, writes } = recovering({
    21: flakyLog([`@someone <!-- <b>bold</b>`]),
    22: flakyLog([]),
  })
  await updatePass(deps)
  expect(writes[0].body).toContain(`＠someone &lt;! -- &lt;b>bold&lt;/b>`)
  expect(writes[0].body).not.toContain(`@someone`)
  expect(writes[0].body).not.toContain(`<b>`)
})

Deno.test(`a record of more than 40 recovered tests says how many it left out`, async () => {
  const titles = Array.from({ length: 43 }, (_, index) => `test ${index}`)
  const { deps, writes } = recovering({ 21: flakyLog(titles), 22: flakyLog([]) })
  await updatePass(deps)
  expect(writes[0].body.match(/^- "/gm)).toHaveLength(40)
  expect(writes[0].body).toContain(`3 more names left out.`)
})

Deno.test(`#2580 a failed hotfix retry revokes an earlier pass of the same SHA`, async () => {
  const result = structuredClone(passed)
  const { deps, clock, ran, starts } = candidate(result)
  await releaseTarget(deps, NEW, false)
  result.status = `failure`
  expect((await updatePass(deps, true)).success).toBe(false)
  clock.now += HOLD_MS
  await updatePass(deps)
  expect(starts).toHaveLength(2)
  expect(ran).not.toContain(DEPLOY)
})

Deno.test(`#2580 a newer green suite on a red push cannot displace a releasable commit`, async () => {
  const result = structuredClone(passed)
  const { deps, clock, ran, commits } = candidate(result, result)
  await releaseTarget(deps, NEW, false)
  const original = deps.run
  deps.run = (argv, ms, cwd) =>
    argv[1] === `rev-parse` ? Promise.resolve(ok(MID)) : original(argv, ms, cwd)
  result.commit = MID
  commits.unshift(...main([MID, `FAILURE`]))
  clock.now += HOLD_MS
  await updatePass(deps)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

Deno.test(`#2972 a slow or unlaunchable hourly suite still promotes the previous green`, async () => {
  for (const slow of [true, false]) {
    const result = structuredClone(passed)
    const { deps, clock, ran, commits } = candidate(result, result)
    await releaseTarget(deps, NEW, false)
    clock.now += HOLD_MS
    const original = deps.run
    deps.run = (argv, ms, cwd) =>
      argv[1] === `rev-parse` ? Promise.resolve(ok(MID)) : original(argv, ms, cwd)
    commits.unshift(...main([MID, `SUCCESS`]))
    result.commit = MID
    const fetch = deps.ci.fetch
    deps.ci.fetch = (url, init) => {
      if (!slow && init?.method === `POST`) return Promise.resolve(Response.json(null))
      if (String(url).endsWith(`/pipelines/71`)) clock.now += 60 * MIN
      return fetch(url, init)
    }
    await updatePass(deps)
    expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  }
})

Deno.test(`#2580 a hotfix can finish a one-hour suite and resume a pending run of its tip`, async () => {
  for (const resume of [false, true]) {
    const { deps, clock, starts, ran } = candidate(passed)
    const fetch = deps.ci.fetch
    deps.ci.fetch = (url, init) => {
      if (String(url).endsWith(`/pipelines/71`)) clock.now += 60 * MIN
      return fetch(url, init)
    }
    if (resume) await updatePass(deps)
    expect(ran).not.toContain(DEPLOY)
    await updatePass(deps, true)
    expect(starts).toEqual([`main`])
    expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  }
})

Deno.test(`#2580 a hotfix rechecks a push that first appeared during the suite`, async () => {
  const { deps, commits, ran } = candidate(passed)
  commits[0].contexts = []
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    if (init?.method === `POST`) commits[0].contexts.push(pushCheck)
    return fetch(url, init)
  }
  await updatePass(deps, true)
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
})

const ENGINE_FILE = `infra/scripts/engine-update.ts`
const SMALL_SCOPES = `check,secrets,integration`
/** A passing run of the three steps that are never filtered out. */
const small = {
  ...passed,
  workflows: [{ ...server, children: server.children.slice(0, 3) }],
}

interface ScopedRun {
  /** The files changed since the base, by the head asked about. */
  files?: (head: string) => string[]
  /** What the first and the replacement pipeline read as. */
  result?: typeof passed
  second?: typeof passed
  /** The commit a start answers, when main moved after the gate was read. */
  launched?: string
  green?: string | null
  greenImages?: string | null
  pending?: Record<string, unknown>
  /** The hour of the last start, as the state file holds it. */
  hour?: number
  deployed?: string | null
  tried?: string | null
  failures?: number
  /** Git commands that answer differently. */
  git?: (argv: string[]) => RunCommandResult | undefined
  cancel?: () => Promise<Response>
}

/** The real update pass over a host whose last green commit is `MID`, recording each start. */
async function scoped(options: ScopedRun = {}) {
  const launched = options.launched ?? NEW
  const commits: MainCommit[] = [NEW, NEWER, MID].map((oid) => ({
    oid,
    state: `SUCCESS`,
    contexts: [pushCheck],
  }))
  const green = options.green === undefined ? MID : options.green
  const deployed = options.deployed === undefined ? green : options.deployed
  const fake = host({}, commits, {
    deployed,
    tried: options.tried ?? null,
    failures: options.failures ?? 0,
  })
  const { deps } = fake
  deps.releaseTarget = releaseTarget
  fake.clock.now = Date.UTC(2026, 11, 28, 5)
  const bodies: unknown[] = []
  const cancels: string[] = []
  const polls: string[] = []
  const issues: string[] = []
  deps.issues.createIssue = (_repo, title) => {
    issues.push(title)
    return Promise.resolve(`${REPO}#42`)
  }
  const run = deps.run
  deps.run = (argv, ms, cwd) => {
    const answer = options.git?.(argv)
    if (answer) return Promise.resolve(answer)
    if (argv.includes(`--end-of-options`)) {
      return Promise.resolve(ok(argv.at(-1)!.replace(`^{commit}`, ``)))
    }
    if (argv[1] === `diff` && argv.includes(`--name-only`)) {
      return Promise.resolve(ok((options.files?.(argv.at(-1)!) ?? [ENGINE_FILE]).join(`\0`)))
    }
    return run(argv, ms, cwd)
  }
  deps.ci.fetch = (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === `/api/repos/15/pipelines` && init?.method === `POST`) {
      bodies.push(JSON.parse(String(init.body)))
      const number = 70 + bodies.length
      return Promise.resolve(Response.json({ ...passed, number, commit: launched }))
    }
    if (path === `/api/repos/15/pipelines/71/cancel`) {
      cancels.push(path)
      return options.cancel?.() ?? Promise.resolve(new Response(null, { status: 204 }))
    }
    if (path === `/api/repos/15/pipelines/71`) {
      polls.push(path)
      return Promise.resolve(Response.json({ ...(options.result ?? small), commit: launched }))
    }
    if (path === `/api/repos/15/pipelines/72`) {
      polls.push(path)
      const second = options.second ?? verified
      return Promise.resolve(Response.json({ ...second, number: 72, commit: launched }))
    }
    if (/\/logs\/7[12]\/(20|21|22)$/.test(path)) {
      return Promise.resolve(Response.json([{ data: btoa(`  5 passed (3.2s)`) }]))
    }
    return Promise.resolve(Response.json({ id: 15, cancel_previous_pipeline_events: [] }))
  }
  await deps.fs.mkdirp(dirname(suiteFile))
  await deps.fs.writeText(
    suiteFile,
    JSON.stringify({
      hour: options.hour ?? -1,
      last: null,
      green,
      greenImages: options.greenImages === undefined ? green : options.greenImages,
      pending: options.pending ?? null,
      waiting: null,
    }),
  )
  const gate = async () => JSON.parse((await deps.fs.readText(suiteFile))!)
  return { ...fake, commits, bodies, cancels, polls, issues, gate }
}

/** The `variables.AFFECTED_SCOPES` of a recorded start, as a list. */
const scopesOf = (body: unknown) =>
  (body as { variables: { AFFECTED_SCOPES: string } }).variables.AFFECTED_SCOPES.split(`,`)

const FULL = { branch: `main` }
const WIDE = (head: string) => [head === NEWER ? `apps/spa/x.ts` : ENGINE_FILE]

Deno.test(`#3349 an engine-only change starts and passes on the unfiltered steps alone`, async () => {
  const { deps, bodies, ran, gate, issues } = await scoped()
  await updatePass(deps)
  expect(bodies).toEqual([
    { branch: `main`, variables: { AFFECTED_BASE: MID, AFFECTED_SCOPES: SMALL_SCOPES } },
  ])
  expect((await gate()).green).toBe(NEW)
  expect(issues).toEqual([])
  expect(ran.slice(-3)).toEqual([
    `git merge --ff-only --quiet ${NEW}`,
    `deno task env:decrypt`,
    `${DEPLOY_FULL} --since ${MID}`,
  ])
})

for (
  const [name, options, hotfix] of [
    [`no green commit`, { green: null }, false],
    [`a hotfix`, {}, true],
    [`a hotfix of an engine page`, { files: () => [`libs/ui/limits-screen.tsx`] }, true],
    [
      `affected.ts changed since the deployed commit`,
      {
        git: (argv: string[]) => argv.includes(`--quiet`) && argv[1] === `diff` ? no(1) : undefined,
      },
      false,
    ],
    [
      `the tier list changed since the deployed commit`,
      {
        files: () => [`apps/spa/src/views/LimitsView.tsx`],
        git: (argv: string[]) =>
          argv.includes(`--quiet`) && argv.includes(`infra/scripts/e2e-local-plan.ts`)
            ? no(1)
            : undefined,
      },
      false,
    ],
    [`nothing deployed`, { deployed: null }, false],
    [
      `a git diff that fails`,
      { git: (argv: string[]) => argv[1] === `diff` ? no(128) : undefined },
      false,
    ],
    [
      `a failing list of changes`,
      { git: (argv: string[]) => argv.includes(`--name-only`) ? no(128) : undefined },
      false,
    ],
    [`an unknown path`, { files: () => [`new-folder/x.ts`] }, false],
    [`a changed workflow`, { files: () => [`.woodpecker/ci.yml`] }, false],
  ] as const
) {
  Deno.test(`#3349 ${name} starts the whole suite`, async () => {
    const { deps, bodies } = await scoped({ ...options, result: verified })
    await updatePass(deps, hotfix)
    expect(bodies).toEqual([FULL])
  })
}

Deno.test(`#3349 unproven images at the base put the four image steps in the scopes`, async () => {
  const { deps, bodies } = await scoped({ greenImages: null })
  await updatePass(deps)
  expect(scopesOf(bodies[0])).toEqual([
    `check`,
    `secrets`,
    `integration`,
    ...images.map(({ name }) => name),
  ])
})

Deno.test(`#3349 a moved main that needs nothing more keeps the sent scopes`, async () => {
  const { deps, bodies, cancels, gate } = await scoped({ launched: NEWER })
  await updatePass(deps)
  expect(bodies).toHaveLength(1)
  expect(cancels).toEqual([])
  expect((await gate()).green).toBe(NEWER)
})

const replaced = async (options: ScopedRun) => {
  const fake = await scoped({ files: WIDE, launched: NEWER, ...options })
  await updatePass(fake.deps)
  expect(fake.cancels).toEqual([`/api/repos/15/pipelines/71/cancel`])
  expect(fake.issues).toEqual([])
  expect(await fake.gate()).toMatchObject({ green: NEWER, pending: null })
  return fake
}

Deno.test(`#3349 a moved main that needs more is cancelled for one whole run`, async () => {
  const { bodies } = await replaced({})
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(FULL)
})

const savedPending = {
  number: 71,
  event: `manual`,
  ref: `refs/heads/main`,
  commit: NEWER,
  base: MID,
  scopes: SMALL_SCOPES.split(`,`),
}

/** A pass that resumes limited pipeline 70 of `commit` must replace it by one whole run. */
async function resumed(commit: string, files: ScopedRun[`files`], hotfix: boolean) {
  // The replacement is this pass's first start, so the fake numbers it 71.
  const { deps, bodies, cancels, issues, gate } = await scoped({
    files,
    launched: commit,
    result: verified,
    pending: { ...savedPending, number: 70, commit },
    // The saved run was started in this hour, so the pass starts nothing after its replacement.
    hour: Math.floor(Date.UTC(2026, 11, 28, 5) / 3_600_000),
  })
  const fetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    if (String(url).endsWith(`/pipelines/70/cancel`)) {
      cancels.push(`70`)
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return fetch(url, init)
  }
  await updatePass(deps, hotfix)
  expect(bodies).toEqual([FULL])
  expect(cancels).toEqual([`70`])
  expect(issues).toEqual([])
  expect(await gate()).toMatchObject({ green: commit, pending: null })
}

Deno.test(`#3349 a resumed run that needs more than its scopes is replaced by one whole run`, () =>
  resumed(NEWER, WIDE, false))

Deno.test(`#3349 a hotfix replaces the timer's limited run of its commit by one whole run`, () =>
  resumed(NEW, undefined, true))

for (
  const [name, cancel] of [
    [`is refused`, () => Promise.resolve(new Response(null, { status: 500 }))],
    [`does not answer`, () => Promise.reject(new DOMException(`timeout`, `TimeoutError`))],
  ] as const
) {
  Deno.test(`#3349 the whole run goes on when the cancel request ${name}`, async () => {
    const { bodies } = await replaced({ cancel })
    expect(bodies).toHaveLength(2)
  })
}

const LIMITS_FILES = [`apps/spa/src/views/LimitsView.tsx`, `libs/ui/limits-screen.tsx`]
const tiersOf = (body: unknown) =>
  (body as { variables?: { AFFECTED_TIERS?: string } }).variables?.AFFECTED_TIERS

Deno.test(`#3409 an engine page change leaves out the hidden specs and keeps every step`, async () => {
  const workflows = [readied, built, shard, secondShard] as typeof passed.workflows
  const { deps, bodies, gate } = await scoped({
    files: () => LIMITS_FILES,
    result: { ...passed, workflows },
  })
  await updatePass(deps)
  expect(bodies).toHaveLength(1)
  expect(tiersOf(bodies[0])).toBe(`issuemill,core`)
  expect(scopesOf(bodies[0])).toContain(`e2e-full`)
  expect(await gate()).toMatchObject({ green: NEW, greenImages: NEW })
})

Deno.test(`#3409 the tiers of a started run are saved with it`, async () => {
  const { deps, gate } = await scoped({ files: () => LIMITS_FILES, deployed: OLD })
  await updatePass(deps)
  expect(await gate()).toMatchObject({ pending: { tiers: [`issuemill`, `core`] } })
})

Deno.test(`#3409 a change that may reach a hidden page names no tiers`, async () => {
  const { deps, bodies } = await scoped({ files: appSpa })
  await updatePass(deps)
  expect(scopesOf(bodies[0])).toContain(`e2e-full`)
  expect(tiersOf(bodies[0])).toBeUndefined()
})

Deno.test(`#3409 a moved main that needs more tiers is cancelled for one whole run`, async () => {
  const { bodies } = await replaced({
    // The same steps for both commits: only the tiers differ.
    files: (head) => head === NEWER ? [...LIMITS_FILES, `libs/ui/x.tsx`] : LIMITS_FILES,
  })
  expect(tiersOf(bodies[0])).toBe(`issuemill,core`)
  expect(bodies.slice(1)).toEqual([FULL])
})

const appSpa = () => [`apps/spa/x.ts`]
const readied = { ...workflow, children: [{ name: `ready`, state: `success` }, ...steps] }
const browserSkipped = {
  ...workflow,
  children: [readied.children[0], { ...steps[0], state: `skipped` }, steps[1]],
}
for (
  const [name, workflows] of [
    [`skipped`, [browserSkipped, built, shard, secondShard]],
    [`missing`, [
      { ...workflow, children: [readied.children[0], steps[1]] },
      built,
      shard,
      secondShard,
    ]],
    [`\`ready\` missing`, [workflow, built, shard, secondShard]],
    [`missing with its whole workflow`, [built, shard, secondShard]],
    [
      `an image missing from its workflow`,
      [
        readied,
        { ...built, children: built.children.filter((step) => step.name !== `image-spa-prod`) },
        shard,
        secondShard,
      ],
    ],
  ] as const
) {
  Deno.test(`#3349 a needed step ${name} leaves a scoped run red`, async () => {
    const { deps, gate, issues } = await scoped({
      files: appSpa,
      result: { ...passed, workflows: [...workflows] as typeof passed.workflows },
    })
    await updatePass(deps)
    expect(await gate()).toMatchObject({ green: MID, waiting: null })
    expect(issues).toEqual([`Repair Issuemill's hourly main suite`])
  })
}

Deno.test(`#3349 a scoped run whose needed steps all passed turns the gate green`, async () => {
  const workflows = [readied, built, shard, secondShard] as typeof passed.workflows
  const { deps, gate } = await scoped({ files: appSpa, result: { ...passed, workflows } })
  await updatePass(deps)
  expect(await gate()).toMatchObject({ green: NEW, greenImages: NEW })
})

Deno.test(`#3349 a scoped run without its unneeded images survives a cancelled push`, async () => {
  const { deps, commits, ran, gate } = await scoped()
  commits[0] = main([NEW, `PENDING`])[0]
  await updatePass(deps)
  commits[0] = main([NEW, `ERROR`])[0]
  const object = {
    oid: NEW,
    statusCheckRollup: { contexts: { totalCount: 1, nodes: [cancelled] } },
  }
  const original = deps.run
  deps.run = (argv, ms, cwd) =>
    argv[2] === `graphql`
      ? Promise.resolve(ok(JSON.stringify({ data: { repository: { object } } })))
      : original(argv, ms, cwd)
  await updatePass(deps)
  expect(await gate()).toMatchObject({ green: NEW, waiting: null })
  expect(ran.slice(-3)).toEqual([
    `git merge --ff-only --quiet ${NEW}`,
    `deno task env:decrypt`,
    `${DEPLOY_FULL} --since ${MID}`,
  ])
})

Deno.test(`#3349 a pending run saved without scopes needs every step`, async () => {
  const { base: _base, scopes: _scopes, ...old } = { ...savedPending, commit: NEW }
  const { deps, gate, issues } = await scoped({ pending: old })
  await updatePass(deps)
  expect(await gate()).toMatchObject({ green: MID, pending: null })
  expect(issues).toEqual([`Repair Issuemill's hourly main suite`])
})

Deno.test(`#3493 deploys undeployed green while the next hourly suite runs`, async () => {
  const { deps, bodies, polls, gate, ran } = await scoped({ deployed: OLD, green: MID })
  await updatePass(deps)
  expect(bodies).toEqual([
    { branch: `main`, variables: { AFFECTED_BASE: MID, AFFECTED_SCOPES: SMALL_SCOPES } },
  ])
  expect(polls).toEqual([])
  expect(await gate()).toMatchObject({ green: MID, pending: { number: 71, commit: NEW } })
  expect(ran.slice(-3)).toEqual([
    `git merge --ff-only --quiet ${MID}`,
    `deno task env:decrypt`,
    `${DEPLOY_FULL} --since ${OLD}`,
  ])
  expect((await deps.readState()).deployed).toBe(MID)
})

Deno.test(`#3493 finishes a passed pending run, starts the next suite and deploys at once`, async () => {
  const { deps, bodies, polls, gate } = await scoped({
    deployed: OLD,
    green: null,
    pending: { number: 70, event: `manual`, ref: `refs/heads/main`, commit: MID },
  })
  const origFetch = deps.ci.fetch
  deps.ci.fetch = (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === `/api/repos/15/pipelines/70`) {
      polls.push(path)
      return Promise.resolve(Response.json({ ...verified, number: 70, commit: MID }))
    }
    if (/\/logs\/70\/(20|21|22)$/.test(path)) {
      return Promise.resolve(Response.json([{ data: btoa(`  5 passed (3.2s)`) }]))
    }
    return origFetch(url, init)
  }
  await updatePass(deps)
  expect(bodies).toHaveLength(1)
  expect(polls).toEqual([`/api/repos/15/pipelines/70`])
  expect(await gate()).toMatchObject({ green: MID, pending: { number: 71, commit: NEW } })
  expect((await deps.readState()).deployed).toBe(MID)
})

Deno.test(`#3493 next pass picks up the pending suite without starting it twice`, async () => {
  const { deps, bodies, polls, gate } = await scoped({
    deployed: MID,
    green: MID,
    pending: { ...savedPending, number: 71, commit: NEW },
    hour: Math.floor(Date.UTC(2026, 11, 28, 5) / 3_600_000),
  })
  await updatePass(deps)
  expect(bodies).toEqual([])
  expect(polls).toEqual([`/api/repos/15/pipelines/71`])
  expect(await gate()).toMatchObject({ green: NEW, pending: null })
  expect((await deps.readState()).deployed).toBe(NEW)
})

Deno.test(`#3493 waits for the next suite when the green commit failed to deploy twice`, async () => {
  const { deps, polls, gate } = await scoped({
    deployed: OLD,
    green: MID,
    tried: MID,
    failures: 2,
  })
  await updatePass(deps)
  expect(polls).toEqual([`/api/repos/15/pipelines/71`])
  expect(await gate()).toMatchObject({ green: NEW, pending: null })
  expect((await deps.readState()).deployed).toBe(NEW)
})

Deno.test(`#3493 deploys green without waiting after only one failed deploy`, async () => {
  const { deps, polls, gate } = await scoped({
    deployed: OLD,
    green: MID,
    tried: MID,
    failures: 1,
  })
  await updatePass(deps)
  expect(polls).toEqual([])
  expect(await gate()).toMatchObject({ green: MID, pending: { number: 71, commit: NEW } })
  expect((await deps.readState()).deployed).toBe(MID)
})

Deno.test(`#3493 hotfix waits for its suite instead of deploying an older undeployed green`, async () => {
  const { deps, bodies, polls, gate } = await scoped({
    deployed: OLD,
    green: MID,
    result: verified,
  })
  await updatePass(deps, true)
  expect(bodies).toEqual([FULL])
  expect(polls).toEqual([`/api/repos/15/pipelines/71`])
  expect(await gate()).toMatchObject({ green: NEW, pending: null })
  expect((await deps.readState()).deployed).toBe(NEW)
})

for (
  const [name, green, launched] of [
    [`matches commit`, NEW, NEW],
    [`matches pending commit`, NEWER, NEWER],
  ] as const
) {
  Deno.test(`#3493 waits when the green commit ${name}`, async () => {
    const { deps, polls, gate } = await scoped({
      deployed: OLD,
      green,
      launched,
      result: verified,
    })
    await updatePass(deps)
    expect(polls).toEqual([`/api/repos/15/pipelines/71`])
    expect(await gate()).toMatchObject({ green: launched, pending: null })
  })
}

Deno.test(`#3493 replaces an under-scoped launch with a whole suite before deploying green`, async () => {
  const { deps, bodies, cancels, polls, gate } = await scoped({
    deployed: OLD,
    green: MID,
    files: WIDE,
    launched: NEWER,
  })
  await updatePass(deps)
  expect(cancels).toEqual([`/api/repos/15/pipelines/71/cancel`])
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toEqual(FULL)
  expect(polls).toEqual([])
  expect(await gate()).toMatchObject({ green: MID, pending: { number: 72, commit: NEWER } })
  expect((await deps.readState()).deployed).toBe(MID)
})

Deno.test(`Stage 2: engine-update targets ENGINE_ISSUEMILL_REPO for lookup and repair issues`, async () => {
  const { setInstall } = await import(`../../libs/server/engine-settings/install.ts`)
  const { TEST_INSTALL } = await import(`../../libs/server/engine-settings/testing.ts`)
  setInstall({ ...TEST_INSTALL, issuemillRepo: `neatsoft-dev/issuemill` })
  try {
    const created: string[] = []
    const lookedUp: string[] = []
    const { deps, commits } = await scoped({
      files: appSpa,
      result: {
        ...passed,
        workflows: [browserSkipped, built, shard, secondShard] as typeof passed.workflows,
      },
    })
    const mainRepos: string[] = []
    deps.github.mainCommits = (repo) => {
      mainRepos.push(repo)
      return Promise.resolve(commits)
    }
    deps.issues.openIssueByTitle = (repo) => {
      lookedUp.push(repo)
      return Promise.resolve(null)
    }
    deps.issues.createIssue = (repo) => {
      created.push(repo)
      return Promise.resolve(`${repo}#99`)
    }
    const origFetch = deps.ci.fetch
    const ciUrls: string[] = []
    deps.ci.fetch = (url, init) => {
      ciUrls.push(String(url))
      return origFetch(url, init)
    }
    await updatePass(deps)
    expect(mainRepos.every((repo) => repo === `neatsoft-dev/issuemill`)).toBe(true)
    expect(mainRepos.length).toBeGreaterThan(0)
    expect(ciUrls.some((url) => url.includes(`repos/lookup/neatsoft-dev/issuemill`))).toBe(true)
    expect(lookedUp).toEqual([`neatsoft-dev/issuemill`])
    expect(created).toEqual([`neatsoft-dev/issuemill`])
  } finally {
    setInstall(TEST_INSTALL)
  }
})

const ENV_REPO_URL = `git@github.com:owner/env-repo.git`
const ENV_FILE_IN_REPO = `envs/issuemill/.env.prod.age`
const ENV_REPO_DIR = `/h/.local/share/issuemill/env-repo`
const ENV_PROD = `${CLONE}/infra/envs/.env.prod`
const ENV_REPO: EnvRepoConfig = { url: ENV_REPO_URL, file: ENV_FILE_IN_REPO, dir: ENV_REPO_DIR }
const ENV_CLONE_CMD = `git clone --quiet -- ${ENV_REPO_URL} ${ENV_REPO_DIR}`
const ENV_ORIGIN_CMD = `git remote get-url origin`
const ENV_FETCH_CMD = `git fetch --quiet origin`
const ENV_MERGE_CMD = `git merge --ff-only --quiet @{u}`

async function makeAgeKeyPair(): Promise<{ keyFile: string; recipient: string }> {
  const dir = await Deno.makeTempDir({ dir: `tests`, prefix: `.scratch-engine-update-` })
  try {
    const generated = await generateAgeKey(dir)
    const keyFile = await Deno.readTextFile(generated.path)
    return { keyFile, recipient: generated.recipient }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

async function encryptedProdFixture(recipient: string): Promise<{
  encrypted: string
  expected: string
}> {
  const foo = await encryptValue(`plain-foo`, recipient)
  const bar = await encryptValue(`plain-bar`, recipient)
  return {
    encrypted: `# production config\n\nFOO=${foo}\nexport BAR=${bar}\nEMPTY=\n`,
    expected: `# production config\n\nFOO=plain-foo\nexport BAR=plain-bar\nEMPTY=\n`,
  }
}

function envHost(options: {
  fs: MemoryFileSystem
  envRepo?: EnvRepoConfig
  envRepoFiles?: Record<string, string>
  envAnswers?: Record<string, RunCommandResult>
}) {
  const fake = host({}, undefined, undefined, options.fs)
  const calls: { cmd: string; cwd?: string }[] = []
  fake.deps.envRepo = options.envRepo ?? ENV_REPO
  const baseRun = fake.deps.run
  fake.deps.run = async (argv, ms, cwd) => {
    const cmd = argv.join(` `)
    calls.push({ cmd, cwd })
    if (cmd === ENV_CLONE_CMD) {
      fake.ran.push(cmd)
      const override = options.envAnswers?.[cmd]
      if (override && !override.success) return override
      await options.fs.mkdirp(`${ENV_REPO_DIR}/.git`)
      await options.fs.writeText(`${ENV_REPO_DIR}/.git/HEAD`, `ref: refs/heads/main\n`)
      for (const [rel, content] of Object.entries(options.envRepoFiles ?? {})) {
        const full = `${ENV_REPO_DIR}/${rel}`
        await options.fs.mkdirp(dirname(full))
        await options.fs.writeText(full, content)
      }
      return override ?? ok()
    }
    if (cwd === ENV_REPO_DIR) {
      fake.ran.push(cmd)
      const override = options.envAnswers?.[cmd]
      if (override) return override
      if (cmd === ENV_ORIGIN_CMD) return ok(`${ENV_REPO_URL}\n`)
      return ok()
    }
    return await baseRun(argv, ms, cwd)
  }
  return { ...fake, calls }
}

function ageFilesIn(fs: MemoryFileSystem, root: string): string[] {
  return [...fs.files.keys()].filter((path) => path.startsWith(`${root}/`) && path.endsWith(`.age`))
}

Deno.test(`updatePaths sets envRepo when ENGINE_ENV_REPO and ENGINE_ENV_FILE_IN_REPO are set`, () => {
  const paths = updatePaths(env({
    HOME: `/h`,
    ENGINE_ENV_REPO: ` ${ENV_REPO_URL} `,
    ENGINE_ENV_FILE_IN_REPO: ` ${ENV_FILE_IN_REPO} `,
  }))
  expect(paths.envRepo).toEqual(ENV_REPO)
})

Deno.test(`updatePaths rejects invalid ENGINE_ENV_REPO and ENGINE_ENV_FILE_IN_REPO combinations`, () => {
  expect(() => updatePaths(env({ HOME: `/h`, ENGINE_ENV_REPO: ENV_REPO_URL }))).toThrow(
    `ENGINE_ENV_FILE_IN_REPO`,
  )
  expect(() =>
    updatePaths(env({ HOME: `/h`, ENGINE_ENV_REPO: ENV_REPO_URL, ENGINE_ENV_FILE_IN_REPO: `   ` }))
  ).toThrow(`ENGINE_ENV_FILE_IN_REPO`)
  expect(() => updatePaths(env({ HOME: `/h`, ENGINE_ENV_FILE_IN_REPO: ENV_FILE_IN_REPO }))).toThrow(
    `ENGINE_ENV_REPO`,
  )
  expect(() =>
    updatePaths(
      env({ HOME: `/h`, ENGINE_ENV_REPO: `   `, ENGINE_ENV_FILE_IN_REPO: ENV_FILE_IN_REPO }),
    )
  ).toThrow(`ENGINE_ENV_REPO`)
  expect(() =>
    updatePaths(env({
      HOME: `/h`,
      ENGINE_ENV_REPO: `--upload-pack=bad`,
      ENGINE_ENV_FILE_IN_REPO: ENV_FILE_IN_REPO,
    }))
  ).toThrow(`ENGINE_ENV_REPO`)
  for (
    const bad of [
      `/abs`,
      `../x`,
      `a/../b`,
      `./a`,
      `a\\b`,
      `dir/`,
      `a//b`,
      `\\abs`,
      `a\0b`,
      `.`,
      `..`,
    ]
  ) {
    expect(() =>
      updatePaths(env({ HOME: `/h`, ENGINE_ENV_REPO: ENV_REPO_URL, ENGINE_ENV_FILE_IN_REPO: bad }))
    ).toThrow(`ENGINE_ENV_FILE_IN_REPO`)
  }
})

Deno.test(`prepareCheckout with envRepo and new age key syncs and decrypts without copying .age files`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  const { encrypted, expected } = await encryptedProdFixture(recipient)
  const fs = cloned({ [MAIN_KEY]: keyFile })
  const { deps, ran, calls } = envHost({ fs, envRepoFiles: { [ENV_FILE_IN_REPO]: encrypted } })
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(fs.files.get(CLONE_KEY)).toBe(keyFile)
  expect(fs.modes.get(CLONE_KEY)).toBe(0o600)
  expect(fs.files.get(ENV_PROD)).toBe(expected)
  expect(fs.modes.get(ENV_PROD)).toBe(0o600)
  expect(ageFilesIn(fs, CLONE)).toEqual([])
  expect(ran).not.toContain(`deno task env:decrypt`)
  expect(calls[0]).toEqual({ cmd: ENV_CLONE_CMD, cwd: dirname(ENV_REPO_DIR) })
  expect(calls[1].cmd).toBe(`git fetch --quiet origin main`)
})

Deno.test(`prepareCheckout with envRepo and unchanged age key does not rewrite key or decrypt early`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  const { encrypted } = await encryptedProdFixture(recipient)
  const fs = cloned({ [MAIN_KEY]: keyFile, [CLONE_KEY]: keyFile })
  const { deps, calls, ran } = envHost({ fs, envRepoFiles: { [ENV_FILE_IN_REPO]: encrypted } })
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(calls[0].cmd).toBe(`git fetch --quiet origin main`)
  expect(ran).not.toContain(`deno task env:decrypt`)
  const keyWrites = fs.calls.filter(({ path, op }) =>
    path.startsWith(CLONE_KEY) && op !== `exists` && op !== `readText`
  )
  expect(keyWrites).toEqual([])
})

Deno.test(`deploy with fresh envRepo clones with --, decrypts age64 to mode 0600, and deploys`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  const { encrypted, expected } = await encryptedProdFixture(recipient)
  const fs = cloned({ [CLONE_KEY]: keyFile })
  const { deps, ran, calls } = envHost({ fs, envRepoFiles: { [ENV_FILE_IN_REPO]: encrypted } })
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(fs.files.get(ENV_PROD)).toBe(expected)
  expect(fs.modes.get(ENV_PROD)).toBe(0o600)
  expect(ageFilesIn(fs, CLONE)).toEqual([])
  expect(ran).not.toContain(`deno task env:decrypt`)
  const cloneCall = calls.find(({ cmd }) => cmd === ENV_CLONE_CMD)
  expect(cloneCall).toEqual({ cmd: ENV_CLONE_CMD, cwd: dirname(ENV_REPO_DIR) })
  expect(ran.indexOf(ENV_CLONE_CMD)).toBeGreaterThan(
    ran.indexOf(`git merge --ff-only --quiet ${NEW}`),
  )
  expect(ran.indexOf(ENV_CLONE_CMD)).toBeLessThan(ran.indexOf(DEPLOY))
})

Deno.test(`deploy with existing envRepo verifies origin, fetches, ff-only merges, decrypts, and deploys`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  const { encrypted, expected } = await encryptedProdFixture(recipient)
  const fs = cloned({
    [CLONE_KEY]: keyFile,
    [`${ENV_REPO_DIR}/.git/HEAD`]: `ref: refs/heads/main\n`,
    [`${ENV_REPO_DIR}/${ENV_FILE_IN_REPO}`]: encrypted,
  })
  const { deps, ran, calls } = envHost({ fs })
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed ${NEW.slice(0, 7)}` })
  expect(fs.files.get(ENV_PROD)).toBe(expected)
  expect(fs.modes.get(ENV_PROD)).toBe(0o600)
  expect(ageFilesIn(fs, CLONE)).toEqual([])
  expect(ran).not.toContain(`deno task env:decrypt`)
  expect(ran.some((cmd) => cmd.startsWith(`git clone`))).toBe(false)
  const syncCalls = calls.filter(({ cwd }) => cwd === ENV_REPO_DIR).map(({ cmd }) => cmd)
  expect(syncCalls).toEqual([ENV_ORIGIN_CMD, ENV_FETCH_CMD, ENV_MERGE_CMD])
  expect(calls.findIndex(({ cwd }) => cwd === ENV_REPO_DIR)).toBeGreaterThan(
    calls.findIndex(({ cmd }) => cmd === `git merge --ff-only --quiet ${NEW}`),
  )
  expect(calls.findIndex(({ cmd }) => cmd === ENV_MERGE_CMD)).toBeLessThan(
    calls.findIndex(({ cmd }) => cmd === DEPLOY),
  )
})

Deno.test(`deploy with envRepo fails closed when the external env file is missing`, async () => {
  const { keyFile } = await makeAgeKeyPair()
  const fs = cloned({ [CLONE_KEY]: keyFile })
  const { deps, ran } = envHost({ fs })
  const result = await updatePass(deps)
  expect(result.success).toBe(false)
  if (!result.success) expect(result.error).toContain(ENV_FILE_IN_REPO)
  expect(fs.files.get(ENV_PROD)).toBeUndefined()
  expect(ran).not.toContain(DEPLOY)
})

Deno.test(`deploy with envRepo fails closed on missing, invalid, or wrong age key without leaking key content`, async () => {
  const good = await makeAgeKeyPair()
  const wrong = await makeAgeKeyPair()
  const { encrypted } = await encryptedProdFixture(good.recipient)
  const badKey = `AGE-SECRET-KEY-1bad-lowercase-secret`
  const cases = [
    [`missing`, null, null],
    [
      `commented`,
      `# ${good.keyFile.trim().split(`\n`).at(-1)}\n`,
      good.keyFile.trim().split(`\n`).at(-1)!,
    ],
    [`invalid`, `${badKey}\n`, badKey],
    [`wrong`, wrong.keyFile, wrong.keyFile.trim().split(`\n`).at(-1)!],
  ] as const
  for (const [label, keyContent, secret] of cases) {
    const files: Record<string, string> = {
      [`${ENV_REPO_DIR}/.git/HEAD`]: `ref: refs/heads/main\n`,
      [`${ENV_REPO_DIR}/${ENV_FILE_IN_REPO}`]: encrypted,
    }
    if (keyContent !== null) files[CLONE_KEY] = keyContent
    const fs = cloned(files)
    const { deps, ran, lines } = envHost({ fs })
    const result = await updatePass(deps)
    expect({ label, success: result.success }).toEqual({ label, success: false })
    expect(fs.files.get(ENV_PROD)).toBeUndefined()
    expect(ran).not.toContain(DEPLOY)
    if (secret) {
      if (!result.success) expect(result.error).not.toContain(secret)
      expect(lines.join(`\n`)).not.toContain(secret)
    }
  }
})

Deno.test(`deploy with envRepo fails closed on unencrypted value without leaking the value`, async () => {
  const { keyFile } = await makeAgeKeyPair()
  const secret = `super-secret-value-123`
  const fs = cloned({
    [CLONE_KEY]: keyFile,
    [`${ENV_REPO_DIR}/.git/HEAD`]: `ref: refs/heads/main\n`,
    [`${ENV_REPO_DIR}/${ENV_FILE_IN_REPO}`]: `PLAIN_SECRET=${secret}\n`,
  })
  const { deps, ran, lines } = envHost({ fs })
  const result = await updatePass(deps)
  expect(result.success).toBe(false)
  if (!result.success) {
    expect(result.error).toContain(`PLAIN_SECRET`)
    expect(result.error).not.toContain(secret)
  }
  expect(lines.join(`\n`)).not.toContain(secret)
  expect(fs.files.get(ENV_PROD)).toBeUndefined()
  expect(ran).not.toContain(DEPLOY)
})

Deno.test(`deploy with envRepo fails closed on decrypted value containing a line break without leaking it`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  for (const [key, value] of [[`NL_KEY`, `line1\nINJECTED=1`], [`CR_KEY`, `line1\rINJECTED=1`]]) {
    const encrypted = `${key}=${await encryptValue(value, recipient)}\n`
    const fs = cloned({
      [CLONE_KEY]: keyFile,
      [`${ENV_REPO_DIR}/.git/HEAD`]: `ref: refs/heads/main\n`,
      [`${ENV_REPO_DIR}/${ENV_FILE_IN_REPO}`]: encrypted,
    })
    const { deps, ran, lines } = envHost({ fs })
    const result = await updatePass(deps)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error).toContain(key)
      expect(result.error).not.toContain(`line1`)
      expect(result.error).not.toContain(`INJECTED`)
    }
    expect(lines.join(`\n`)).not.toContain(`line1`)
    expect(lines.join(`\n`)).not.toContain(`INJECTED`)
    expect(fs.files.get(ENV_PROD)).toBeUndefined()
    expect(ran).not.toContain(DEPLOY)
  }
})

Deno.test(`deploy with envRepo fails closed when env-repo git sync fails`, async () => {
  const { keyFile, recipient } = await makeAgeKeyPair()
  const { encrypted } = await encryptedProdFixture(recipient)
  const badOrigin = `https://token@evil.example/repo.git`
  const cases: {
    label: string
    existing: boolean
    envAnswers: Record<string, RunCommandResult>
    contains: string
    excludes?: string
  }[] = [
    {
      label: `clone fails`,
      existing: false,
      envAnswers: { [ENV_CLONE_CMD]: no(128, `clone denied`) },
      contains: `git clone env-repo failed`,
    },
    {
      label: `origin mismatch`,
      existing: true,
      envAnswers: { [ENV_ORIGIN_CMD]: ok(`${badOrigin}\n`) },
      contains: `ENGINE_ENV_REPO`,
      excludes: badOrigin,
    },
    {
      label: `origin command fails`,
      existing: true,
      envAnswers: { [ENV_ORIGIN_CMD]: no(1, badOrigin) },
      contains: `ENGINE_ENV_REPO`,
      excludes: badOrigin,
    },
    {
      label: `fetch fails`,
      existing: true,
      envAnswers: { [ENV_FETCH_CMD]: no(128, `fetch denied`) },
      contains: `git fetch env-repo failed`,
    },
    {
      label: `merge fails`,
      existing: true,
      envAnswers: { [ENV_MERGE_CMD]: no(128, `not ff`) },
      contains: `git merge env-repo failed`,
    },
  ]
  for (const item of cases) {
    const files: Record<string, string> = { [CLONE_KEY]: keyFile }
    if (item.existing) {
      files[`${ENV_REPO_DIR}/.git/HEAD`] = `ref: refs/heads/main\n`
      files[`${ENV_REPO_DIR}/${ENV_FILE_IN_REPO}`] = encrypted
    }
    const fs = cloned(files)
    const { deps, ran, lines } = envHost({ fs, envAnswers: item.envAnswers })
    const result = await updatePass(deps)
    expect({ label: item.label, success: result.success }).toEqual({
      label: item.label,
      success: false,
    })
    if (!result.success) {
      expect(result.error).toContain(item.contains)
      if (item.excludes) expect(result.error).not.toContain(item.excludes)
    }
    if (item.excludes) expect(lines.join(`\n`)).not.toContain(item.excludes)
    expect(fs.files.get(ENV_PROD)).toBeUndefined()
    expect(ran).not.toContain(DEPLOY)
  }
})
