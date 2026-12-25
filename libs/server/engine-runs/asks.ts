/**
 * The asks an ended run's answer holds (docs/engine-asks.md, "What finish records"). Which asks a
 * run makes is decided here; storing them and the push text are the engine-asks module's.
 *
 * @module
 */
import type postgres from "postgres"
import { type DecisionOption, readRunResult } from "@domain/engine"
import { codeProject } from "@server/engine-settings/install.ts"
import { type AskKind, clipQuestion, pushAsk, recordAsk } from "@server/engine-asks/+lib.ts"
import type { Pusher, PushOutcome } from "@server/engine-pushes/+lib.ts"
import { type Run, RunStatus } from "./run.ts"

/** One ask of a run, before it is stored. */
export interface RunAsk {
  project: string
  issue: string | null
  runId: string
  source: string
  kind: AskKind
  question: string
  options: DecisionOption[]
  context: string
}

/** A text field of the answer; null when it is missing, malformed or blank. */
const filled = (text: string | null | undefined) => text?.trim() ? text : null

/**
 * The asks `run`'s answer holds: a `blocked` run's valid `decision`, a non-blank `needs_owner`
 * unless a decision was found, and a non-blank `injection`. Each names the run's issue, null for a
 * run without one. The project is the issue's repository, since a lead starts in `<code root>`, and
 * the run's folder only for a run without an issue. Every ask is sourced `run:<run id>`: answering
 * a decision queues the item blocked on that run again (`engine-queue/answered.ts`). A question
 * longer than an ask holds is cut, never dropped.
 */
export function runAsks(run: Run): RunAsk[] {
  const base = {
    project: codeProject(run.issue, run.cwd),
    issue: run.issue,
    runId: run.id,
    source: `run:${run.id}`,
    options: [],
    context: ``,
  }
  const answer = readRunResult(run.result)
  const decision = run.status === RunStatus.Blocked ? answer?.decision ?? null : null
  const needsOwner = filled(answer?.needs_owner)
  const injection = filled(answer?.injection)
  const asks: RunAsk[] = []
  if (decision) {
    asks.push({ ...base, ...decision, kind: `decision`, question: clipQuestion(decision.question) })
  } else if (needsOwner) asks.push({ ...base, kind: `action`, question: clipQuestion(needsOwner) })
  if (injection) asks.push({ ...base, kind: `injection`, question: clipQuestion(injection) })
  return asks
}

/** What recording a run's asks came to: the new asks' ids and the pushes they sent. */
export interface RunAsksOutcome {
  ids: string[]
  pushes: PushOutcome[]
}

/**
 * Records `run`'s asks; a new decision sends one push, linking `link`, and one that does not go
 * out stays owed to the dispatcher. An ask that exists already adds and sends nothing, so a second
 * call changes nothing.
 */
export async function recordRunAsks(
  sql: postgres.Sql,
  push: Pusher,
  run: Run,
  now: Date,
  link: string,
): Promise<RunAsksOutcome> {
  const outcome: RunAsksOutcome = { ids: [], pushes: [] }
  for (const ask of runAsks(run)) {
    const id = await recordAsk(sql, now, ask)
    if (!id) continue
    outcome.ids.push(id)
    if (ask.kind === `decision`) {
      outcome.pushes.push(await pushAsk(sql, push, { id, ...ask }, link, run.id))
    }
  }
  return outcome
}
