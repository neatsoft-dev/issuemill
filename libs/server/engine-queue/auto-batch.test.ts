import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { RunStatus } from "@server/engine-runs/run.ts"
import type { StartInput } from "@server/engine-runs/lifecycle.ts"
import { ANSWER } from "@server/engine-runs/testing/sample.ts"
import type { BatchPorts, BatchState } from "./auto-batch.ts"
import { MergeUnconfirmed } from "./batch-git.ts"
import { batchReview } from "./batch-review.ts"
import type { StarterDeps } from "./starter.ts"
import { ghCli } from "./github.ts"
import { MainMerged } from "./merge-main.ts"
import {
  MERGE_LANES,
  type MergeCandidate,
  type MergeDeps,
  mergeGreen,
  RedAct,
} from "./merge-green.ts"
import { fakeCi, fakeLeads, fakeRedHeads, ROOM_NOW, roomOf } from "./testing/fake-ci.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const repo = `acme/rostok`
const base = `c`.repeat(40)
const head = `d`.repeat(40)
const required = [`ci`]

/** Each pass recreates the sweep. Only the stored state and the simulated upstream survive. */
function fixture() {
  const gh = fakeGh()
  const log: string[] = []
  const events: string[] = []
  let stored: BatchState | null = null
  let now = ROOM_NOW
  const candidates: MergeCandidate[] = [1, 2].map((n) => ({
    pr: `${repo}#${n}`,
    head: String(n).repeat(40),
    item: `${repo}#${n}`,
    title: `feature`,
    passedAt: `2026-12-01T00:00:00Z`,
    checks: { required, merging: true, withoutCi: false },
    stopped: null,
    fixesRedMain: false,
    redFix: null,
    builtFor: null,
  }))
  gh.mainCommits.set(repo, [{ oid: base, state: `SUCCESS`, contexts: [] }])
  gh.closingPulls.set(repo, [])
  for (const pr of candidates) {
    gh.mergeViews.set(pr.pr, {
      title: pr.title,
      author: { login: `acme` },
      state: `OPEN`,
      headRefOid: pr.head,
      isDraft: false,
      mergeable: `MERGEABLE`,
      mergeStateStatus: `CLEAN`,
      baseRefName: `main`,
      headRefName: `feat/${pr.head}`,
      isCrossRepository: false,
      labels: [],
      baseRefOid: base,
      closingIssuesReferences: [],
      comments: [{
        author: { login: `acme` },
        body: `<!-- agent -->\n<!-- gate-passed ${pr.head} -->`,
      }],
      statusCheckRollup: [{ context: `ci`, state: `SUCCESS` }],
    })
  }
  const plan = {
    repo,
    base,
    head,
    branch: `batch/${head}`,
    included: candidates.map(({ head }, i) => ({ pr: i + 1, head })),
  }
  const plans: number[][] = []
  const batches: BatchPorts = {
    pending: async () => stored ? [repo] : [],
    locked: async (_, run) =>
      await run(structuredClone(stored), async (state) => {
        stored = structuredClone(state)
      }),
    enabled: async () => true,
    review: async (_, __, previous) => {
      events.push(`review:${previous}`)
      return previous ? `passed` : `run`
    },
    git: {
      plan: async (_, __, numbers) => {
        plans.push(numbers)
        events.push(`plan`)
        return plan
      },
      valid: async () => {
        events.push(`valid`)
        return true
      },
      publish: async () => {
        events.push(`publish`)
        return 3
      },
      status: async (_, pr) => {
        events.push(`status:${pr}`)
        return `pending`
      },
      merge: async () => {
        events.push(`merge`)
      },
      cleanup: async () => {
        events.push(`cleanup`)
      },
    },
  }
  const ports: MergeDeps = {
    github: ghCli(gh.exec),
    oldEngineState: async () => `inactive`,
    deployRefusal: async () => null,
    ci: fakeCi(),
    redHeads: fakeRedHeads(),
    room: roomOf(),
    startLead: fakeLeads().startLead,
    mergeMain: async () => {
      throw Error(`unexpected update`)
    },
    checkouts: null,
    now: () => now,
    wait: async () => {},
    log: (line) => log.push(line),
    batches,
  }
  const pass = () => mergeGreen(candidates, ports)
  const singles = () => gh.calls.filter((argv) => argv[1] === `pr` && argv[2] === `merge`)
  return {
    gh,
    log,
    events,
    candidates,
    plans,
    plan,
    batches,
    ports,
    pass,
    singles,
    stored: () => stored,
    at(minutes: number) {
      now = new Date(ROOM_NOW.getTime() + minutes * 60_000)
    },
    expire() {
      now = new Date(ROOM_NOW.getTime() + 24 * 3600_000)
    },
  }
}

/** A third green PR, last in the candidates, that the plan leaves out. */
function leftOut(f: ReturnType<typeof fixture>) {
  const oid = `4`.repeat(40)
  const pr = { ...f.candidates[0], pr: `${repo}#4`, head: oid, item: `${repo}#4` }
  f.candidates.push(pr)
  moveHead(f, pr, oid)
  return pr
}

/** A reviewed, green view of `pr` at `oid`. */
function moveHead(f: ReturnType<typeof fixture>, pr: MergeCandidate, oid: string) {
  pr.head = oid
  f.gh.mergeViews.set(pr.pr, {
    ...f.gh.mergeViews.get(`${repo}#1`) as object,
    headRefOid: oid,
    headRefName: `feat/${oid}`,
    comments: [{ author: { login: `acme` }, body: `<!-- agent -->\n<!-- gate-passed ${oid} -->` }],
  })
}

/** Plan, review, publish and merge the batch, then forget the calls so far. */
async function land(f: ReturnType<typeof fixture>) {
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
  expect(f.singles()).toEqual([])
  f.events.length = 0
}

const merged = (f: ReturnType<typeof fixture>) => f.singles().map((argv) => Number(argv[3]))

/** Add reviewed changes after the two ordinary sources, leaving #3 for the combined PR. */
function append(f: ReturnType<typeof fixture>, ...titles: string[]) {
  for (const title of titles) {
    // Above every number still listed, so a PR added after one landed reuses none.
    const n = Math.max(3, ...f.candidates.map((c) => Number(c.pr.split(`#`)[1]))) + 1
    const pr = `${repo}#${n}`
    const source = { ...f.candidates[0], pr, item: pr, title }
    f.candidates.push(source)
    moveHead(f, source, n.toString(16).padStart(40, `0`))
  }
}

/** The real batch review over in-memory runs: `answer` finishes the run started `index`th. */
function realReview(f: ReturnType<typeof fixture>) {
  const starts: StartInput[] = []
  const rows = new Map<string, postgres.Row>()
  const sql = Object.assign(
    (query: TemplateStringsArray, id: string) =>
      Promise.resolve(query.join(``).includes(`SELECT * FROM runs WHERE id`) ? [rows.get(id)] : []),
    { begin: () => Promise.resolve(true) },
  ) as unknown as postgres.Sql
  const starter = {
    log: (line: string) => void f.log.push(line),
    oldEngineState: () => Promise.resolve(`inactive`),
    deployRefusal: () => Promise.resolve(null),
    now: () => ROOM_NOW,
    start(input: StartInput) {
      starts.push(input)
      rows.set(input.id!, {
        ...input,
        status: RunStatus.Running,
        started_at: ROOM_NOW,
        deadline_sec: input.deadlineSec,
      })
      return Promise.resolve({ code: 0, body: { success: true, output: { id: input.id } } })
    },
  } as StarterDeps
  f.batches.review = (project, plan, previous, poll) =>
    batchReview(
      sql,
      starter,
      project,
      plan.base,
      plan.head,
      previous,
      (argv) => {
        const stdout = argv.includes(`cat-file`)
          ? argv.includes(`-s`) ? `5\n` : `text\n`
          : argv.includes(`--name-only`)
          ? `file.ts\0`
          : `diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n`
        return Promise.resolve({ success: true, code: 0, stdout, stderr: `` })
      },
      () => Promise.resolve(true),
      plan.included,
      poll,
    )
  const answer = (index: number, summary: string, status: `done` | `failed` = `done`) =>
    Object.assign(rows.get(starts[index].id!)!, {
      status: status === `done` ? RunStatus.Done : RunStatus.Failed,
      ended_at: ROOM_NOW,
      result: { ...ANSWER, subtype: `success`, status, summary },
    })
  return { starts, answer }
}

Deno.test(`#2201 a pull request lands in its batch after one request for a file`, async () => {
  const f = fixture()
  const { starts, answer } = realReview(f)
  await f.pass()
  const request = JSON.stringify([{ pr: 1, path: `libs/a.ts`, finding: `its caller` }])
  answer(0, `NO VISIBLE CHANGE ${base} ${head}`)
  await f.pass()
  answer(1, `NEED FILES ${base} ${head}\n${request}`, `failed`)
  await f.pass()
  expect(starts.length).toBe(3)
  expect(f.events).not.toContain(`publish`)
  answer(2, `SECURITY AND CODE PASS ${base} ${head}`)
  await f.pass()
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-3)).toEqual([`valid`, `merge`, `cleanup`])
  expect(f.singles()).toEqual([])
})

const roles = (starts: StartInput[]) => starts.map(({ name }) => name.split(` `)[1])

