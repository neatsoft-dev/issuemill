/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { RunMode } from "@domain/engine"
import type { HeldPass } from "./load-hold.ts"
import type { ParkedRun } from "./mirror.ts"
import { continueParked, whyNot } from "./parked.ts"
import { type Decision, DecisionKind, LIVE_LATER } from "./queue.ts"
import type { Slot } from "./room.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { inputs, item, running } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const ID = `0190f0a0-0000-7000-8000-000000000001`
const CWD = `/home/me/sync/code/worktrees/financy/feat/x`
const parked = (over: Partial<ParkedRun> = {}): ParkedRun => ({
  id: ID,
  issue: `spy4x/financy#1`,
  cwd: CWD,
  model: `opus`,
  ...over,
})

/** A fake `gh` that shows spy4x/financy#1 by spy4x and #2 by someone else. */
function github() {
  const fake = fakeGh()
  fake.views.set(`spy4x/financy#1`, fake.view(issue(1), `spy4x/financy`))
  fake.views.set(`spy4x/financy#2`, {
    ...fake.view(issue(2), `spy4x/financy`),
    author: { login: `stranger` },
  })
  return { fake, github: ghCli(fake.exec) }
}

Deno.test(`a continuation is refused for its model, a writer in its folder, a run on its issue or its author`, async () => {
  const { fake, github: gh } = github()
  expect(await whyNot(parked({ model: `sonnet` }), [], gh)).toBe(
    `--model must be one of opus, haiku`,
  )
  const writer = running({ mode: RunMode.Write, cwd: CWD, lead: false })
  expect(await whyNot(parked(), [writer], gh)).toBe(`another writing run holds ${CWD}`)
  // Another lead in the same folder is no writer: leads write only in worktrees of their own.
  expect(await whyNot(parked(), [running({ cwd: CWD })], gh)).toBe(null)
  const onIssue = running({ mode: RunMode.Read, issue: `spy4x/financy#1`, lead: false })
  expect(await whyNot(parked(), [onIssue], gh)).toBe(`another run works on spy4x/financy#1`)
  expect(await whyNot(parked({ issue: `financy#1` }), [], gh)).toBe(
    `--issue must look like owner/repo#123`,
  )
  expect(await whyNot(parked({ issue: `spy4x/financy#2` }), [], gh)).toBe(
    `spy4x/financy#2 is not by spy4x`,
  )
  expect(await whyNot(parked({ issue: `spy4x/financy#3` }), [], gh)).toBe(
    `spy4x/financy#3 is not by spy4x`,
  )
  fake.calls.length = 0
  expect(await whyNot(parked({ issue: null }), [], gh)).toBe(null)
  expect(fake.calls).toEqual([])
})

/** Runs {@link continueParked} and answers its rows, whether it ended the pass, and the slots. */
async function decide(over: Parameters<typeof inputs>[0], live = new Set<string>()) {
  const rows: Omit<Decision, `waitsOn` | `rank`>[] = []
  const started: Slot[] = []
  const ended = await continueParked(
    inputs(over),
    [],
    github().github,
    started,
    live,
    (row) => rows.push(row),
  )
  return { rows, ended, started }
}

Deno.test(`a parked run would continue and take its project's slot from the next one`, async () => {
  const second = parked({ id: `second`, issue: null })
  const { rows, ended, started } = await decide({ parked: [parked(), second] })
  expect(rows).toEqual([
    {
      kind: DecisionKind.WouldContinue,
      reason: `continue parked run ${ID}`,
      project: `financy`,
      issue: `spy4x/financy#1`,
    },
    {
      kind: DecisionKind.Skipped,
      reason: `continue second: financy has 1 of 1 lead runs`,
      project: `financy`,
      issue: null,
    },
  ])
  expect(ended).toBe(false)
  expect(started).toEqual([
    { project: `financy`, issue: `spy4x/financy#1`, exclusive: false, source: `` },
  ])
})

Deno.test(`a refusal is a skipped row with the old reason and takes no slot`, async () => {
  const refused = parked({ id: `refused`, issue: `spy4x/financy#2` })
  const { rows, started } = await decide({ parked: [refused, parked()] })
  expect(rows.map((row) => [row.kind, row.reason])).toEqual([
    [DecisionKind.Skipped, `continue refused: spy4x/financy#2 is not by spy4x`],
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
  ])
  expect(started.length).toBe(1)
})

