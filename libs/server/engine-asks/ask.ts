/**
 * The new engine's asks (docs/engine-asks.md): everything that waits on the owner, one row each in
 * the `asks` table (`2026_12_16_0010_engine_asks.sql`). An ended run's answer, `engine:ask` and
 * merge on green (an `action` ask on a red PR's second lead run, source `run:<id>`, shown in Now's
 * "Needs you") add them; a repeat adds nothing ({@link recordAsk}). A new decision sends one push;
 * one that does not go out is owed until a dispatcher poll sends it (`due-pushes.ts`).
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { createLogger } from "@spy4x/platform/universal/logger"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { CONTEXT_MAX, DecisionOption, OPTIONS_MAX } from "@domain/engine"
import { type Push, type Pusher, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"
import { ClosingStep } from "@server/engine-runs/run.ts"

const log = createLogger({ fields: { service: `asks` } })

/** What a run or a session may ask; only a `decision` carries options. */
export const ASK_KINDS = [`decision`, `action`, `injection`, `outside`, `info`] as const

/** One of {@link ASK_KINDS}. */
export type AskKind = typeof ASK_KINDS[number]

/**
 * Evidence must wait until the run of queue item `q` has stored its asks and the owner has
 * answered any open decision or injection report. False when the item names no run.
 */
export const waitsOnOwner = (sql: postgres.Sql | postgres.TransactionSql) =>
  sql`(EXISTS (SELECT 1 FROM runs r WHERE r.id = q.run_id
      AND ${ClosingStep.Asks} = ANY(r.closing_steps))
    OR EXISTS (SELECT 1 FROM asks a WHERE a.run_id = q.run_id AND a.closed_at IS NULL
      AND a.kind IN ('decision', 'injection')))`

/**
 * The longest question, in UTF-16 units. The question is part of the unique key, whose index entry
 * Postgres caps at about 2,700 bytes: 500 units are at most 1,500 bytes of UTF-8.
 */
export const QUESTION_MAX = 500

/**
 * How long a decision's push is left alone before it is tried again. Longer than one push can take
 * (the 60 s scan and the 20 s send), so a resend never races the first attempt.
 */
export const PUSH_RETRY_MS = 10 * 60_000

/** Text with something visible in it. */
const filled = type(/\S/)