Deno.test(`#2339 a design name leaves its PR out before any code reader, which reads the rest`, async () => {
  const f = cannotJudge(2)
  const { starts, answer } = realReview(f)
  await f.pass()
  expect(roles(starts)).toEqual([`design`])
  const named = JSON.stringify([{ pr: 2, path: `file.ts`, finding: `visible` }])
  answer(0, `NO VERDICT ${base} ${head}\n${named}`, `failed`)
  await f.pass()
  // #2 takes its turn to merge on its own, then the rest is planned again.
  f.candidates.splice(1, 1)
  await f.pass()
  expect(f.plans).toEqual([[1, 2, 4], [1, 4]])
  expect(roles(starts)).toEqual([`design`, `design`])
  answer(1, `NO VISIBLE CHANGE ${base} ${head}`)
  await f.pass()
  expect(roles(starts)).toEqual([`design`, `design`, `code`])
  expect(starts[2].brief).not.toContain(`{"pr":2,`)
})

Deno.test(`#2339 a code rejection hands the repair lead the code reader's run`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  const { starts, answer } = realReview(f)
  await f.pass()
  expect(roles(starts)).toEqual([`design`])
  answer(0, `NO VISIBLE CHANGE ${base} ${head}`)
  await f.pass()
  const finding = JSON.stringify([{ pr: 1, path: `file.ts`, finding: `bug` }])
  answer(1, `CODE REJECT ${base} ${head}\n${finding}`)
  await f.pass()
  await f.pass()
  expect(leads.started[0].handoff).toContain(starts[1].id)
  expect(leads.started[0].handoff).not.toContain(starts[0].id)
})

const codeRun = `01990000-0000-7000-8000-000000000001`

Deno.test(`#1891 a code rejection holds the source through restarts, then retries a newly gated head`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  const review = f.batches.review
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  await f.pass()
  expect(leads.started.map((item) => item.issue)).toEqual([`${repo}#1`])
  expect(leads.started[0].handoff).toContain(codeRun)
  expect(merged(f)).not.toContain(1)
  f.expire()
  await f.pass()
  expect(leads.started).toHaveLength(1)
  expect(f.plans).toHaveLength(1)
  expect(merged(f)).not.toContain(1)
  f.batches.review = review
  const oid = `e`.repeat(40)
  moveHead(f, f.candidates[0], oid)
  f.plan.included[0].head = oid
  f.plan.head = `f`.repeat(40)
  f.plan.branch = `batch/${f.plan.head}`
  f.events.length = 0
  await f.pass()
  await f.pass()
  await f.pass()
  expect(f.events).toEqual([`plan`, `review:null`, `review:run`, `valid`, `publish`, `status:3`])
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
  // The independent hold must still work when no lead claim masks it.
  f.ports.redHeads = fakeRedHeads()
  f.candidates.pop()
  moveHead(f, f.candidates[0], `1`.repeat(40))
  await f.pass()
  expect(merged(f)).not.toContain(1)
})

Deno.test(`#1891 no room or owner hold defers repair, a refused start gives the claim back`, async () => {
  const f = fixture()
  const leads = fakeLeads({ line: `private error`, notStarted: true })
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  const pr = f.candidates[0]
  const view = f.gh.mergeViews.get(pr.pr) as object
  f.ports.room = roomOf(0)
  await f.pass()
  f.ports.room = roomOf()
  for (
    const changes of [
      { labels: [{ name: `manual` }] },
      { author: { login: `other` } },
      { isCrossRepository: true },
      {
        headRefOid: head,
        comments: [{
          author: { login: `acme` },
          body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
        }],
      },
      { baseRefName: `release` },
      { comments: [] },
      { statusCheckRollup: [] },
    ]
  ) {
    f.gh.mergeViews.set(pr.pr, { ...view, ...changes })
    await f.pass()
  }
  f.gh.mergeViews.set(pr.pr, view)
  f.gh.defaultBranches.set(repo, `trunk`)
  await f.pass()
  f.gh.defaultBranches.set(repo, `main`)
  f.gh.branchHeads.set(repo, head)
  await f.pass()
  f.gh.branchHeads.delete(repo)
  f.gh.failing.add(`default-tip ${repo}`)
  await f.pass()
  f.gh.failing.delete(`default-tip ${repo}`)
  f.batches.enabled = async () => false
  await f.pass()
  f.batches.enabled = async () => true
  expect(leads.started).toEqual([])
  await f.pass()
  await f.pass()
  expect(leads.started).toHaveLength(2)
  expect(f.log.join(` `)).not.toContain(`private error`)
  expect(merged(f)).not.toContain(1)
})

Deno.test(`#1891 a warned rejection holds only the affected head and authorizes no lead`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) =>
    previous ? { rejected: [1], holdOnly: true } : codeRun
  await f.pass()
  await f.pass()
  expect(merged(f)).toEqual([2])
  f.candidates.pop()
  await f.pass()
  expect(merged(f)).toEqual([2])
  expect(leads.started).toEqual([])
})

Deno.test(`a rejected source's repair waits, unclaimed, while its item has an open blocker`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  const heads = fakeRedHeads()
  f.ports.startLead = leads.startLead
  f.ports.redHeads = heads
  f.gh.blockedBy.set(`${repo}#1`, [
    { number: 9, state: `open`, repository_url: `https://api.github.com/repos/${repo}` },
  ])
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  await f.pass()
  expect(leads.started).toEqual([])
  expect([...heads.rows.keys()]).toEqual([])
  expect(f.log).toContain(`merge-green: ${f.candidates[0].pr} held: ${repo}#1 waits on ${repo}#9`)
})

Deno.test(`a rejected source's repair logs its hold when its item's blockers cannot be read`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  const heads = fakeRedHeads()
  f.ports.startLead = leads.startLead
  f.ports.redHeads = heads
  f.gh.failing.add(`blocked_by ${repo}#1`)
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  await f.pass()
  expect(leads.started).toEqual([])
  expect([...heads.rows.keys()]).toEqual([])
  expect(f.log).toContain(
    `merge-green: ${f.candidates[0].pr} held: gh could not read what blocks ${repo}#1`,
  )
})

Deno.test(`#1891 a BEHIND repair follows green main despite a stale PR base`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  f.ports.room = roomOf(0)
  await f.pass()
  expect(merged(f)).toEqual([2])
  f.candidates.pop()
  f.ports.room = roomOf()
  const pr = f.candidates[0].pr
  const tip = `e`.repeat(40)
  f.gh.mergeViews.set(pr, { ...f.gh.mergeViews.get(pr) as object, mergeStateStatus: `BEHIND` })
  f.gh.mainCommits.set(repo, [])
  await f.pass()
  for (const state of [null, `PENDING`, `FAILURE`] as const) {
    f.gh.mainCommits.set(repo, [{ oid: tip, state, contexts: [] }])
    await f.pass()
  }
  expect(leads.started).toEqual([])
  f.gh.mainCommits.set(repo, [{ oid: tip, state: `SUCCESS`, contexts: [] }])
  await f.pass()
  expect(leads.started.map((item) => item.issue)).toEqual([pr])
  expect(leads.started[0].handoff).toContain(tip)
  expect(merged(f)).toEqual([2])
})

Deno.test(`#1891 a refused second repair leaves one real start after capacity returns`, async () => {
  const f = fixture()
  const heads = fakeRedHeads()
  f.ports.redHeads = heads
  let attempts = 0
  f.ports.startLead = async () => ({ line: `launch`, notStarted: ++attempts === 2 })
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  await f.pass()
  expect(attempts).toBe(1)
  heads.ended = true
  f.gh.mainCommits.set(repo, [{ oid: `e`.repeat(40), state: `SUCCESS`, contexts: [] }])
  await f.pass()
  expect(attempts).toBe(2)
  await f.pass()
  expect(attempts).toBe(3)
  heads.ended = true
  await f.pass()
  expect(attempts).toBe(3)
  expect(merged(f)).not.toContain(1)
})

Deno.test(`#1891 two rejected sources each get at most two lead runs, even after a restart`, async () => {
  const f = fixture()
  const heads = fakeRedHeads()
  f.ports.redHeads = heads
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1, 2] } : codeRun
  await f.pass()
  f.expire()
  await f.pass()
  expect(leads.started).toHaveLength(2)
  for (let i = 0; i < 3; i++) {
    heads.ended = true
    await f.pass()
  }
  expect(leads.started.map((item) => item.issue)).toEqual([1, 2, 1, 2].map((i) => `${repo}#${i}`))
  expect(merged(f)).toEqual([])
})

Deno.test(`#1891 an unattributed rejection holds the pinned heads without sending a lead`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) => previous ? { rejected: null } : codeRun
  await f.pass()
  await f.pass()
  f.expire()
  await f.pass()
  expect(f.plans).toHaveLength(1)
  expect(merged(f)).toEqual([])
  expect(leads.started).toEqual([])
})

Deno.test(`#1882 two likely tests beyond the read limit displace only the last two ordinary sources`, async () => {
  const f = fixture()
  append(f, ...Array(6).fill(`fix: update`), `test: one`, `test(api): two`)
  await f.pass()
  expect(f.plans).toEqual([[1, 2, 4, 5, 6, 7, 10, 11]])
  expect(f.events).toEqual([`plan`, `review:null`])
})

Deno.test(`#1882 one test hint leaves the original read window alone`, async () => {
  const f = fixture()
  append(f, ...Array(6).fill(`fix: test: update`), `test: one`)
  await f.pass()
  expect(f.plans).toEqual([[1, 2, 4, 5, 6, 7, 8, 9]])
})

