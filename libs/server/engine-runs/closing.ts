/**
 * What an ended run still owes after its row closed (docs/engine-runs.md, "Closing steps"). The
 * transaction that closes a run stores its asks, its account's hold, its End event and the list of
 * closing steps due; each step is removed once carried out, and {@link finishClosingSteps} does the
 * ones a `finish` that threw or was killed left.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { DEFAULT_ACCOUNT, RunMode } from "@domain/engine"
import { DENIALS_MAX, deniedLesson, recordDenials } from "@server/engine-lessons/lessons.ts"
import { announceEngineChange } from "@server/engine-events/change-notify.ts"
import { PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import { type StoredAsk, storeRunAsks } from "./asks.ts"
import { readDenialReasons } from "./denial-reasons.ts"
import { holdOnTwoFailures, SKIPPED_ENDS } from "./failure-pause.ts"
import type { RunFilesPort } from "./files.ts"
import type { EngineDeps } from "./lifecycle.ts"
import { holdAccount, type LimitRefusal } from "./limit-refusal.ts"
import { answerPushes, warnOver } from "./pushes.ts"
import { sendRunPushes } from "./push-request.ts"
import { type Run, RunEventKind, runFiles } from "./run.ts"
import { addEvent, closeRun, getRun, ingestState } from "./store.ts"
import { STOP_TIMEOUT_SEC } from "./systemd-runner.ts"

/** One closing step, in the order `finish` does them; stored in `runs.closing_steps`. */
export enum ClosingStep {
  RunPushes = 1,
  SignInNotice,
  OverAlert,
  AlertPush,
  InjectionPush,
  GoodPush,
  /** Due only when the closing transaction could not store the asks. */
  Asks,
  Lessons,
  FailureHold,
}

/** The end of the title of each push of {@link answerPushes}, by its step. */
const ANSWER_TITLES = new Map([
  [ClosingStep.AlertPush, `alert`],
  [ClosingStep.InjectionPush, `injection reported`],
  [ClosingStep.GoodPush, `good news`],
])

/** How many failed passes a run gets before it is left alone. */
const CLOSING_TRIES = 20

/** Starts the Error event of a failed pass, which is what counts the tries. */
const FAILED_PREFIX = `the ended run's closing steps were not done: `

/** What carrying out a step needs of the run lifecycle's dependencies. */
export type ClosingDeps = Pick<EngineDeps, `sql` | `now` | `log` | `push` | `files` | `runsDir`>

/** What the closing transaction of a run writes besides its status. */
export interface Closing {
  /** As {@link closeRun} takes it. */
  cost?: number | null
  /** The refusal at its limit that holds the run's account; null holds nothing. */
  refusal: LimitRefusal | null
  /** The End event's text, around the words about the hold. */
  end(held: string): string
}

/** What the call that closed a run stored. */
export interface Closed {
  steps: ClosingStep[]
  asks: StoredAsk[]
  askError: string | null
}

/**
 * Closes `run`, which already carries the status it ends with, and in the same transaction stores
 * its asks, its account's hold, its events and its closing steps. The asks and the hold each run in
 * a savepoint, so one that fails leaves the run closed. Sends nothing. Answers what was stored, or
 * null when another call had closed the run.
 */
