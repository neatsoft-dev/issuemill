import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { RunMode } from "@domain/engine"
import type { HeldPass } from "./load-hold.ts"
import type { ParkedRun } from "./mirror.ts"
import { continueParked, whyNot } from "./parked.ts"
import {
  type Decision,
  DecisionKind,
  type ParkedEvent,
  ParkedEventKind,
  QueueStatus,
} from "./queue.ts"
import type { Slot } from "./room.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { inputs, item, running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const ID = `0190f0a0-0000-7000-8000-000000000001`
const CWD = `/home/u/sync/code/worktrees/shop/feat/x`
const parked = (over: Partial<ParkedRun> = {}): ParkedRun => ({
  id: ID,
  issue: `acme/shop#1`,
  cwd: CWD,
  model: `opus`,
  continuations: 0,
  ...over,
})

/** A fake `gh` that shows acme/shop#1 by acme and #2 by someone else. */
function github() {
  const fake = fakeGh()
  fake.views.set(`acme/shop#1`, fake.view(issue(1), `acme/shop`))
  fake.views.set(`acme/shop#2`, {
    ...fake.view(issue(2), `acme/shop`),
    author: { login: `stranger` },
  })
  for (const n of [1, 2, 3]) {
    fake.restIssues.set(`acme/shop#${n}`, {
      number: n,
      state: `open`,
      repository_url: `https://api.github.com/repos/acme/shop`,
    })
  }
  return { fake, github: ghCli(fake.exec) }
}

Deno.test(`a continuation is refused for good for its model, folder, reference or author`, async () => {
  const { github: gh } = github()
  const lasting = async (run: ParkedRun) => await whyNot(run, [], gh)
  expect(await lasting(parked({ model: `sonnet` }))).toEqual({
    why: `--model must be one of opus, haiku`,
    lasts: true,
  })
  for (const cwd of [`/tmp/x`, `/home/u/sync/code/../x`, `/home/u/sync/codex`, `relative`]) {
    expect(await lasting(parked({ cwd }))).toEqual({
      why: `--cwd must lie in the code root`,
      lasts: true,
    })
  }
  expect(await lasting(parked({ issue: `shop#1` }))).toEqual({
    why: `--issue must look like owner/repo#123`,
    lasts: true,
  })
  expect(await lasting(parked({ issue: `acme/shop#2` }))).toEqual({
    why: `acme/shop#2 is not by acme`,
    lasts: true,
  })
})

Deno.test(`a busy folder, a run on the issue or an unreadable author refuses only for now`, async () => {
  const { fake, github: gh } = github()
  const writer = running({ mode: RunMode.Write, cwd: CWD, lead: false })
  expect(await whyNot(parked(), [writer], gh)).toEqual({
    why: `another writing run holds ${CWD}`,
    lasts: false,
  })
  // Another lead in the same folder is no writer: leads write only in worktrees of their own.
  expect(await whyNot(parked(), [running({ cwd: CWD })], gh)).toBe(null)
  const onIssue = running({ mode: RunMode.Read, issue: `acme/shop#1`, lead: false })
  expect(await whyNot(parked(), [onIssue], gh)).toEqual({
    why: `another run works on acme/shop#1`,
    lasts: false,
  })
  expect(await whyNot(parked({ issue: `acme/shop#3` }), [], gh)).toEqual({
    why: `could not read the author of acme/shop#3`,
    lasts: false,
  })
  fake.calls.length = 0
  expect(await whyNot(parked({ issue: null }), [], gh)).toBe(null)
  expect(fake.calls).toEqual([])
})

Deno.test(`a writing run in another folder does not refuse a continuation`, async () => {
  const { github: gh } = github()
  const writer = running({ mode: RunMode.Write, cwd: `${CWD}-other`, lead: false })
  expect(await whyNot(parked(), [writer], gh)).toBe(null)
})

Deno.test(`a continuation decided earlier in the pass on the issue refuses only for now`, async () => {
  const { github: gh } = github()
  const slot = (issue: string): Slot => ({ project: `shop`, issue, exclusive: false, source: `` })
  expect(await whyNot(parked(), [], gh, [slot(`acme/shop#1`)])).toEqual({
    why: `another run works on acme/shop#1`,
    lasts: false,
  })
  expect(await whyNot(parked(), [], gh, [slot(`acme/shop#3`)])).toBe(null)
})