Deno.test(`#1882 even a full page of test hints leaves the first ordinary source its turn`, async () => {
  const f = fixture()
  append(f, ...Array(9).fill(`test: more`))
  f.plan.included = [4, 5].map((pr) => ({ pr, head: f.candidates[pr - 2].head }))
  await land(f)
  expect(f.plans).toEqual([[1, 4, 5, 6, 7, 8, 9, 10]])
  await f.pass()
  expect(merged(f)[0]).toBe(1)
})

Deno.test(`#1882 new test hints cannot displace a saved plan's sources during review`, async () => {
  const f = fixture()
  await f.pass()
  append(f, ...Array(9).fill(`test: more`))
  await f.pass()
  expect(f.events).toEqual([`plan`, `review:null`, `review:run`, `valid`, `publish`])
})

Deno.test(`a change left out of a merged batch merges first and holds off the next plan`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  await land(f)
  await f.pass()
  expect(merged(f)[0]).toBe(4)
  expect(f.events).toEqual([])
  f.candidates.splice(f.candidates.indexOf(pr), 1)
  await f.pass()
  expect(f.events[0]).toBe(`plan`)
})

Deno.test(`#1901 a left-out change merges before a green change whose review passed earlier`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  pr.passedAt = `2026-12-03T00:00:00Z`
  await land(f)
  await f.pass()
  expect(merged(f)[0]).toBe(4)
})

Deno.test(`a left-out change GitHub calls UNKNOWN after the merge keeps its turn`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  await land(f)
  const view = f.gh.mergeViews.get(pr.pr) as object
  f.gh.mergeViews.set(pr.pr, { ...view, mergeable: `UNKNOWN`, mergeStateStatus: `UNKNOWN` })
  await f.pass()
  expect(f.events).toEqual([])
  f.gh.mergeViews.set(pr.pr, view)
  await f.pass()
  expect(merged(f)).toContain(4)
  expect(f.events).toEqual([])
})

Deno.test(`a left-out change that moved, or had its two hours, no longer holds off a plan`, async () => {
  for (const reason of [`new head`, `time`]) {
    const f = fixture()
    const pr = leftOut(f)
    await land(f)
    if (reason === `new head`) moveHead(f, pr, `5`.repeat(40))
    else {
      f.ports.now = () => new Date(ROOM_NOW.getTime() + 119 * 60_000)
      f.gh.mergeViews.set(pr.pr, {
        ...f.gh.mergeViews.get(pr.pr) as object,
        mergeable: `UNKNOWN`,
      })
      await f.pass()
      expect(f.events).toEqual([])
      f.ports.now = () => new Date(ROOM_NOW.getTime() + 120 * 60_000)
    }
    await f.pass()
    expect(f.events[0]).toBe(`plan`)
  }
})

/** Builds `pr` for issue #42, open with `labels`; returns a setter of its labels. */
function builtForLabelled(
  f: ReturnType<typeof fixture>,
  pr: MergeCandidate,
  labels: string[] = [],
) {
  const issue = `${repo}#42`
  pr.builtFor = issue
  const label = (names: string[]) =>
    void f.gh.restIssues.set(issue, {
      number: 42,
      state: `open`,
      repository_url: `https://api.github.com/repos/${repo}`,
      labels: names,
    })
  label(labels)
  return label
}

Deno.test(`a source whose issue is manual stays out of the batch and is not merged alone`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  builtForLabelled(f, pr, [`manual`])
  await land(f)
  expect(f.plans[0]).toEqual([1, 2])
  await f.pass()
  expect(merged(f)).toEqual([])
})

Deno.test(`a published batch whose source issue becomes manual is not merged`, async () => {
  const f = fixture()
  const label = builtForLabelled(f, f.candidates[0])
  await f.pass()
  await f.pass()
  expect(f.events).toContain(`publish`)
  label([`manual`])
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events).not.toContain(`merge`)
  expect(merged(f)).not.toContain(1)
})

Deno.test(`a manual label on the left-out change's issue ends its turn`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  const label = builtForLabelled(f, pr)
  await land(f)
  label([`manual`])
  await f.pass()
  expect(f.events[0]).toBe(`plan`)
})

Deno.test(`a rejected source whose item is manual gets no lead run`, async () => {
  const f = fixture()
  const leads = fakeLeads()
  const heads = fakeRedHeads()
  f.ports.startLead = leads.startLead
  f.ports.redHeads = heads
  f.gh.restIssues.set(`${repo}#1`, {
    number: 1,
    state: `open`,
    repository_url: `https://api.github.com/repos/${repo}`,
    labels: [`manual`],
  })
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  await f.pass()
  expect(leads.started).toEqual([])
  expect([...heads.rows.keys()]).toEqual([])
  expect(f.log).toContain(`merge-green: ${f.candidates[0].pr} held: ${repo}#1 is labelled manual`)
})

/** Answers each PR's prefetch with a green snapshot, whatever its fresh read says. */
function greenSnapshot(f: ReturnType<typeof fixture>, ...prs: MergeCandidate[]) {
  const views = prs.map((pr) => f.gh.mergeViews.get(pr.pr) as Record<string, unknown>)
  const snapshots = prs.map((pr, i) => {
    const rollup = {
      state: `SUCCESS`,
      contexts: { nodes: [{ context: `ci`, state: `SUCCESS` }], pageInfo: { hasNextPage: false } },
    }
    return [pr.pr, {
      ...views[i],
      number: Number(pr.pr.split(`#`)[1]),
      comments: { nodes: views[i].comments, pageInfo: { hasNextPage: false } },
      commits: { nodes: [{ commit: { oid: pr.head, statusCheckRollup: rollup } }] },
    }] as const
  })
  type Snapshots = Awaited<ReturnType<typeof f.ports.github.mergeSnapshots>>
  f.ports.github = {
    ...f.ports.github,
    mergeSnapshots: async () => new Map(snapshots) as unknown as Snapshots,
  }
  return views[0]
}

Deno.test(`an owner hold on the left-out change ends its turn though its snapshot is green`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  await land(f)
  const view = greenSnapshot(f, pr)
  f.gh.mergeViews.set(pr.pr, { ...view, labels: [{ name: `manual` }] })
  await f.pass()
  expect(f.events[0]).toBe(`plan`)
})

Deno.test(`a fresh UNKNOWN or failed read after a green snapshot keeps the left-out change's turn`, async () => {
  for (const answer of [`UNKNOWN`, `failed`]) {
    const f = fixture()
    const pr = leftOut(f)
    await land(f)
    const view = greenSnapshot(f, pr)
    if (answer === `failed`) f.gh.mergeViews.delete(pr.pr)
    else {
      f.gh.mergeViews.set(pr.pr, { ...view, mergeable: answer, mergeStateStatus: answer })
    }
    await f.pass()
    expect(f.events).toEqual([])
  }
})

Deno.test(`a turn that expired or whose head moved no longer merges first`, async () => {
  for (const reason of [`new head`, `time`]) {
    const f = fixture()
    const pr = leftOut(f)
    await land(f)
    if (reason === `new head`) moveHead(f, pr, `5`.repeat(40))
    else f.ports.now = () => new Date(ROOM_NOW.getTime() + 120 * 60_000)
    f.batches.git.plan = async () => null
    await f.pass()
    expect(merged(f)).toEqual([1, 2, 4])
  }
})

Deno.test(`a merged batch that left nothing out plans again on the next pass`, async () => {
  const f = fixture()
  await land(f)
  await f.pass()
  expect(f.events[0]).toBe(`plan`)
})

Deno.test(`a turn survives restarts and the reviewed head is what is validated and merged`, async () => {
  const f = fixture()
  leftOut(f)
  let row = `null`
  f.batches.locked = async (_, run) =>
    await run(JSON.parse(row), async (state) => {
      row = JSON.stringify(state)
    })
  const seen: string[] = []
  f.batches.git.valid = async (plan) => {
    seen.push(plan.head)
    return true
  }
  f.batches.git.merge = async (plan) => {
    seen.push(plan.head)
    f.events.push(`merge`)
  }
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(seen).toEqual([head, head, head])
  expect(JSON.parse(row).turn).toEqual({ pr: `${repo}#4`, head: `4`.repeat(40) })
  f.events.length = 0
  await f.pass()
  expect(merged(f)[0]).toBe(4)
  expect(f.events).toEqual([])
})

Deno.test(`#1910 repaired tests that retake every batch cannot starve an ordinary fix`, async () => {
  const f = fixture()
  append(f, ...Array(6).fill(`fix: update`), `test: one`, `test(api): two`)
  const tests = f.candidates.slice(-2)
  const include = () => f.plan.included = tests.map((r, i) => ({ pr: 10 + i, head: r.head }))
  include()
  f.batches.review = async (_, __, previous) => previous ? { rejected: [10, 11] } : codeRun
  for (const [round, ordinary] of [1, 2, 4].entries()) {
    await f.pass()
    expect(f.plans).toHaveLength(round + 1)
    // Both tests are repaired while their old heads are still under review.
    tests.forEach((r, i) => moveHead(f, r, `${round}${i}`.padStart(40, `a`)))
    include()
    const before = merged(f).length
    await f.pass()
    expect(f.plans).toHaveLength(round + 1)
    // The fake never moves main, so later singles can merge too: the first one is what counts.
    expect(merged(f)[before]).toBe(ordinary)
    f.candidates.splice(f.candidates.findIndex((r) => r.pr === `${repo}#${ordinary}`), 1)
  }
  expect(f.plans.every((numbers) => numbers.length <= 8)).toBe(true)
  expect(f.events).not.toContain(`merge`)
})