export async function closeWithSteps(
  deps: ClosingDeps,
  run: Run,
  closing: Closing,
): Promise<Closed | null> {
  let closed = null as Closed | null
  await closeRun(deps.sql, run.id, run.status, deps.now(), closing.cost, async (tx) => {
    const account = run.account ?? DEFAULT_ACCOUNT
    let held = ``
    let signIn = false
    const { refusal } = closing
    if (refusal) {
      try {
        const until = await tx.savepoint((point) =>
          holdAccount(point, account, refusal, run.id, deps.now())
        )
        signIn = until !== null && refusal.signIn
        held = !until
          ? `${account} not held: the reset it named has passed, `
          : signIn
          ? `${account} needs a sign-in, held until ${until.toISOString()}, `
          : `${account} held until ${until.toISOString()}, `
      } catch (error) {
        deps.log(`finish: the hold of ${account} was not recorded: ${(error as Error).message}`)
        held = `${account} not held, `
      }
    }
    let asks: StoredAsk[] = []
    let askError: string | null = null
    try {
      asks = await tx.savepoint((point) => storeRunAsks(point, run, deps.now()))
    } catch (error) {
      askError = `the run's asks were not recorded: ${(error as Error).message}`.slice(0, 300)
    }
    await addEvent(tx, run.id, RunEventKind.End, closing.end(held), deps.now())
    if (askError) await addEvent(tx, run.id, RunEventKind.Error, askError, deps.now())
    const answered = answerPushes(run).map((push) => push.title)
    const steps = [
      ClosingStep.RunPushes,
      ...(signIn ? [ClosingStep.SignInNotice] : []),
      ClosingStep.OverAlert,
      ...[...ANSWER_TITLES].filter(([, title]) => answered.includes(`${run.name}: ${title}`))
        .map(([step]) => step),
      ...(askError ? [ClosingStep.Asks] : []),
      ClosingStep.Lessons,
      ClosingStep.FailureHold,
    ]
    await tx`UPDATE runs SET closing_steps = ${steps}::int2[] WHERE id = ${run.id}`
    closed = { steps, asks, askError }
  })
  return closed
}

const Denied = type({ id: `string | null`, detail: `string` }).array()

/**
 * The `denied` lesson details of the calls the run's result event kept (`toOutcome`), each with
 * the guard that refused it and why, as far as its events in `events` (`size` bytes) say.
 */
async function deniedOf(
  files: RunFilesPort,
  run: Run,
  events: string,
  size: number,
): Promise<string[]> {
  const denied = Denied(run.result?.denied)
  if (denied instanceof type.errors) return []
  const calls = denied.slice(0, DENIALS_MAX)
  const ids = new Set(calls.flatMap((call) => call.id ? [call.id] : []))
  const refusals = ids.size > 0 ? await readDenialReasons(files, events, size, ids) : new Map()
  return calls.map((call) => deniedLesson(call, call.id ? refusals.get(call.id) : undefined))
}

/**
 * Whether the failure hold of `run` is no longer its to judge: its own hold is written, or a newer
 * lead run of the account has ended, whose own check decides. Asked by a later pass only: it comes
 * after a first hold has run out, so it would else double that hold.
 */
async function judgedSince(sql: postgres.Sql, run: Run): Promise<boolean> {
  const account = run.account ?? DEFAULT_ACCOUNT
  const rows = await sql`
    SELECT 1 FROM engine_account_holds WHERE account = ${account} AND run_id = ${run.id}
    UNION ALL
    SELECT 1 FROM runs
    WHERE mode = ${RunMode.Lead} AND account = ${account} AND status NOT IN ${sql(SKIPPED_ENDS)}
      AND (ended_at, id) > (${run.endedAt}, ${run.id})
    LIMIT 1`
  return rows.length > 0
}