/** Runs {@link continueParked} and answers its rows, whether it ended the pass, and the slots. */
async function decide(
  over: Parameters<typeof inputs>[0],
  live = new Set<string>(),
  gh = github(),
) {
  const rows: Omit<Decision, `waitsOn` | `rank`>[] = []
  const started: Slot[] = []
  const events: ParkedEvent[] = []
  const ended = await continueParked(
    inputs(over),
    [],
    gh.github,
    started,
    live,
    (row) => rows.push(row),
    null,
    (event) => events.push(event),
  )
  return { rows, ended, started, events }
}

Deno.test(`a parked run would continue and take its project's slot from the next one`, async () => {
  const second = parked({ id: `second`, issue: null })
  const { rows, ended, started } = await decide({ parked: [parked(), second] })
  expect(rows).toEqual([
    {
      kind: DecisionKind.WouldContinue,
      reason: `continue parked run ${ID}`,
      project: `shop`,
      issue: `acme/shop#1`,
    },
    {
      kind: DecisionKind.Skipped,
      reason: `continue second: shop has 1 of 1 lead runs`,
      project: `shop`,
      issue: null,
    },
  ])
  expect(ended).toBe(false)
  expect(started).toEqual([
    { project: `shop`, issue: `acme/shop#1`, exclusive: false, source: ``, continues: true },
  ])
})

Deno.test(`a refusal is a skipped row with the old reason and takes no slot`, async () => {
  const refused = parked({ id: `refused`, issue: `acme/shop#2` })
  const { rows, started } = await decide({ parked: [refused, parked()] })
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue refused: acme/shop#2 is not by acme`],
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
  ])
  expect(started.length).toBe(1)
})

Deno.test(`a second parked run on the issue of a continuation is skipped and takes no slot`, async () => {
  const second = parked({ id: `second` })
  const { rows, started } = await decide({
    parked: [parked(), second],
    limits: new Map([[`shop`, 5]]),
  })
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [DecisionKind.Skipped, `continue second: another run works on acme/shop#1`],
  ])
  expect(started.length).toBe(1)
})

Deno.test(`a ceiling an earlier continuation filled ends the pass before the next refusal`, async () => {
  const refused = parked({ id: `refused`, issue: `acme/shop#2` })
  const { rows, ended } = await decide({
    ceiling: 1,
    limits: new Map([[`shop`, 5]]),
    parked: [parked(), refused],
  })
  expect(rows.map((row) => [row.kind, row.reason, row.project])).toEqual([
    [DecisionKind.WouldContinue, `continue parked run ${ID}`, `shop`],
    [DecisionKind.Stopped, `1 of 1 lead runs are active overall`, null],
  ])
  expect(ended).toBe(true)
})

Deno.test(`beside a live project, shadow continuations count against each other only`, async () => {
  const live = new Set([`oko`])
  const second = parked({ id: `second` })
  const other = parked({ id: `other`, issue: null })
  const real = parked({ id: `real`, issue: null, cwd: `/home/u/sync/code/oko` })
  const kinds = async (over: Parameters<typeof inputs>[0]) => {
    const { rows, started } = await decide(over, live)
    return [rows.map((row) => [row.kind, row.reason]), started.map((slot) => slot.project)]
  }
  expect(await kinds({ parked: [parked(), second], limits: new Map([[`shop`, 5]]) })).toEqual([[
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [DecisionKind.Skipped, `continue second: another run works on acme/shop#1`],
  ], []])
  expect(await kinds({ parked: [parked(), other], limits: new Map([[`shop`, 1]]) })).toEqual([[
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [DecisionKind.Skipped, `continue other: shop has 1 of 1 lead runs`],
  ], []])
  // The ceiling one shadow run fills holds the next shadow run, and never the live one.
  const limits = new Map([[`shop`, 5], [`oko`, 1]])
  expect(await kinds({ ceiling: 1, parked: [parked(), other, real], limits })).toEqual([[
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [DecisionKind.Skipped, `continue other: 1 of 1 lead runs are active overall`],
    [DecisionKind.Continue, `continue parked run real`],
  ], [`oko`]])
})

const heldPass = (): HeldPass => ({
  hold: { signal: `cpu-pressure`, value: 80, limit: 60, why: `host CPU pressure 80% over 60%` },
  letThrough: [],
})

/** Runs {@link continueParked} in the `held` pass and answers its rows' kinds and reasons. */
async function decideHeld(over: Parameters<typeof inputs>[0], held: HeldPass) {
  const rows: Omit<Decision, `waitsOn` | `rank`>[] = []
  const ended = await continueParked(
    inputs(over),
    [],
    github().github,
    [],
    new Set(),
    (row) => rows.push(row),
    held,
  )
  return { rows: rows.map((row) => [row.kind, row.reason]), ended }
}

