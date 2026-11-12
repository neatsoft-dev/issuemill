/**
 * The asks an ended run's answer holds (docs/engine-asks.md, "What finish records"). Which asks a
 * run makes is decided here; storing them and the push text are the engine-asks module's.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { projectOf } from "@domain/engine"
import {
  type AskKind,
  askPush,
  clipQuestion,
  type DecisionOption,
  parseDecision,
  recordAsk,
} from "@server/engine-asks/ask.ts"
import type { PushOutcome } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { type Run, RunStatus } from "./run.ts"

/** One ask of a run, before it is stored. */
export interface RunAsk {
  project: string
  issue: null
  runId: string
  source: string
  kind: AskKind
  question: string
  options: DecisionOption[]
  context: string
}

const Text = type(`string`)

/** One text field of the answer, read on its own; null when it is missing, no string or blank. */
function answerText(run: Run, key: `needs_owner` | `injection`): string | null {
  const text = Text(run.result?.[key])
  return text instanceof type.errors || !text.trim() ? null : text
}

/**
 * The asks `run`'s answer holds: a `blocked` run's valid `decision`, a non-blank `needs_owner`
 * unless a decision was found, and a non-blank `injection`. A new run names no issue, so the issue
 * is null and the project comes from the run's folder. Every ask is sourced `run:<run id>`: the new
 * queue has no blocked item a decision could steer, so answering one only stores the answer. A
 * question longer than an ask holds is cut, never dropped.
 */
export function runAsks(run: Run): RunAsk[] {
  const base = {
    project: projectOf(null, run.cwd),
    issue: null,
    runId: run.id,
    source: `run:${run.id}`,
    options: [],
    context: ``,
  }
  const decision = run.status === RunStatus.Blocked ? parseDecision(run.result?.decision) : null
  const needsOwner = answerText(run, `needs_owner`)
  const injection = answerText(run, `injection`)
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
 * Records `run`'s asks; a new decision sends one push, linking `link`. An ask that exists already
 * adds and sends nothing, so a second call changes nothing.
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
      outcome.pushes.push(await push(askPush(ask.project, ask.question, link), run.id))
    }
  }
  return outcome
}
