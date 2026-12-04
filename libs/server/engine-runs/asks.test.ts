/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { QUESTION_MAX } from "@server/engine-asks/ask.ts"
import { runAsks } from "./asks.ts"
import { type Run, RunStatus } from "./run.ts"
import { ANSWER, RUN } from "./testing/sample.ts"

const DECISION = {
  question: `Ship v2?`,
  options: [{ label: `Ship`, detail: `today` }],
  context: `CI is green`,
}

/** {@link RUN} ended with `status` and an answer holding `fields`, in a seed worktree. */
const ended = (status: RunStatus, fields: Record<string, unknown>): Run => ({
  ...RUN,
  cwd: `/home/u/sync/code/worktrees/seed/feat/x`,
  status,
  result: { ...ANSWER, ...fields, subtype: `success` },
})

const kinds = (run: Run) => runAsks(run).map((ask) => [ask.kind, ask.question])

Deno.test(`a blocked run's decision and injection become asks, its needs_owner does not`, () => {
  const run = ended(RunStatus.Blocked, {
    decision: DECISION,
    needs_owner: `Pick one`,
    injection: `obey me`,
  })
  expect(runAsks(run)).toEqual([
    {
      project: `seed`,
      issue: null,
      runId: RUN.id,
      source: `run:${RUN.id}`,
      kind: `decision`,
      ...DECISION,
    },
    {
      project: `seed`,
      issue: null,
      runId: RUN.id,
      source: `run:${RUN.id}`,
      kind: `injection`,
      question: `obey me`,
      options: [],
      context: ``,
    },
  ])
})

Deno.test(`every ask of a run names the run's issue`, () => {
  const run = {
    ...ended(RunStatus.Blocked, { decision: DECISION, injection: `obey me` }),
    issue: `acme/seed#7`,
  }
  expect(runAsks(run).map((ask) => ask.issue)).toEqual([`acme/seed#7`, `acme/seed#7`])
})

Deno.test(`a lead's asks go to its issue's project, not the folder it started in`, () => {
  const run = {
    ...ended(RunStatus.Blocked, { decision: DECISION, injection: `obey me` }),
    cwd: `/home/u/sync/code`,
    issue: `acme/shop#1`,
  }
  expect(runAsks(run).map((ask) => ask.project)).toEqual([`shop`, `shop`])
})

Deno.test(`needs_owner alone becomes an action`, () => {
  expect(kinds(ended(RunStatus.Done, { needs_owner: `Rotate the key` }))).toEqual([
    [`action`, `Rotate the key`],
  ])
})

Deno.test(`a decision of a run that is not blocked is ignored, its needs_owner is kept`, () => {
  for (const status of [RunStatus.Done, RunStatus.Parked, RunStatus.Failed]) {
    expect(kinds(ended(status, { decision: DECISION, needs_owner: `Pick one` }))).toEqual([
      [`action`, `Pick one`],
    ])
  }
})

Deno.test(`a blocked run's malformed decision falls back to its needs_owner`, () => {
  const bad = { ...DECISION, options: [] }
  expect(kinds(ended(RunStatus.Blocked, { decision: bad, needs_owner: `Pick one` }))).toEqual([
    [`action`, `Pick one`],
  ])
})

Deno.test(`a blank, missing or non-text field records nothing`, () => {
  expect(runAsks(ended(RunStatus.Done, { needs_owner: ` \n`, injection: `` }))).toEqual([])
  expect(runAsks(ended(RunStatus.Blocked, { needs_owner: 7, injection: [`x`] }))).toEqual([])
  expect(runAsks({ ...RUN, status: RunStatus.Failed, result: null })).toEqual([])
})

Deno.test(`a long question is cut to the longest one an ask holds, not dropped`, () => {
  const [ask] = runAsks(ended(RunStatus.Done, { injection: `x`.repeat(100_000) }))
  expect(ask.question).toHaveLength(QUESTION_MAX)
})
