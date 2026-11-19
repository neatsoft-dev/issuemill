/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import type { MainCommit } from "../../libs/server/engine-queue/github.ts"
import {
  afterDeploy,
  decide,
  type Facts,
  MAX_FAILURES,
  NOTHING_DEPLOYED,
  PERMISSIONS,
  readUpdateState,
  REPO,
  UpdateAct,
  type UpdateDeps,
  updatePass,
  updatePaths,
  type UpdateState,
} from "./engine-update.ts"

const NEW = `a`.repeat(40)
const OLD = `b`.repeat(40)

const facts = (over: Partial<Facts> = {}): Facts => ({
  origin: NEW,
  originUrl: `git@github.com:spy4x/ringmaster-next.git`,
  branch: `main`,
  dirty: false,
  fastForward: true,
  checks: { state: `SUCCESS` },
  state: { deployed: OLD, tried: OLD, failures: 0 },
  ...over,
})

Deno.test(`decide deploys main only when it is ahead, green and the checkout is clean`, () => {
  const cases: [string, Partial<Facts>, string | null][] = [
    [`ahead and green`, {}, null],
    [`nothing deployed yet`, { state: NOTHING_DEPLOYED }, null],
    [`one earlier failure`, { state: { deployed: OLD, tried: NEW, failures: 1 } }, null],
    [`over HTTPS`, { originUrl: `https://github.com/spy4x/ringmaster-next` }, null],
    [
      `nothing new`,
      { state: { deployed: NEW, tried: NEW, failures: 0 } },
      `aaaaaaa is deployed already`,
    ],
    [
      `two failures`,
      { state: { deployed: OLD, tried: NEW, failures: MAX_FAILURES } },
      `aaaaaaa failed to deploy 2 times; waiting for a newer commit`,
    ],
    [
      `another repository`,
      { originUrl: `git@github.com:someone/ringmaster-next.git` },
      `the checkout's origin is not spy4x/ringmaster-next`,
    ],
    [`another branch`, { branch: `feat/x` }, `the checkout is on feat/x, not main`],
    [`a detached head`, { branch: null }, `the checkout is on a detached head, not main`],
    [`dirty`, { dirty: true }, `the checkout has uncommitted or untracked changes`],
    [`diverged`, { fastForward: false }, `the checkout cannot fast-forward to aaaaaaa`],
    [`running`, { checks: { state: `PENDING` } }, `the checks of aaaaaaa still run`],
    [`expected`, { checks: { state: `EXPECTED` } }, `the checks of aaaaaaa still run`],
    [`red`, { checks: { state: `FAILURE` } }, `the checks of aaaaaaa are red`],
    [`errored`, { checks: { state: `ERROR` } }, `the checks of aaaaaaa are red`],
    [`no checks`, { checks: { state: null } }, `aaaaaaa has no checks`],
    [
      `not on GitHub`,
      { checks: { missing: true } },
      `aaaaaaa is not among the newest commits of spy4x/ringmaster-next on GitHub`,
    ],
    [
      `unreadable checks`,
      { checks: { error: `gh: timeout` } },
      `the checks of aaaaaaa could not be read: gh: timeout`,
    ],
  ]
  for (const [name, over, why] of cases) {
    const expected = why === null
      ? { act: UpdateAct.Deploy, commit: NEW }
      : { act: UpdateAct.Skip, why }
    expect({ name, action: decide(facts(over)) }).toEqual({ name, action: expected })
  }
})