const roomy = { limits: new Map([[`shop`, 5]]) }

Deno.test(`a held pass continues every parked run and names each one`, async () => {
  const held = heldPass()
  const { rows } = await decideHeld(
    { ...roomy, parked: [parked(), parked({ id: `second`, issue: null })] },
    held,
  )
  expect(rows).toEqual([
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [DecisionKind.WouldContinue, `continue parked run second`],
  ])
  expect(held.letThrough).toEqual([`continue ${ID}`, `continue second`])
})

Deno.test(`a full ceiling ends a held pass before a continuation`, async () => {
  const full = await decideHeld(
    { ...roomy, ceiling: 1, running: [running()], parked: [parked()] },
    heldPass(),
  )
  expect(full.rows).toEqual([[DecisionKind.Stopped, `1 of 1 lead runs are active overall`]])
  expect(full.ended).toBe(true)
})

Deno.test(`a refused continuation in a held pass counts as nothing let through`, async () => {
  const held = heldPass()
  await decideHeld({ ...roomy, parked: [parked({ issue: `acme/shop#2` })] }, held)
  expect(held.letThrough).toEqual([])
})

Deno.test(`a run on no issue takes its folder's project and continues there`, async () => {
  const run = parked({ issue: null, cwd: `/home/u/sync/code/oko` })
  const { rows, started } = await decide(
    { parked: [run], limits: new Map([[`oko`, 1]]) },
    new Set([`oko`]),
  )
  expect(rows).toEqual([{
    kind: DecisionKind.Continue,
    reason: `continue parked run ${ID}`,
    project: `oko`,
    issue: null,
    parked: ID,
  }])
  expect(started.length).toBe(1)
})

const LIVE = new Set([`shop`])

Deno.test(`a parked run of a live project continues and takes its project's slot`, async () => {
  const second = parked({ id: `second`, issue: null })
  const { rows, started, events } = await decide({ parked: [parked(), second] }, LIVE)
  expect(rows).toEqual([
    {
      kind: DecisionKind.Continue,
      reason: `continue parked run ${ID}`,
      project: `shop`,
      issue: `acme/shop#1`,
      parked: ID,
    },
    {
      kind: DecisionKind.Skipped,
      reason: `continue second: shop has 1 of 1 lead runs`,
      project: `shop`,
      issue: null,
    },
  ])
  expect(started.length).toBe(1)
  expect(events).toEqual([])
})

Deno.test(`a parked run of a stopped project stays parked, reads nothing and takes no slot`, async () => {
  const gh = github()
  const stops = new Map([[`shop`, `broken CI`]])
  const { rows, started, events } = await decide({ parked: [parked()], stops }, LIVE, gh)
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue ${ID}: its project is stopped: broken CI`],
  ])
  expect(started).toEqual([])
  expect(events).toEqual([])
  expect(gh.fake.calls).toEqual([])
})

Deno.test(`a parked run of a full live project is skipped without asking GitHub`, async () => {
  const gh = github()
  gh.fake.restIssues.get(`acme/shop#1`)!.state = `closed`
  const lead = running({ issue: `acme/shop#9` })
  const { rows, started, events } = await decide(
    { parked: [parked({ id: `stranger`, issue: `acme/shop#2` }), parked()], running: [lead] },
    LIVE,
    gh,
  )
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue stranger: shop has 1 of 1 lead runs`],
    [DecisionKind.Skipped, `continue ${ID}: shop has 1 of 1 lead runs`],
  ])
  expect(started).toEqual([])
  expect(events).toEqual([])
  expect(gh.fake.calls).toEqual([])
})

Deno.test(`a closed issue ends a live parked run with an event that says so`, async () => {
  const gh = github()
  gh.fake.restIssues.get(`acme/shop#1`)!.state = `closed`
  const { rows, started, events } = await decide({ parked: [parked()] }, LIVE, gh)
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue ${ID}: acme/shop#1 is closed, so the run ends`],
  ])
  expect(events).toEqual([
    { parked: ID, kind: ParkedEventKind.IssueClosed, detail: `acme/shop#1` },
  ])
  expect(started).toEqual([])
})

Deno.test(`a gone issue is a lasting refusal, and a failed state read only waits`, async () => {
  const gh = github()
  gh.fake.restIssues.delete(`acme/shop#1`)
  const gone = await decide({ parked: [parked()] }, LIVE, gh)
  expect(gone.rows.map((row) => row.reason)).toEqual([`continue ${ID}: acme/shop#1 is gone`])
  expect(gone.events).toEqual([
    { parked: ID, kind: ParkedEventKind.Refused, detail: `acme/shop#1 is gone` },
  ])
  const failing = github()
  failing.fake.failing.add(`acme/shop#1`)
  const unread = await decide({ parked: [parked()] }, LIVE, failing)
  expect(unread.rows.map((row) => row.reason)).toEqual([
    `continue ${ID}: could not read the state of acme/shop#1`,
  ])
  expect(unread.events).toEqual([])
})