/** Reject #1 of a two-source batch, after `change`. #4 is left out; #5 and #6 wait behind it. */
async function rejectAfter(
  f: ReturnType<typeof fixture>,
  change: (turn: MergeCandidate) => void,
) {
  append(f, ...Array(3).fill(`fix: update`))
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1] } : codeRun
  await f.pass()
  change(f.candidates[2])
  // Any later plan is only counted, so singles keep their default order.
  f.batches.git.plan = async (_, __, numbers) => {
    f.plans.push(numbers)
    return null
  }
  await f.pass()
}

Deno.test(`a code rejection gives the left-out change the turn, also after a restart`, async () => {
  for (const restart of [false, true]) {
    const f = fixture()
    if (restart) {
      let row = `null`
      f.batches.locked = async (_, run) =>
        await run(JSON.parse(row), async (state) => {
          row = JSON.stringify(state)
        })
    }
    await rejectAfter(f, () => {})
    expect(merged(f)[0]).toBe(4)
    expect(f.plans).toHaveLength(1)
  }
})

Deno.test(`after a code rejection an UNKNOWN left-out change holds off a plan for two hours`, async () => {
  const f = fixture()
  await rejectAfter(f, (turn) =>
    f.gh.mergeViews.set(turn.pr, {
      ...f.gh.mergeViews.get(turn.pr) as object,
      mergeable: `UNKNOWN`,
    }))
  f.ports.now = () => new Date(ROOM_NOW.getTime() + 119 * 60_000)
  await f.pass()
  expect(f.plans).toHaveLength(1)
  f.ports.now = () => new Date(ROOM_NOW.getTime() + 120 * 60_000)
  await f.pass()
  expect(f.plans).toHaveLength(2)
})

Deno.test(`after a code rejection a moved, closed or held left-out change has no turn`, async () => {
  for (const reason of [`new head`, `closed`, `manual`, `manual, UNKNOWN`]) {
    const f = fixture()
    await rejectAfter(f, (turn) => {
      if (reason === `new head`) moveHead(f, turn, `5`.repeat(40))
      else if (reason === `closed`) f.candidates.splice(f.candidates.indexOf(turn), 1)
      else {
        f.gh.mergeViews.set(turn.pr, {
          ...f.gh.mergeViews.get(turn.pr) as object,
          labels: [{ name: `manual` }],
          ...(reason === `manual` ? {} : { mergeable: `UNKNOWN` }),
        })
      }
    })
    expect(merged(f)[0]).toBe(2)
    expect(f.plans).toHaveLength(2)
  }
})

Deno.test(`a code rejection that left nothing out plans again in the same pass`, async () => {
  const f = fixture()
  append(f, `fix: update`, `fix: update`)
  f.plan.included = [1, 2, 4, 5].map((pr, i) => ({ pr, head: f.candidates[i].head }))
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1, 2] } : codeRun
  await f.pass()
  await f.pass()
  expect(f.plans).toHaveLength(2)
})

Deno.test(`rejected heads stay held and get their repair leads during and after the turn`, async () => {
  const f = fixture()
  leftOut(f)
  const heads = fakeRedHeads()
  f.ports.redHeads = heads
  const leads = fakeLeads()
  f.ports.startLead = leads.startLead
  f.batches.review = async (_, __, previous) => previous ? { rejected: [1, 2] } : codeRun
  const started = () => leads.started.map((item) => item.issue)
  await f.pass()
  await f.pass()
  expect(started()).toEqual([1, 2].map((i) => `${repo}#${i}`))
  for (let i = 0; i < 3; i++) {
    heads.ended = true
    await f.pass()
  }
  expect(started()).toEqual([1, 2, 1, 2].map((i) => `${repo}#${i}`))
  f.expire()
  await f.pass()
  expect(merged(f)).toContain(4)
  expect(merged(f).filter((pr) => pr !== 4)).toEqual([])
})

Deno.test(`a rejected review cools down fully even when its left-out change is gone`, async () => {
  const f = fixture()
  const pr = leftOut(f)
  f.batches.review = async () => `failed`
  await f.pass()
  f.candidates.splice(f.candidates.indexOf(pr), 1)
  await f.pass()
  expect(f.events).toEqual([`plan`, `cleanup`])
  expect(merged(f).length).toBeGreaterThan(0)
})

Deno.test(`#1566 a slow unsupported plan gives fresh singles a turn on the next pass`, async () => {
  const f = fixture()
  let now = ROOM_NOW
  f.ports.now = () => now
  f.batches.git.plan = async () => {
    now = new Date(now.getTime() + 45_000)
    return null
  }
  await f.pass()
  expect(f.singles()).toEqual([])
  await f.pass()
  expect(f.singles()).toHaveLength(2)
})

Deno.test(`#1566 unrelated conflicts cannot keep green sources from combined review`, async () => {
  const f = fixture()
  const third = { ...f.candidates[0], pr: `${repo}#4` }
  f.candidates.unshift(third)
  f.gh.mergeViews.set(third.pr, {
    ...f.gh.mergeViews.get(f.candidates[1].pr) as object,
    mergeable: `CONFLICTING`,
  })
  let attempts = 0
  f.ports.mergeMain = () => {
    attempts++
    throw Error(`unexpected branch update`)
  }
  await f.pass()
  await f.pass()
  expect(attempts).toBe(0)
  expect(f.events).toEqual([`plan`, `review:null`, `review:run`, `valid`, `publish`])
})

Deno.test(`#1566 a slow batch push holds its lock off the pass and resumes from the saved PR`, async () => {
  const f = fixture()
  const publications = new Map<string, Promise<void>>()
  f.ports.publications = publications
  await f.pass()
  let locked = false
  const lock = f.batches.locked
  f.batches.locked = async (...args) => {
    expect(locked).toBe(false)
    locked = true
    await lock(...args)
    locked = false
  }
  const push = Promise.withResolvers<number>()
  f.batches.git.publish = () => push.promise
  try {
    await f.pass()
    expect(locked).toBe(true)
    expect(publications.has(repo)).toBe(true)
    await f.pass()
    expect(f.singles()).toEqual([])
    expect(f.log.some((line) => line.includes(`publication`))).toBe(true)
  } finally {
    push.resolve(3)
    await Promise.all(publications.values())
  }
  expect(locked).toBe(false)
  expect(publications.size).toBe(0)
  await f.pass()
  expect(f.events.at(-1)).toBe(`status:3`)
})

Deno.test(`a sweep resumes the same review and waits for combined CI before merging once`, async () => {
  const f = fixture()
  await f.pass()
  expect(f.events).toEqual([`plan`, `review:null`])
  await f.pass()
  expect(f.events.slice(-3)).toEqual([`review:run`, `valid`, `publish`])
  await f.pass()
  expect(f.events.at(-1)).toBe(`status:3`)
  expect(f.singles()).toEqual([])
  f.batches.git.status = async () => {
    f.events.push(`green`)
    return `green`
  }
  let finalChecks: string[] = []
  f.batches.git.merge = async (_, __, checks) => {
    finalChecks = checks
    f.events.push(`merge`)
  }
  await f.pass()
  expect(finalChecks).toEqual(required)
  expect(f.events.slice(-4)).toEqual([`valid`, `green`, `merge`, `cleanup`])
  expect(f.singles()).toEqual([])
})

Deno.test(`an owner hold beats expiry even without candidates and reconciles once lifted`, async () => {
  const f = fixture()
  await f.pass()
  await f.pass()
  f.expire()
  f.batches.git.status = async () => `held`
  await f.pass()
  f.ports.updates = new Map([[`${repo}#1`, Promise.resolve()]])
  await f.pass()
  f.ports.updates.clear()
  expect(f.singles()).toEqual([])
  expect(f.events).not.toContain(`cleanup`)
  f.candidates.length = 0
  await f.pass()
  expect(f.events).not.toContain(`cleanup`)
  expect(await f.batches.pending()).toEqual([repo])
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(f.events.at(-1)).toBe(`cleanup`)
  expect(await f.batches.pending()).toEqual([])
})

Deno.test(`an owner hold at the final status read keeps the batch until the owner lifts it`, async () => {
  const f = fixture()
  await f.pass()
  await f.pass()
  let reads = 0
  f.batches.git.status = async () => ++reads === 1 ? `green` : `held`
  await f.pass()
  expect(reads).toBe(2)
  expect(f.events).not.toContain(`merge`)
  expect(f.events).not.toContain(`cleanup`)
  f.batches.git.status = async () => {
    throw Error(`unreadable labels`)
  }
  for (let i = 0; i < 3; i++) await f.pass()
  expect(f.events).not.toContain(`cleanup`)
  expect(f.singles()).toEqual([])
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
})

Deno.test(`a project switched off during the final status read keeps its batch until it is on again`, async () => {
  const f = fixture()
  await f.pass()
  await f.pass()
  let on = true
  let reads = 0
  f.batches.enabled = async () => on
  f.batches.git.status = async () => {
    if (++reads === 2) on = false
    return `green`
  }
  await f.pass()
  expect(reads).toBe(2)
  expect(f.events).not.toContain(`merge`)
  expect(f.events).not.toContain(`cleanup`)
  expect(await f.batches.pending()).toEqual([repo])
  on = true
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
})

Deno.test(`a failed review releases singles without recreating the same batch next sweep`, async () => {
  const f = fixture()
  f.batches.review = async () => `failed`
  await f.pass()
  await f.pass()
  expect(f.events).toEqual([`plan`, `cleanup`])
  expect(f.singles().length).toBeGreaterThan(0)
})