Deno.test(`afterDeploy pushes once, on the second failure of one commit`, () => {
  const fresh: UpdateState = { deployed: OLD, tried: OLD, failures: 0 }
  const first = afterDeploy(fresh, NEW, false)
  expect(first).toEqual({ state: { deployed: OLD, tried: NEW, failures: 1 }, push: false })
  const second = afterDeploy(first.state, NEW, false)
  expect(second).toEqual({ state: { deployed: OLD, tried: NEW, failures: 2 }, push: true })
  expect(afterDeploy(second.state, NEW, false).push).toBe(false)
  expect(afterDeploy(second.state, OLD, false).state.failures).toBe(1)
  expect(afterDeploy(first.state, NEW, true)).toEqual({
    state: { deployed: NEW, tried: NEW, failures: 0 },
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

/** A host whose git, gh, deploy and push are fakes; `answers` overrides a command by its argv. */
function host(
  answers: Record<string, RunCommandResult> = {},
  commits: MainCommit[] = [{ oid: NEW, state: `SUCCESS`, contexts: [] }],
  state: UpdateState = { deployed: OLD, tried: OLD, failures: 0 },
) {
  const ran: string[] = []
  const written: UpdateState[] = []
  const defaults: Record<string, RunCommandResult> = {
    "git rev-parse --verify --quiet origin/main^{commit}": ok(`${NEW}\n`),
    "git remote get-url origin": ok(`git@github.com:spy4x/ringmaster-next.git\n`),
    "git symbolic-ref --quiet --short HEAD": ok(`main\n`),
  }
  let current = state
  const deps: UpdateDeps = {
    run(argv) {
      const key = argv.join(` `)
      ran.push(key)
      return Promise.resolve(answers[key] ?? defaults[key] ?? ok())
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
    log() {},
  }
  return { deps, ran, written }
}

const DEPLOY_STEPS = [
  `git merge --ff-only --quiet ${NEW}`,
  `deno task env:decrypt`,
  `deno task deploy`,
]

Deno.test(`a pass with main ahead and green deploys it and records the commit`, async () => {
  const { deps, ran, written } = host()
  expect(await updatePass(deps)).toEqual({ success: true, output: `deployed aaaaaaa` })
  expect(ran.slice(-3)).toEqual(DEPLOY_STEPS)
  expect(written).toEqual([{ deployed: NEW, tried: NEW, failures: 0 }])
})

Deno.test(`a pass with red checks or a dirty checkout deploys nothing and says why`, async () => {
  const red = host({}, [{ oid: NEW, state: `FAILURE`, contexts: [] }])
  expect(await updatePass(red.deps)).toEqual({
    success: true,
    output: `deployed nothing: the checks of aaaaaaa are red`,
  })
  const dirty = host({ "git status --porcelain": ok(`?? stray.txt\n`) })
  expect(await updatePass(dirty.deps)).toEqual({
    success: true,
    output: `deployed nothing: the checkout has uncommitted or untracked changes`,
  })
  const diverged = host({ [`git merge-base --is-ancestor HEAD ${NEW}`]: no(1) })
  expect((await updatePass(diverged.deps)).success).toBe(true)
  for (const { ran, written } of [red, dirty, diverged]) {
    expect(ran.filter((key) => DEPLOY_STEPS.includes(key))).toEqual([])
    expect(written).toEqual([])
  }
})

Deno.test(`a deploy that fails twice for one commit pushes once and is not tried again`, async () => {
  const { deps, ran, written } = host({ "deno task deploy": no(1, `ssh: refused`) })
  const first = await updatePass(deps)
  expect(first).toEqual({
    success: false,
    error: `deploy of aaaaaaa failed (1 of 2): deno task deploy: ssh: refused`,
  })
  await updatePass(deps)
  const third = await updatePass(deps)
  expect(third).toEqual({
    success: true,
    output: `deployed nothing: aaaaaaa failed to deploy 2 times; waiting for a newer commit`,
  })
  const pushes = ran.filter((key) => key.startsWith(`deno task engine:push --urgent`))
  expect(pushes).toHaveLength(1)
  expect(pushes[0]).toContain(`aaaaaaa`)
  expect(ran.filter((key) => key === `deno task deploy`)).toHaveLength(2)
  expect(written.map(({ failures }) => failures)).toEqual([1, 2])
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

Deno.test(`the checkout and state file default under HOME unless named`, () => {
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })
  expect(updatePaths(env({ HOME: `/h` }))).toEqual({
    checkout: `/h/sync/code/ringmaster-next`,
    state: `/h/.local/state/ringmaster-next/engine-update.json`,
  })
  expect(
    updatePaths(env({ HOME: `/h`, ENGINE_UPDATE_CHECKOUT: `/c`, ENGINE_UPDATE_STATE: `/s.json` })),
  ).toEqual({ checkout: `/c`, state: `/s.json` })
  expect(() => updatePaths(env({}))).toThrow(`HOME`)
})

Deno.test(`the engine:update task may run git, gh and deno and no other program`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = config.tasks[`engine:update`].command.split(` `).filter((word) =>
    word.startsWith(`-`)
  )
  expect(flags).toEqual([...PERMISSIONS])
})