Deno.test(`a ceiling an earlier continuation filled ends the pass before the next refusal`, async () => {
  const refused = parked({ id: `refused`, issue: `spy4x/financy#2` })
  const { rows, ended } = await decide({
    ceiling: 1,
    limits: new Map([[`financy`, 5]]),
    parked: [parked(), refused],
  })
  expect(rows.map((row) => [row.kind, row.reason, row.project])).toEqual([
    [DecisionKind.WouldContinue, `continue parked run ${ID}`, `financy`],
    [DecisionKind.Stopped, `1 of 1 lead runs are active overall`, null],
  ])
  expect(ended).toBe(true)
})

/** A held pass at `cap` with `finishing` finishing runs already running. */
const heldPass = (cap: number, finishing = 0): HeldPass => ({
  hold: { signal: `ci-pending`, value: 9, limit: 4, why: `CI backlog 9 pending over 4` },
  cap,
  finishing,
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

const roomy = { limits: new Map([[`financy`, 5]]) }

Deno.test(`a held pass continues parked runs up to the cap and names each one`, async () => {
  const held = heldPass(2, 1)
  const { rows } = await decideHeld(
    { ...roomy, parked: [parked(), parked({ id: `second`, issue: null })] },
    held,
  )
  expect(rows).toEqual([
    [DecisionKind.WouldContinue, `continue parked run ${ID}`],
    [
      DecisionKind.Skipped,
      `continue second: held: CI backlog 9 pending over 4; 2 finishing run(s) active, the cap while held is 2`,
    ],
  ])
  expect(held.letThrough).toEqual([`continue ${ID}`])
})

Deno.test(`a held pass at a cap of 0 continues nothing`, async () => {
  const held = heldPass(0)
  const { rows } = await decideHeld({ ...roomy, parked: [parked()] }, held)
  expect(rows).toEqual([[
    DecisionKind.Skipped,
    `continue ${ID}: held: CI backlog 9 pending over 4; 0 finishing run(s) active, the cap while held is 0`,
  ]])
  expect(held.letThrough).toEqual([])
})

Deno.test(`the cap comes before a refusal, and a full ceiling before the cap`, async () => {
  const refused = parked({ issue: `spy4x/financy#2` })
  const capped = await decideHeld({ ...roomy, parked: [refused] }, heldPass(0))
  expect(capped.rows[0][1]).toContain(`the cap while held is 0`)
  const full = await decideHeld(
    { ...roomy, ceiling: 1, running: [running()], parked: [parked()] },
    heldPass(0),
  )
  expect(full.rows).toEqual([[DecisionKind.Stopped, `1 of 1 lead runs are active overall`]])
  expect(full.ended).toBe(true)
})

Deno.test(`a refused continuation in a held pass counts as nothing let through`, async () => {
  const held = heldPass(2)
  await decideHeld({ ...roomy, parked: [parked({ issue: `spy4x/financy#2` })] }, held)
  expect(held.letThrough).toEqual([])
})

Deno.test(`a run on no issue takes its folder's project, and a live project starts nothing`, async () => {
  const run = parked({ issue: null, cwd: `/home/me/sync/code/oko` })
  const { rows, started } = await decide(
    { parked: [run], limits: new Map([[`oko`, 1]]) },
    new Set([`oko`]),
  )
  expect(rows).toEqual([{
    kind: DecisionKind.Stopped,
    reason: LIVE_LATER,
    project: `oko`,
    issue: null,
  }])
  expect(started).toEqual([])
})

Deno.test(`a continuation is never exclusive and never an unblock item, but an exclusive item holds it`, async () => {
  const lead = running()
  // Its issue is queued as exclusive and as an unblock item: neither counts for a continuation.
  const own = item(`spy4x/financy#1`, { exclusive: true, source: `unblock:spy4x/seed#1` })
  const free = await decide({
    parked: [parked()],
    running: [lead],
    limits: new Map([[`financy`, 2]]),
  })
  expect(free.rows.map((row) => row.kind)).toEqual([DecisionKind.WouldContinue])
  const rows: Omit<Decision, `waitsOn` | `rank`>[] = []
  const at = (row: Omit<Decision, `waitsOn` | `rank`>) => rows.push(row)
  const full = inputs({ parked: [parked()], running: [lead] })
  await continueParked(full, [own], github().github, [], new Set(), at)
  expect(rows.pop()?.reason).toBe(`continue ${ID}: financy has 1 of 1 lead runs`)
  const other = item(`spy4x/financy#9`, { exclusive: true })
  await continueParked(inputs({ parked: [parked()] }), [other], github().github, [], new Set(), at)
  expect(rows.pop()?.reason).toBe(`continue ${ID}: financy runs alone: spy4x/financy#9`)
})