/** Does `step` of the ended `run`; `again` is a later pass, which may find it already done. */
async function carryOut(
  deps: ClosingDeps,
  run: Run,
  step: ClosingStep,
  again: boolean,
): Promise<PushOutcome | null> {
  const { sql } = deps
  switch (step) {
    case ClosingStep.RunPushes:
      await sendRunPushes(deps, run.id)
      return null
    case ClosingStep.SignInNotice: {
      const account = run.account ?? DEFAULT_ACCOUNT
      return await deps.push({
        kind: PushKind.Notice,
        title: `${account} needs a sign-in`,
        body: `Its provider refused the account's access, so its projects start nothing new. ` +
          `Sign in again, or turn on Claude Code access for its organization.`,
      }, run.id)
    }
    case ClosingStep.OverAlert:
      return await warnOver(sql, deps.push, run, run.costMicros ?? 0, `final`, deps.now())
    case ClosingStep.AlertPush:
    case ClosingStep.InjectionPush:
    case ClosingStep.GoodPush: {
      const title = `${run.name}: ${ANSWER_TITLES.get(step)}`
      const push = answerPushes(run).find((push) => push.title === title)
      if (!push) return null
      if (again) {
        const sent = await sql`SELECT 1 FROM pushes
          WHERE run_id = ${run.id} AND kind = ${push.kind} AND title = ${push.title} LIMIT 1`
        if (sent.length > 0) return null
      }
      return await deps.push(push, run.id)
    }
    case ClosingStep.Asks:
      // A new decision's push is stored as owed, so the dispatcher sends it (`due-pushes.ts`).
      await storeRunAsks(sql, run, deps.now())
      return null
    case ClosingStep.Lessons: {
      const offset = (await ingestState(sql, run.id))?.offset ?? 0
      const events = runFiles(deps.runsDir, run.id).events
      const denied = await deniedOf(deps.files, run, events, offset)
      await recordDenials(sql, run.id, denied, deps.now())
      return null
    }
    case ClosingStep.FailureHold:
      if (again && await judgedSince(sql, run)) return null
      return await holdOnTwoFailures(sql, deps.push, run, deps.now())
  }
}

/** {@link carryOut}, then removes `step` from the run's due ones; one that throws stays due. */
export async function doClosingStep(
  deps: ClosingDeps,
  run: Run,
  step: ClosingStep,
  again = false,
): Promise<PushOutcome | null> {
  const outcome = await carryOut(deps, run, step, again)
  await deps.sql`UPDATE runs SET closing_steps = array_remove(closing_steps, ${step}::int2)
    WHERE id = ${run.id}`
  return outcome
}

/**
 * Does the closing steps still due of each run that ended {@link STOP_TIMEOUT_SEC} or more ago,
 * oldest first; the wait keeps it off a `finish` still working. A step that fails does not stop the
 * others: the pass records it on the run and logs it, never throws, and after
 * {@link CLOSING_TRIES} failed passes the run is left alone.
 */
export async function finishClosingSteps(deps: ClosingDeps): Promise<void> {
  const { sql } = deps
  const endedBy = new Date(deps.now().getTime() - STOP_TIMEOUT_SEC * 1000)
  const due = await sql<{ id: string; steps: number[] }[]>`
    SELECT r.id, r.closing_steps::int4[] AS steps FROM runs r
    WHERE r.closing_steps <> '{}' AND r.ended_at <= ${endedBy}
      AND (SELECT count(*) FROM run_events e
        WHERE e.run_id = r.id AND e.kind = ${RunEventKind.Error}
          AND starts_with(e.detail, ${FAILED_PREFIX})) < ${CLOSING_TRIES}
    ORDER BY r.ended_at, r.id`
  for (const { id, steps } of due) {
    const failed: string[] = []
    let done = 0
    try {
      const run = (await getRun(sql, id))!
      for (const step of steps.toSorted((a, b) => a - b) as ClosingStep[]) {
        try {
          await doClosingStep(deps, run, step, true)
          done++
        } catch (error) {
          failed.push(`${ClosingStep[step]}: ${(error as Error).message}`)
        }
      }
    } catch (error) {
      failed.push((error as Error).message)
    }
    if (failed.length > 0) {
      const detail = `${FAILED_PREFIX}${failed.join(`; `)}`.slice(0, 300)
      deps.log(`closing: run ${id}: ${detail}`)
      await addEvent(sql, id, RunEventKind.Error, detail, deps.now()).catch((error) =>
        deps.log(`closing: run ${id}: its failure was not recorded: ${(error as Error).message}`)
      )
    }
    if (done === 0) continue
    await announceEngineChange(sql, 1).catch((error) =>
      deps.log(`closing: run ${id}: not announced: ${(error as Error).message}`)
    )
  }
}