Deno.test(`only a lasting refusal of a live parked run is recorded`, async () => {
  const stranger = await decide({ parked: [parked({ issue: `acme/shop#2` })] }, LIVE)
  expect(stranger.events).toEqual([
    { parked: ID, kind: ParkedEventKind.Refused, detail: `acme/shop#2 is not by acme` },
  ])
  // #3 is open, but `gh issue view` cannot read its author.
  const unreadAuthor = await decide({ parked: [parked({ issue: `acme/shop#3` })] }, LIVE)
  expect(unreadAuthor.rows.map((row) => row.reason)).toEqual([
    `continue ${ID}: could not read the author of acme/shop#3`,
  ])
  expect(unreadAuthor.events).toEqual([])
  const busy = await decide(
    {
      parked: [parked()],
      running: [running({ mode: RunMode.Read, lead: false, issue: `acme/shop#1` })],
    },
    LIVE,
  )
  expect(busy.rows.map((row) => row.reason)).toEqual([
    `continue ${ID}: another run works on acme/shop#1`,
  ])
  expect(busy.events).toEqual([])
})

Deno.test(`a shadow project reads no issue state and records nothing`, async () => {
  const gh = github()
  gh.fake.restIssues.get(`acme/shop#1`)!.state = `closed`
  const { rows, events } = await decide(
    {
      parked: [
        parked({ id: `a` }),
        parked({
          issue: `acme/shop#2`,
        }),
      ],
      limits: new Map([[`shop`, 5]]),
    },
    new Set(),
    gh,
  )
  expect(rows.map((row) => row.kind)).toEqual([DecisionKind.WouldContinue, DecisionKind.Skipped])
  expect(events).toEqual([])
  expect(gh.fake.calls.some((argv) => argv[1] === `api`)).toBe(false)
})

Deno.test(`a continuation is never exclusive and never an unblock item, and a claimed exclusive item holds it, a queued one not`, async () => {
  const lead = running()
  // Its issue is queued as exclusive and as an unblock item: neither counts for a continuation.
  const own = item(`acme/shop#1`, { exclusive: true, source: `unblock:acme/seed#1` })
  const free = await decide({
    parked: [parked()],
    running: [lead],
    limits: new Map([[`shop`, 2]]),
  })
  expect(free.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldContinue])
  const rows: Omit<Decision, `waitsOn` | `rank`>[] = []
  const at = (row: Omit<Decision, `waitsOn` | `rank`>) => rows.push(row)
  const full = inputs({ parked: [parked()], running: [lead] })
  await continueParked(full, [own], github().github, [], new Set(), at)
  expect(rows.pop()?.reason).toBe(`continue ${ID}: shop has 1 of 1 lead runs`)
  const beside = async (status: QueueStatus) => {
    const other = item(`acme/shop#9`, { exclusive: true, status })
    const one = inputs({ parked: [parked()] })
    await continueParked(one, [other], github().github, [], new Set(), at)
    return rows.pop()?.reason
  }
  expect(await beside(QueueStatus.Queued)).toBe(`continue parked run ${ID}`)
  expect(await beside(QueueStatus.Claimed)).toBe(`continue ${ID}: shop runs alone: acme/shop#9`)
})

Deno.test(`a continuation that parked again continues, until its chain holds two`, async () => {
  const again = parked({ continuations: 1 })
  const second = await decide({ parked: [again] }, LIVE)
  expect(second.rows.map((row) => row.kind)).toEqual([DecisionKind.Continue])
  const why = `its chain holds 2 continuations, the limit, so it stays parked`
  const third = await decide({ parked: [parked({ continuations: 2 })] }, LIVE)
  expect(third.rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue ${ID}: ${why}`],
  ])
  expect(third.events).toEqual([{ parked: ID, kind: ParkedEventKind.ChainEnded, detail: why }])
  expect(third.started).toEqual([])
  // A shadow project records nothing: the old engine leaves such a run out on its own.
  const shadow = await decide({ parked: [parked({ continuations: 2 })] })
  expect(shadow.rows.map((row) => row.reason)).toEqual([`continue ${ID}: ${why}`])
  expect(shadow.events).toEqual([])
})