Deno.test(`stale, expired or red combined checks release singles and never merge a batch`, async () => {
  for (const reason of [`stale`, `expired`, `red`]) {
    const f = fixture()
    await f.pass()
    await f.pass()
    if (reason === `expired`) f.expire()
    f.batches.git.status = async () => reason === `red` ? `failed` : `green`
    if (reason === `stale`) f.batches.git.valid = async () => false
    await f.pass()
    expect(f.events.at(-1)).toBe(`cleanup`)
    expect(f.events).not.toContain(`merge`)
    expect(f.singles().length).toBeGreaterThan(0)
  }
})

Deno.test(`a plan cannot substitute a different source head for review`, async () => {
  const f = fixture()
  f.plan.included[0].head = base
  await f.pass()
  expect(f.events).toEqual([`plan`, `cleanup`])
  expect(f.singles().length).toBeGreaterThan(0)
})

Deno.test(`lead ownership, disabled merging and red main preclude batching`, async () => {
  for (const reason of [`lead`, `disabled`, `red`, `stop`, `issue`]) {
    const f = fixture()
    const pr = f.candidates[0]
    if (reason === `lead`) await f.ports.redHeads.claim(pr.pr, pr.head, RedAct.Lead, pr.item)
    if (reason === `disabled`) pr.checks.merging = false
    if (reason === `red`) {
      f.gh.mainCommits.set(repo, [{ oid: base, state: `FAILURE`, contexts: [] }])
    }
    if (reason === `stop`) pr.stopped = `maintenance`
    if (reason === `issue`) pr.builtFor = `${repo}#42`
    await f.pass()
    expect(f.events).toEqual([])
  }
})

Deno.test(`#1566 slow lanes cannot starve a merged batch whose sources disappeared`, async () => {
  const f = fixture()
  f.ports.deferred = new Map()
  await f.pass()
  await f.pass()
  let now = ROOM_NOW
  f.ports.now = () => now
  f.batches.git.status = async () => `merged`
  const saved = f.batches.locked
  f.batches.locked = async (name, run) => {
    if (name === repo) return await saved(name, run)
    await run(null, async () => {})
    now = new Date(now.getTime() + 45_000)
  }
  const [first] = f.candidates
  f.candidates.length = 0
  for (let i = 0; i < MERGE_LANES; i++) {
    const pr = `acme/busy${i}#1`
    f.candidates.push({ ...first, pr, item: pr })
  }
  await f.pass()
  await f.pass()
  expect(f.events.filter((event) => event === `cleanup`)).toHaveLength(1)
})

Deno.test(`a concurrent writer holds the entire repository lane`, async () => {
  const f = fixture()
  f.batches.locked = async () => {}
  await f.pass()
  expect(f.events).toEqual([])
  expect(f.singles()).toEqual([])
})

Deno.test(`two repositories publish concurrently and pending CI leaves the other free to merge`, async () => {
  const f = fixture()
  const other = `acme/seed`
  const states = new Map<string, BatchState | null>()
  f.batches.locked = async (name, run) => {
    await run(states.get(name) ?? null, async (state) => {
      states.set(name, structuredClone(state))
    })
  }
  f.gh.mainCommits.set(other, f.gh.mainCommits.get(repo)!)
  for (const source of [...f.candidates]) {
    const pr = source.pr.replace(repo, other)
    f.candidates.push({ ...source, pr, item: pr })
    f.gh.mergeViews.set(pr, f.gh.mergeViews.get(source.pr))
  }
  f.batches.git.plan = async (project) => ({ ...f.plan, repo: `acme/${project}` })
  let active = 0
  let peak = 0
  f.batches.git.publish = async () => {
    peak = Math.max(peak, ++active)
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    active--
    return 3
  }
  await f.pass()
  await f.pass()
  expect(peak).toBe(2)
  f.batches.git.status = async (plan) => plan.repo === other ? `green` : `pending`
  f.batches.git.merge = async (plan) => {
    f.events.push(plan.repo)
  }
  await f.pass()
  expect(f.events).toContain(other)
  expect(f.events).not.toContain(repo)
  expect(f.singles()).toEqual([])
})

Deno.test(`a lost merge reply and two status timeouts preserve source close-out across restarts`, async () => {
  const f = fixture()
  f.candidates[0].builtFor = `${repo}#42`
  f.gh.restIssues.set(`${repo}#42`, {
    number: 42,
    state: `open`,
    repository_url: `https://api.github.com/repos/${repo}`,
  })
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => `green`
  f.batches.git.merge = async () => {
    throw Error(`lost response`)
  }
  await f.pass()
  expect(f.events).not.toContain(`cleanup`)
  f.candidates.length = 0
  f.batches.git.status = async () => {
    throw Error(`timeout`)
  }
  await f.pass()
  await f.pass()
  expect(f.events).not.toContain(`cleanup`)
  f.batches.git.status = async () => `merged`
  f.gh.calls.length = 0
  await f.pass()
  expect(f.events.at(-1)).toBe(`cleanup`)
  expect(f.gh.calls.some((args) => args.includes(`42`))).toBe(true)
  expect(await f.batches.pending()).toEqual([])
})

Deno.test(`a stop while combined CI turns red blocks cleanup and fallback singles`, async () => {
  const f = fixture()
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => {
    f.batches.enabled = async () => false
    return `failed`
  }
  await f.pass()
  expect(f.singles()).toEqual([])
  expect(f.events).not.toContain(`cleanup`)
})

for (
  const change of [
    `red main`,
    `moved green main`,
    `lead takeover`,
    `duplicate PR`,
    `canceled issue`,
  ]
) {
  Deno.test(`a late ${change} blocks a combined merge during validation`, async () => {
    const f = fixture()
    const pr = f.candidates[0]
    const issue = `${repo}#42`
    pr.builtFor = issue
    const rest = {
      number: 42,
      state: `open`,
      repository_url: `https://api.github.com/repos/${repo}`,
    }
    f.gh.restIssues.set(issue, rest)
    await f.pass()
    await f.pass()
    expect(f.events).toContain(`publish`)
    f.batches.git.status = async () => `green`
    f.batches.git.valid = async () => {
      if (change === `red main`) {
        f.gh.mainCommits.set(repo, [{ oid: base, state: `FAILURE`, contexts: [] }])
      }
      if (change === `moved green main`) {
        f.gh.mainCommits.set(repo, [{ oid: head, state: `SUCCESS`, contexts: [] }])
      }
      if (change === `lead takeover`) {
        await f.ports.redHeads.claim(pr.pr, pr.head, RedAct.Lead, pr.item)
      }
      if (change === `canceled issue`) {
        f.gh.restIssues.set(issue, { ...rest, state: `closed`, state_reason: `not_planned` })
      }
      if (change === `duplicate PR`) {
        f.gh.closingPulls.set(repo, [{
          number: 4,
          author: { login: `acme` },
          closingIssuesReferences: [
            { number: 42, repository: { name: `rostok`, owner: { login: `acme` } } },
          ],
        }])
      }
      return true
    }
    await f.pass()
    expect(f.events).not.toContain(`merge`)
    if (change !== `moved green main`) {
      expect(f.singles().some((args) => args[3] === `1`)).toBe(false)
    }
  })
}

Deno.test(`a competing owner PR for a source issue prevents a combined merge`, async () => {
  const f = fixture()
  f.candidates[0].builtFor = `${repo}#42`
  f.gh.restIssues.set(`${repo}#42`, {
    number: 42,
    state: `open`,
    repository_url: `https://api.github.com/repos/${repo}`,
  })
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => `green`
  f.gh.closingPulls.set(repo, [{
    number: 4,
    author: { login: `acme` },
    closingIssuesReferences: [
      { number: 42, repository: { name: `rostok`, owner: { login: `acme` } } },
    ],
  }])
  await f.pass()
  expect(f.events).not.toContain(`merge`)
  expect(f.events.at(-1)).toBe(`cleanup`)
})

Deno.test(`an abort during source validation prevents publication`, async () => {
  const f = fixture()
  const controller = new AbortController()
  f.ports.signal = controller.signal
  await f.pass()
  f.batches.git.valid = async () => {
    controller.abort()
    return true
  }
  await f.pass()
  expect(f.events).not.toContain(`publish`)
})

Deno.test(`a full CI queue holds publication and keeps the passed review`, async () => {
  const f = fixture()
  f.ports.ci.pendingRepos = async () => Array(10).fill(repo)
  await f.pass()
  await f.pass()
  expect(f.events).not.toContain(`publish`)
  f.ports.ci.pendingRepos = async () => []
  await f.pass()
  expect(f.events.filter((event) => event.startsWith(`review`))).toHaveLength(2)
  expect(f.events.at(-1)).toBe(`publish`)
})

const second = `${repo}#2`

/** A saved batch of #1 and #2: reviewing, or published as #3. The events so far are forgotten. */
async function saved(published: boolean) {
  const f = fixture()
  await f.pass()
  if (published) await f.pass()
  f.events.length = 0
  return f
}

/** A pass asks for the verdict of a batch still in review before it reads any source. */
const polled = (published: boolean) => published ? [] : [`review:run`]

/** The sweep lists `pr` but GitHub does not return it, so it is no candidate. */
function unreadBySweep(f: ReturnType<typeof fixture>, pr: string) {
  f.ports.unread = [pr]
  const i = f.candidates.findIndex((each) => each.pr === pr)
  if (i >= 0) f.candidates.splice(i, 1)
}

