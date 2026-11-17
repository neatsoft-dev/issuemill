/**
 * The pushes a run sends (docs/engine-pushes.md, "Run pushes"): what its answer asks for when it
 * ends, and one warning when its cost passes {@link RUN_ALERT_USD}. The text is built here; sending
 * is the engine-pushes module's.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { expensiveRun, MICROS_PER_USD, RUN_ALERT_USD } from "@domain/engine"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/push.ts"
import type { Pusher } from "@server/engine-pushes/send.ts"
import { type Run, RunEventKind } from "./run.ts"
import { addEvent, lastEvent } from "./store.ts"

/**
 * The answer fields a push reads. The answer was checked when it was read from the stream; it is
 * checked again here because it comes back from the database as plain JSON.
 */
const Prs = type(`string[]`)
const Text = type(`string`)

/** The fields of a run its pushes read. */
export type PushedRun = Pick<Run, `id` | `name` | `costMicros` | `result`>

/** The PRs of a run's answer, or none when it holds no valid list. */
function answerPrs(run: PushedRun): string[] {
  const prs = Prs(run.result?.prs)
  return prs instanceof type.errors ? [] : prs
}

/**
 * One text field of a run's answer, read on its own as the old engine does, so a bad field never
 * drops a good one; null when it is missing or no string.
 */
function answerText(run: PushedRun, key: `alert` | `injection` | `good_news`): string | null {
  const text = Text(run.result?.[key])
  return text instanceof type.errors ? null : text
}

/** The lines every run push ends with: the PRs, the cost and how to step in. */
export function runLines(run: PushedRun): string[] {
  const cost = run.costMicros === null ? `unknown` : `$${(run.costMicros / 1e6).toFixed(2)}`
  return [
    ...answerPrs(run).map((pr) => `PR: ${pr}`),
    `Cost: ${cost}`,
    `Step in: claude --resume ${run.id}`,
  ]
}

/** Whether a field holds text worth a push. */
const said = (text: string | null | undefined): text is string => !!text?.trim()

/**
 * The pushes an ended run's answer asks for: urgent for `alert` and for a reported injection
 * (naming only the run, never the injected text), good news for `good_news`. An answer without
 * those fields asks for none; a field not of its type, or blank, asks for none of its own.
 */
export function answerPushes(run: PushedRun): Push[] {
  const fields = {
    alert: answerText(run, `alert`),
    injection: answerText(run, `injection`),
    good_news: answerText(run, `good_news`),
  }
  const lines = runLines(run)
  const pushes: Push[] = []
  if (said(fields.alert)) {
    pushes.push({
      kind: PushKind.Urgent,
      title: `${run.name}: alert`,
      body: [fields.alert, ...lines].join(`\n`),
    })
  }
  if (said(fields.injection)) {
    pushes.push({
      kind: PushKind.Urgent,
      title: `${run.name}: injection reported`,
      body: [`Read it on the machine: deno task engine:run status ${run.id}`, ...lines].join(`\n`),
    })
  }
  if (said(fields.good_news)) {
    pushes.push({
      kind: PushKind.Good,
      title: `${run.name}: good news`,
      body: [fields.good_news, ...lines].join(`\n`),
    })
  }
  return pushes
}

/** The title of the push {@link warnOver} sends for a run named `name`. */
export const overTitle = (name: string) => `${name}: over $${RUN_ALERT_USD}`

/**
 * One urgent push the first time `run`'s cost passes {@link RUN_ALERT_USD}; the run goes on. The
 * event is added before the push, so a failed push is not tried again. Answers the push's outcome,
 * or null when none was due.
 */
export async function warnOver(
  sql: postgres.Sql,
  push: Pusher,
  run: Run,
  micros: number,
  basis: string,
  now: Date,
): Promise<PushOutcome | null> {
  if (!expensiveRun(micros)) return null
  if (await lastEvent(sql, run.id, RunEventKind.OverAlert)) return null
  const cost = `$${(micros / MICROS_PER_USD).toFixed(2)}`
  await addEvent(sql, run.id, RunEventKind.OverAlert, `${cost} (${basis})`, now)
  return await push({
    kind: PushKind.Urgent,
    title: overTitle(run.name),
    body: [
      `${cost} so far (${basis}); the run goes on.`,
      ...runLines({ ...run, costMicros: micros }),
    ]
      .join(`\n`),
  }, run.id)
}