/** `owner/repo#n`. */
export const IssueRef = type(/^[\w.-]{1,100}\/[\w.-]{1,100}#\d{1,9}$/)

/**
 * A new ask. `options` only for a `decision`, which needs at least one. `runId` is the run that
 * asked, or null. Undeclared keys are dropped.
 */
export const AskInputType = type({
  "+": `delete`,
  project: filled.atMostLength(100),
  source: filled.atMostLength(200),
  kind: type.enumerated(...ASK_KINDS),
  question: filled.atMostLength(QUESTION_MAX),
  issue: IssueRef.or(`null`),
  runId: type(`string.uuid`).or(`null`),
  options: DecisionOption.array().atMostLength(OPTIONS_MAX),
  context: type(`string`).atMostLength(CONTEXT_MAX),
}).narrow((ask, ctx) =>
  (ask.kind === `decision`) === (ask.options.length > 0) ||
  ctx.mustBe(`a decision with options, or another kind without`)
)

/** A new ask, as {@link AskInputType} checks it. */
export type AskInput = typeof AskInputType.infer

/** `text` trimmed, and cut to {@link QUESTION_MAX} with an ellipsis when it is longer. */
export function clipQuestion(text: string): string {
  const trimmed = text.trim()
  return trimmed.length <= QUESTION_MAX ? trimmed : `${trimmed.slice(0, QUESTION_MAX - 1)}…`
}

/**
 * Adds `input` unless it repeats an ask. Sourced `ask:session` (`engine:ask` outside a run), it
 * repeats an open session ask with its project, issue, kind and question, and is stored as
 * `ask:session:<new id>`; a lock makes calls at once add one. Any other source repeats an ask with
 * its source, kind and question, open or closed. Answers the new ask's id, or null when it added
 * nothing: a repeat, or input that is no ask. A run id that names no run of this engine is kept as
 * null. A decision is owed a push {@link PUSH_RETRY_MS} after `at`, unless {@link pushAsk} sends
 * it first: that also covers a process that dies before it pushes. Given a transaction, it writes
 * in a savepoint of it.
 */
export async function recordAsk(
  sql: postgres.Sql | postgres.TransactionSql,
  at: Date,
  input: unknown,
): Promise<string | null> {
  const ask = AskInputType(input)
  if (ask instanceof type.errors) return null
  const id = uuidV7()
  const due = ask.kind === `decision` ? new Date(at.getTime() + PUSH_RETRY_MS) : null
  const write = async (tx: postgres.TransactionSql) => {
    let { source } = ask
    if (source === `ask:session`) {
      const key = JSON.stringify([ask.project, ask.issue, ask.kind, ask.question])
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`engine-ask:${key}`}, 0))`
      // A statement of its own, so it sees what the call that held the lock before has committed.
      const open = await tx`SELECT 1 FROM asks
        WHERE closed_at IS NULL AND (source = 'ask:session' OR source LIKE 'ask:session:%')
          AND project = ${ask.project} AND issue IS NOT DISTINCT FROM ${ask.issue}
          AND kind = ${ask.kind} AND question = ${ask.question}
        LIMIT 1`
      if (open.length > 0) return null
      source = `ask:session:${id}`
    }
    const rows = await tx`INSERT INTO asks
        (id, project, issue, run_id, source, kind, question, options, context, created_at,
        push_due_at)
      VALUES (${id}, ${ask.project}, ${ask.issue},
        (SELECT id FROM runs WHERE id = ${ask.runId}::uuid), ${source}, ${ask.kind},
        ${ask.question}, ${tx.json(ask.options)}, ${ask.context}, ${at}, ${due})
      ON CONFLICT (source, kind, question) DO NOTHING
      RETURNING id`
    return rows.length > 0 ? rows[0].id as string : null
  }
  return await (`savepoint` in sql ? sql.savepoint(write) : sql.begin(write))
}

/**
 * Where the owner answers: the panel's Now page on `DOMAIN`, over http when `ENV` is `dev`.
 * Without a usable `DOMAIN`, a line that names the place instead.
 */
export function answerLink(env: EnvReader): string {
  const domain = env.get(`DOMAIN`)?.trim()
  const scheme = env.get(`ENV`) === `dev` ? `http` : `https`
  if (domain && /^[\w.-]+(:\d{1,5})?$/.test(domain)) return `${scheme}://${domain}/`
  return `the panel's Now page, "Needs you"`
}

/** The push for a new decision: the question and where to answer it. */
export function askPush(project: string, question: string, link: string): Push {
  return {
    kind: PushKind.Ask,
    title: `${project}: decision needed`,
    body: `${question}\nAnswer: ${link}`,
  }
}

/**
 * Sends decision `ask`'s push, about run `runId` when given, and answers what came of it. A sent
 * push is owed no more. Never throws for the database: the push is out already, and a run's finish
 * must not report its asks as unrecorded.
 */
export async function pushAsk(
  sql: postgres.Sql,
  push: Pusher,
  ask: { id: string; project: string; question: string },
  link: string,
  runId: string | null,
): Promise<PushOutcome> {
  const outcome = await push(askPush(ask.project, ask.question, link), runId, ask.id)
  if (outcome.sent) {
    try {
      await sql`UPDATE asks SET push_due_at = NULL WHERE id = ${ask.id}`
    } catch (error) {
      // The ask stays owed, so a later poll pushes it a second time.
      log.error(`sent push of ${ask.id} not marked`, { error })
    }
  }
  return outcome
}