/** Fails the `nth` view read of `pr` from now on, once; the other reads answer. */
function failRead(f: ReturnType<typeof fixture>, pr: string, nth: number) {
  const { github } = f.ports
  let reads = 0
  f.ports.github = {
    ...github,
    mergeSnapshots: async () => new Map(),
    mergeView: async (ref) => {
      if (ref === pr && ++reads === nth) throw Error(`HTTP 502`)
      return await github.mergeView(ref)
    },
  }
}

const green = (f: ReturnType<typeof fixture>) => {
  f.batches.git.status = async () => {
    f.events.push(`green`)
    return `green`
  }
}

Deno.test(`a source the sweep could not read leaves the saved batch exactly as it was`, async () => {
  for (const published of [false, true]) {
    const f = await saved(published)
    const before = structuredClone(f.stored())
    unreadBySweep(f, second)
    await f.pass()
    expect(f.stored()).toEqual(before)
    expect(f.events).toEqual(polled(published))
    expect(f.singles()).toEqual([])
    expect(f.log.some((line) => line.includes(`could not read ${second}`))).toBe(true)
  }
})

Deno.test(`a source the lane itself cannot read leaves the saved batch exactly as it was`, async () => {
  for (const published of [false, true]) {
    const f = await saved(published)
    const before = structuredClone(f.stored())
    f.gh.mergeViews.delete(second)
    await f.pass()
    expect(f.stored()).toEqual(before)
    expect(f.events).toEqual(polled(published))
    expect(f.singles()).toEqual([])
  }
})

Deno.test(`a failed source inspection leaves a saved, unpublished batch as it was`, async () => {
  const f = await saved(false)
  const before = structuredClone(f.stored())
  failRead(f, second, 2)
  await f.pass()
  expect(f.stored()).toEqual(before)
  expect(f.events).toEqual(polled(false))
  expect(f.singles()).toEqual([])
})

Deno.test(`a failed read before the combined merge keeps the batch, and the next pass merges it`, async () => {
  const f = await saved(true)
  const { github } = f.ports
  green(f)
  failRead(f, second, 2)
  await f.pass()
  expect(f.events).toEqual([`green`, `valid`, `green`])
  expect(await f.batches.pending()).toEqual([repo])
  expect(f.stored()).toMatchObject({ pr: 3, failures: 0 })
  expect(f.singles()).toEqual([])
  f.ports.github = github
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
})

Deno.test(`a source closed before the combined merge still releases the batch`, async () => {
  const f = await saved(true)
  green(f)
  const view = f.gh.mergeViews.get(second) as object
  f.batches.git.valid = async () => {
    f.gh.mergeViews.set(second, { ...view, state: `CLOSED` })
    return true
  }
  await f.pass()
  expect(f.events).toContain(`cleanup`)
  expect(f.events).not.toContain(`merge`)
})

Deno.test(`a failed final read keeps the batch though another source closed`, async () => {
  const f = await saved(true)
  green(f)
  const view = f.gh.mergeViews.get(`${repo}#1`) as object
  f.batches.git.valid = async () => {
    f.gh.mergeViews.set(`${repo}#1`, { ...view, state: `CLOSED` })
    return true
  }
  failRead(f, second, 2)
  await f.pass()
  expect(f.events).not.toContain(`cleanup`)
  expect(f.stored()).toMatchObject({ pr: 3, failures: 0 })
  expect(f.singles()).toEqual([])
})

Deno.test(`an unread PR outside the batch does not hold it`, async () => {
  const f = await saved(true)
  f.ports.unread = [`${repo}#9`]
  await f.pass()
  expect(f.events).toEqual([`status:3`])
})

Deno.test(`a batch with an unread source expires at two hours, not before`, async () => {
  for (const published of [false, true]) {
    const f = await saved(published)
    unreadBySweep(f, second)
    f.at(119)
    await f.pass()
    expect(f.events).toEqual(polled(published))
    f.at(120)
    await f.pass()
    expect(f.events).toContain(`cleanup`)
    expect(f.stored()).toEqual({ retryAt: ROOM_NOW.getTime() + 150 * 60_000 })
  }
})

Deno.test(`an expired batch with an unread source still obeys its status read`, async () => {
  for (const status of [`held`, `merged`] as const) {
    const f = await saved(true)
    unreadBySweep(f, second)
    f.batches.git.status = async () => status
    f.at(120)
    await f.pass()
    expect(f.events).toEqual(status === `held` ? [] : [`cleanup`])
    expect(await f.batches.pending()).toEqual(status === `held` ? [repo] : [])
  }
})

Deno.test(`a source that was read and is no longer a candidate releases the batch for 30 minutes`, async () => {
  for (const published of [false, true]) {
    const f = await saved(published)
    f.candidates.pop()
    await f.pass()
    expect(f.events).toContain(`cleanup`)
    expect(f.stored()).toEqual({ retryAt: ROOM_NOW.getTime() + 30 * 60_000 })
  }
})

Deno.test(`a batch resumes at its step once its unread source is read again`, async () => {
  for (const published of [false, true]) {
    const f = await saved(published)
    const [, pr] = f.candidates
    unreadBySweep(f, second)
    await f.pass()
    f.ports.unread = []
    f.candidates.push(pr)
    await f.pass()
    expect(f.events).toEqual(
      published ? [`status:3`] : [`review:run`, `review:run`, `valid`, `publish`],
    )
  }
})

Deno.test(`without a saved batch, an unread PR does not stop the others forming one`, async () => {
  const f = fixture()
  leftOut(f)
  unreadBySweep(f, `${repo}#4`)
  await f.pass()
  expect(f.events).toEqual([`plan`, `review:null`])
})

Deno.test(`without a saved batch, a failed inspection skips that PR as before`, async () => {
  const f = fixture()
  leftOut(f)
  failRead(f, `${repo}#4`, 2)
  await f.pass()
  expect(f.events).toEqual([`plan`, `review:null`])
})

const cleanups = (f: ReturnType<typeof fixture>) => f.events.filter((e) => e === `cleanup`).length
const reviews = (f: ReturnType<typeof fixture>) => f.events.filter((e) => e.startsWith(`review:`))
const leftovers = (f: ReturnType<typeof fixture>) => f.stored()?.cleanup ?? []

/** The next `times` cleanups fail. */
function cleanupFails(f: ReturnType<typeof fixture>, times = 1) {
  f.batches.git.cleanup = async () => {
    f.events.push(`cleanup`)
    if (times-- > 0) throw Error(`cleanup down`)
  }
}

/** The base check fails until the batch is given up on the third failure. */
async function giveUp(f: ReturnType<typeof fixture>) {
  f.batches.git.valid = async () => {
    throw Error(`fetch down`)
  }
  for (let i = 0; i < 4; i++) await f.pass()
}

/** The first review starts a run, and every read of it answers `verdict`. */
function answers(
  f: ReturnType<typeof fixture>,
  verdict: `failed` | `unavailable` | { rejected: number[] },
) {
  f.batches.review = async (_, __, previous) => {
    f.events.push(`review:${previous}`)
    return previous ? verdict : codeRun
  }
}

Deno.test(`#2061 a failed cleanup after three failures is retried after 30 minutes`, async () => {
  const f = fixture()
  cleanupFails(f)
  await giveUp(f)
  expect(merged(f)).toContain(1)
  expect(leftovers(f).map(({ plan }) => plan)).toEqual([f.plan])
  f.candidates.length = 0
  f.at(29)
  await f.pass()
  expect(cleanups(f)).toBe(1)
  f.at(30)
  await f.pass()
  expect(cleanups(f)).toBe(2)
  expect(leftovers(f)).toEqual([])
  await f.pass()
  expect(cleanups(f)).toBe(2)
})

Deno.test(`#2061 a failed cleanup of a rejected batch is retried and the rejection stays`, async () => {
  const f = fixture()
  answers(f, { rejected: [1] })
  cleanupFails(f)
  await f.pass()
  await f.pass()
  expect(merged(f)).toEqual([2])
  f.candidates.length = 0
  f.at(29)
  await f.pass()
  expect(cleanups(f)).toBe(1)
  f.at(30)
  await f.pass()
  expect(cleanups(f)).toBe(2)
  expect(leftovers(f)).toEqual([])
  expect(f.stored()?.rejected?.map(({ pr }) => pr)).toEqual([`${repo}#1`])
})

Deno.test(`#2061 a batch rejected while its project is stopped is cleaned up after the stop`, async () => {
  const f = fixture()
  answers(f, { rejected: [1] })
  await f.pass()
  f.batches.enabled = async () => false
  await f.pass()
  expect(cleanups(f)).toBe(0)
  expect(leftovers(f)).toHaveLength(1)
  f.batches.enabled = async () => true
  await f.pass()
  expect(cleanups(f)).toBe(1)
  expect(leftovers(f)).toEqual([])
})

Deno.test(`#2061 a run on a source does not put off the cleanup of a rejected batch`, async () => {
  const f = fixture()
  answers(f, { rejected: [1] })
  await f.pass()
  f.batches.enabled = async (_, __, items) => items.length === 0
  await f.pass()
  expect(cleanups(f)).toBe(1)
  expect(leftovers(f)).toEqual([])
})

Deno.test(`#2061 the rejection and its cleanup are saved before the cleanup starts`, async () => {
  const f = fixture()
  answers(f, { rejected: [1] })
  let saved: BatchState | null = null
  f.batches.git.cleanup = async () => {
    saved = JSON.parse(JSON.stringify(f.stored()))
    throw Error(`crash`)
  }
  await f.pass()
  await f.pass()
  expect(saved).toMatchObject({
    rejected: [{ pr: `${repo}#1` }],
    cleanup: [{ plan: f.plan, pr: null }],
  })
})

Deno.test(`#2061 a leftover survives the saves of a newer batch`, async () => {
  const f = fixture()
  const valid = f.batches.git.valid
  cleanupFails(f, Infinity)
  await giveUp(f)
  const { branch } = f.plan
  f.plan.branch = `batch/newer`
  f.batches.git.valid = valid
  f.at(30)
  await f.pass()
  await f.pass()
  expect(f.stored()).toMatchObject({ plan: { branch: `batch/newer` }, pr: 3 })
  expect(leftovers(f).map(({ plan }) => plan.branch)).toEqual([branch])
})

Deno.test(`#2061 a newer batch on the same branch takes over its leftover`, async () => {
  const f = fixture()
  const valid = f.batches.git.valid
  cleanupFails(f, Infinity)
  await giveUp(f)
  f.batches.git.valid = valid
  f.at(30)
  await f.pass()
  expect(cleanups(f)).toBe(2)
  f.at(60)
  await f.pass()
  expect(cleanups(f)).toBe(2)
  expect(leftovers(f)).toEqual([])
  expect(f.stored()).toMatchObject({ plan: { branch: f.plan.branch } })
})

Deno.test(`#2061 a failed review is not repeated for the same heads after the cooldown`, async () => {
  const f = fixture()
  answers(f, `failed`)
  await f.pass()
  await f.pass()
  f.events.length = 0
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([])
  f.candidates.reverse()
  f.plan.included.reverse()
  f.at(60)
  await f.pass()
  expect(reviews(f)).toEqual([])
  expect(f.events).toEqual([`plan`, `cleanup`, `plan`, `cleanup`])
})

Deno.test(`#2061 a changed head is reviewed again after a failed review`, async () => {
  const f = fixture()
  answers(f, `failed`)
  await f.pass()
  await f.pass()
  f.events.length = 0
  const oid = `e`.repeat(40)
  moveHead(f, f.candidates[0], oid)
  f.plan.included[0].head = oid
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([`review:null`])
})

Deno.test(`#2061 a batch without one of the failed members is reviewed`, async () => {
  const f = fixture()
  append(f, `feature`)
  f.plan.included.push({ pr: 4, head: f.candidates[2].head })
  answers(f, `failed`)
  await f.pass()
  await f.pass()
  f.events.length = 0
  f.plan.included.pop()
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([`review:null`])
})

Deno.test(`#2061 a review that never started is asked for again after the cooldown`, async () => {
  const f = fixture()
  f.batches.review = async (_, __, previous) => {
    f.events.push(`review:${previous}`)
    return `unavailable`
  }
  await f.pass()
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([`review:null`, `review:null`])
})

Deno.test(`#2061 a reader outage after a reader started is reviewed again after the cooldown`, async () => {
  const f = fixture()
  answers(f, `unavailable`)
  await f.pass()
  await f.pass()
  f.events.length = 0
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([`review:null`])
  expect(f.stored()?.refused).toBeUndefined()
})

Deno.test(`#2061 an unavailable review whose cleanup fails is released on the next pass`, async () => {
  const f = fixture()
  answers(f, `unavailable`)
  cleanupFails(f)
  await f.pass()
  await f.pass()
  f.events.length = 0
  await f.pass()
  expect(f.events).toEqual([`cleanup`])
  expect(f.stored()).toMatchObject({ retryAt: expect.any(Number) })
  expect(f.stored()?.refused).toBeUndefined()
})

Deno.test(`#2061 a rejection keeps the failed heads and an older leftover`, async () => {
  const f = fixture()
  answers(f, `failed`)
  cleanupFails(f, Infinity)
  for (let i = 0; i < 4; i++) await f.pass()
  const refused = f.stored()?.refused
  expect(refused).toHaveLength(2)
  const older = f.plan.branch
  const oid = `e`.repeat(40)
  moveHead(f, f.candidates[0], oid)
  f.plan.included[0].head = oid
  f.plan.branch = `batch/${oid}`
  answers(f, { rejected: [1] })
  f.at(30)
  await f.pass()
  await f.pass()
  expect(leftovers(f).map(({ plan }) => plan.branch)).toEqual([older, f.plan.branch])
  expect(f.stored()?.refused).toEqual(refused)
})

Deno.test(`#2061 a failed review stays remembered when its cleanup fails three times`, async () => {
  const f = fixture()
  answers(f, `failed`)
  cleanupFails(f, 4)
  for (let i = 0; i < 4; i++) await f.pass()
  expect(f.stored()?.refused).toEqual(f.plan.included.map(({ pr, head }) => `${pr}@${head}`))
  expect(leftovers(f)).toHaveLength(1)
  f.events.length = 0
  f.at(30)
  await f.pass()
  expect(reviews(f)).toEqual([])
  expect(leftovers(f)).toEqual([])
})

/**
 * #1, #2 and #4 are green. Every plan holds what it was asked for, and a review of a plan with a
 * head in `unjudgeable` names it.
 */
function cannotJudge(...unjudgeable: number[]) {
  const f = fixture()
  append(f, `fix: update`)
  const heads = unjudgeable.map((n) => f.candidates.find((c) => c.pr === `${repo}#${n}`)!.head)
  f.batches.git.plan = async (_, __, numbers) => {
    f.plans.push(numbers)
    const included = numbers.map((pr) => ({
      pr,
      head: f.candidates.find((c) => c.pr === `${repo}#${pr}`)!.head,
    }))
    return { ...f.plan, included }
  }
  f.batches.review = async (_, plan, previous) => {
    if (!previous) return codeRun
    const unjudged = plan.included.filter(({ head }) => heads.includes(head)).map(({ pr }) => pr)
    return unjudged.length ? { unjudged } : `passed`
  }
  return f
}

/** Publish and merge the reviewed batch in hand. */
async function mergeBatch(f: ReturnType<typeof fixture>) {
  const singles = f.singles().length
  await f.pass()
  f.batches.git.status = async () => `green`
  await f.pass()
  expect(f.events.slice(-2)).toEqual([`merge`, `cleanup`])
  expect(f.singles()).toHaveLength(singles)
}

const two = `2@${`2`.repeat(40)}`

Deno.test(`#2198 the named PR merges alone, then the PRs a review could judge are planned together`, async () => {
  const f = cannotJudge(2)
  await f.pass()
  await f.pass()
  expect(merged(f)[0]).toBe(2)
  expect(f.stored()).toMatchObject({ alone: [two] })
  f.candidates.splice(1, 1)
  await f.pass()
  expect(f.plans).toEqual([[1, 2, 4], [1, 4]])
  expect(f.log.join(`\n`)).not.toContain(`#2 held`)
})

Deno.test(`#2198 a named PR with a new head joins the next plan`, async () => {
  const f = cannotJudge(2)
  await f.pass()
  await f.pass()
  moveHead(f, f.candidates[1], `5`.repeat(40))
  await f.pass()
  expect(f.plans.at(-1)).toEqual([1, 2, 4])
})

Deno.test(`#2198 with fewer than two PRs left, they merge alone on the same pass`, async () => {
  for (const named of [[1, 2, 4], [1, 2]]) {
    const f = cannotJudge(...named)
    await f.pass()
    expect(merged(f)).toEqual([])
    await f.pass()
    expect(f.plans).toHaveLength(1)
    expect(merged(f).length).toBeGreaterThan(0)
    expect(f.stored()).toMatchObject({
      turn: { pr: `${repo}#1` },
      retryAt: ROOM_NOW.getTime() + 2 * 3600_000,
    })
    expect(f.stored()).not.toHaveProperty(`refused`)
  }
})

Deno.test(`#2198 the named heads stay remembered through a landed, a failed and a rejected batch`, async () => {
  for (const end of [`landed`, `failed`, `rejected`] as const) {
    const f = cannotJudge(2)
    await f.pass()
    await f.pass()
    // #2 takes its turn and leaves the list, so the rest is planned again.
    const [named] = f.candidates.splice(1, 1)
    await f.pass()
    if (end === `landed`) await mergeBatch(f)
    else {
      f.batches.review = async () => end === `failed` ? `failed` : { rejected: [1] }
      await f.pass()
    }
    await f.pass()
    expect(named.pr).toBe(`${repo}#2`)
    expect(f.stored()).toMatchObject({ alone: [two] })
  }
})

Deno.test(`#2198 a second unjudged PR is added to the first`, async () => {
  const f = cannotJudge(2)
  append(f, `fix: update`)
  await f.pass()
  await f.pass()
  f.candidates.splice(1, 1)
  await f.pass()
  f.batches.review = async () => ({ unjudged: [4] })
  await f.pass()
  expect(f.stored()).toMatchObject({ alone: [two, `4@${f.candidates[1].head}`] })
  f.candidates.splice(1, 1)
  await f.pass()
  expect(f.plans.at(-1)).toEqual([1, 5])
})

/** Plan the batch and hear that its review could not judge a change. */
async function unjudged(f: ReturnType<typeof fixture>) {
  await f.pass()
  await f.pass()
}

const manual = { labels: [{ name: `manual` }] }

Deno.test(`#2370 an alone PR merges before the next batch is planned`, async () => {
  const f = cannotJudge(2)
  // #1 passed its gate earlier, so only #2's turn puts #2 ahead.
  f.candidates[0].passedAt = `2026-11-01T00:00:00Z`
  await unjudged(f)
  expect(merged(f)[0]).toBe(2)
  expect(f.plans).toEqual([[1, 2, 4]])
  expect(f.stored()).toMatchObject({
    turn: { pr: `${repo}#2`, head: f.candidates[1].head },
    retryAt: ROOM_NOW.getTime() + 2 * 3600_000,
    alone: [two],
  })
  expect(f.log).toContain(`merge-green: ${repo} batch: #2 merges on its own before the next batch`)
  f.candidates.splice(1, 1)
  await f.pass()
  expect(f.plans.at(-1)).toEqual([1, 4])
})

Deno.test(`#2370 repeated NO VERDICT batches still land one alone PR each round`, async () => {
  const f = cannotJudge()
  f.batches.review = async (_, plan, previous) =>
    previous ? { unjudged: [plan.included[0].pr] } : codeRun
  for (let round = 0; round < 3; round++) {
    append(f, `fix: update`)
    const before = merged(f).length
    await unjudged(f)
    const named = f.plans.at(-1)![0]
    expect(merged(f)[before]).toBe(named)
    f.candidates.splice(f.candidates.findIndex((c) => c.pr === `${repo}#${named}`), 1)
  }
  expect(f.plans).toHaveLength(3)
})

Deno.test(`#2370 an alone PR that is not ready does not hold off the next plan`, async () => {
  const f = cannotJudge(2)
  await f.pass()
  f.gh.mergeViews.set(`${repo}#2`, {
    ...f.gh.mergeViews.get(`${repo}#2`) as object,
    statusCheckRollup: [{ context: `ci`, state: `FAILURE` }],
  })
  await f.pass()
  expect(f.plans.at(-1)).toEqual([1, 4])
})

/** #1 and #2 are left to merge alone, and two more stay for the next batch. */
function twoAlone() {
  const f = cannotJudge(1, 2)
  append(f, `fix: update`)
  return f
}

Deno.test(`#2370 an owner-held or unreadable alone PR passes the turn to the next`, async () => {
  for (const answer of [`held`, `failed`, `issue held`]) {
    const f = twoAlone()
    await f.pass()
    const view = greenSnapshot(f, f.candidates[0])
    if (answer === `failed`) f.gh.mergeViews.delete(`${repo}#1`)
    else if (answer === `issue held`) builtForLabelled(f, f.candidates[0], [`manual`])
    else f.gh.mergeViews.set(`${repo}#1`, { ...view, ...manual })
    await f.pass()
    expect(f.stored()).toMatchObject({ turn: { pr: `${repo}#2` } })
    expect(merged(f)[0]).toBe(2)
    expect(f.plans).toHaveLength(1)
  }
})

Deno.test(`#2370 with every alone PR owner-held the next batch is planned at once`, async () => {
  const f = twoAlone()
  await f.pass()
  const held = f.candidates.slice(0, 2)
  greenSnapshot(f, ...held)
  for (const { pr } of held) {
    f.gh.mergeViews.set(pr, { ...f.gh.mergeViews.get(pr) as object, ...manual })
  }
  await f.pass()
  expect(f.plans.at(-1)).toEqual([4, 5])
})

Deno.test(`#2370 the turn ends when its PR moves head or after two hours`, async () => {
  for (const reason of [`new head`, `time`]) {
    const f = cannotJudge(2)
    await unjudged(f)
    f.at(119)
    await f.pass()
    expect(f.plans).toHaveLength(1)
    if (reason === `new head`) moveHead(f, f.candidates[1], `5`.repeat(40))
    else f.at(120)
    await f.pass()
    expect(f.plans.at(-1)).toEqual(reason === `new head` ? [1, 2, 4] : [1, 4])
  }
})

Deno.test(`#2370 a landed batch gives its turn to an alone PR that is still open`, async () => {
  const f = cannotJudge(2)
  await unjudged(f)
  f.at(120)
  await f.pass()
  await mergeBatch(f)
  expect(f.stored()).toMatchObject({ turn: { pr: `${repo}#2` } })
})

Deno.test(`#2370 with no alone list and no cooldown the next batch is planned at once`, async () => {
  const f = fixture()
  await publish(f)
  cleanupFails(f, Infinity)
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(f.stored()).toMatchObject({ retryAt: 0 })
  expect(f.stored()).not.toHaveProperty(`alone`)
  f.batches.git.status = async () => `pending`
  await f.pass()
  expect(f.plans).toHaveLength(2)
})

Deno.test(`#2370 a chosen PR behind main gets the pass's first base merge`, async () => {
  const f = cannotJudge(4)
  for (const { pr } of f.candidates) {
    f.gh.mergeViews.set(pr, {
      ...f.gh.mergeViews.get(pr) as object,
      mergeStateStatus: `BEHIND`,
    })
  }
  const updated: string[] = []
  await f.pass()
  f.ports.mergeMain = async (pull) => {
    updated.push(pull.branch)
    return { kind: MainMerged.Pushed, head, lock: false }
  }
  await f.pass()
  expect(updated).toEqual([2, 0, 1].map((i) => `feat/${f.candidates[i].head}`))
})

/** Publish the batch, so the next pass reads its PR. */
async function publish(f: ReturnType<typeof fixture>) {
  await f.pass()
  await f.pass()
  expect(f.stored()).toMatchObject({ pr: 3 })
}

/** The first source was built for issue #42, whose view calls show its close-outs. */
function builtFor(f: ReturnType<typeof fixture>) {
  f.candidates[0].builtFor = `${repo}#42`
  f.gh.restIssues.set(`${repo}#42`, {
    number: 42,
    state: `open`,
    repository_url: `https://api.github.com/repos/${repo}`,
  })
  return () => f.gh.calls.filter((argv) => argv.includes(`42`)).length
}

Deno.test(`#2226 a held batch whose merge never reaches main is released after three failures`, async () => {
  const f = fixture()
  await publish(f)
  f.batches.git.status = async () => `held`
  await f.pass()
  f.batches.git.status = async () => {
    throw new MergeUnconfirmed(`Batch merge not confirmed on main`)
  }
  await f.pass()
  await f.pass()
  expect(cleanups(f)).toBe(0)
  expect(f.singles()).toEqual([])
  await f.pass()
  expect(cleanups(f)).toBe(1)
  expect(merged(f)).toContain(1)
  expect(f.stored()).toEqual({ retryAt: ROOM_NOW.getTime() + 30 * 60_000 })
})

Deno.test(`#2226 a merged batch whose branch stays lets the next PR merge and retries later`, async () => {
  const f = fixture()
  const closeOuts = builtFor(f)
  await publish(f)
  cleanupFails(f)
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(leftovers(f).map(({ plan }) => plan)).toEqual([f.plan])
  const closed = closeOuts()
  expect(closed).toBeGreaterThan(0)
  leftOut(f).builtFor = null // copied from #1, whose issue is now closed
  f.candidates.splice(0, 2) // the batch's sources landed with it
  await f.pass()
  expect(merged(f)).toEqual([4])
  f.candidates.length = 0
  f.at(29)
  await f.pass()
  expect(cleanups(f)).toBe(1)
  f.at(30)
  await f.pass()
  expect(cleanups(f)).toBe(2)
  expect(leftovers(f)).toEqual([])
  expect(closeOuts()).toBe(closed)
})

Deno.test(`#2226 a merged batch is saved as a leftover before its branch is removed`, async () => {
  const f = fixture()
  await publish(f)
  let saved: BatchState | null = null
  f.batches.git.cleanup = async () => {
    saved = structuredClone(f.stored())
  }
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(saved).toEqual({ retryAt: 0, cleanup: [{ plan: f.plan, pr: 3 }] })
  expect(f.stored()).toBe(null)
})

Deno.test(`#2226 a merged batch's left-out turn and leftover both survive a failed removal`, async () => {
  const f = fixture()
  const left = leftOut(f)
  await publish(f)
  cleanupFails(f, Infinity)
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(f.stored()).toMatchObject({
    turn: { pr: left.pr, head: left.head },
    retryAt: ROOM_NOW.getTime() + 2 * 3600_000,
    cleanup: [{ plan: f.plan, pr: 3 }],
  })
})

Deno.test(`#2226 a merged batch's leftover joins an older batch's leftover`, async () => {
  const f = fixture()
  const valid = f.batches.git.valid
  cleanupFails(f, Infinity)
  await giveUp(f)
  const { branch } = f.plan
  f.plan.branch = `batch/newer`
  f.batches.git.valid = valid
  f.at(30)
  await f.pass()
  await f.pass()
  f.batches.git.status = async () => `merged`
  await f.pass()
  expect(leftovers(f).map(({ plan }) => plan.branch)).toEqual([branch, `batch/newer`])
})

Deno.test(`#2226 a batch merged by hand keeps its sources until their close-out succeeds`, async () => {
  const f = fixture()
  const closeOuts = builtFor(f)
  await publish(f)
  f.batches.git.status = async () => `merged`
  f.gh.failing.add(`${repo}#1`)
  f.candidates.length = 0
  for (let i = 0; i < 4; i++) await f.pass()
  expect(f.stored()).toMatchObject({ plan: f.plan, reconciling: true })
  expect(cleanups(f)).toBe(0)
  f.gh.failing.delete(`${repo}#1`)
  const before = closeOuts()
  await f.pass()
  expect(closeOuts()).toBeGreaterThan(before)
  expect(cleanups(f)).toBe(1)
  expect(f.stored()).toBe(null)
})
