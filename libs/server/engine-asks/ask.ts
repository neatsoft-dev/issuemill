/**
 * The new engine's asks (docs/engine-asks.md): everything that waits on the owner, one row each in
 * the `asks` table (`2026_12_16_0010_engine_asks.sql`). An ended run's answer and `engine:ask` add
 * them; the same source, kind and question twice adds nothing. A new decision sends one push.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import type { EnvReader } from "@spy4x/platform/server/process"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { type Push, PushKind } from "@server/engine-pushes/push.ts"

/** What a run or a session may ask; only a `decision` carries options. */
export const ASK_KINDS = [`decision`, `action`, `injection`, `outside`, `info`] as const

/** One of {@link ASK_KINDS}. */
export type AskKind = typeof ASK_KINDS[number]

/**
 * The longest question, in UTF-16 units. The question is part of the unique key, whose index entry
 * Postgres caps at about 2,700 bytes: 500 units are at most 1,500 bytes of UTF-8.
 */
export const QUESTION_MAX = 500

/** The most options a decision has. */
export const OPTIONS_MAX = 10

/** The longest option label, option detail and context, in UTF-16 units. */
export const LABEL_MAX = 200
export const DETAIL_MAX = 1000
export const CONTEXT_MAX = 4000

/** Text with something visible in it. */
const filled = type(/\S/)

const OptionType = type({
  "+": `delete`,
  label: filled.atMostLength(LABEL_MAX),
  detail: type(`string`).atMostLength(DETAIL_MAX),
})

/** One choice of a decision. */
export type DecisionOption = typeof OptionType.infer

/**
 * A run's `decision`: a non-blank question, at least one and at most {@link OPTIONS_MAX} options,
 * the recommended one first, and a context. The question's length is not checked here: a run's
 * long question is shortened to {@link QUESTION_MAX} rather than lost (`clipQuestion`).
 */
export const DecisionType = type({
  "+": `delete`,
  question: filled,
  options: OptionType.array().atLeastLength(1).atMostLength(OPTIONS_MAX),
  context: type(`string`).atMostLength(CONTEXT_MAX),
})

/** A run's question for the owner. */
export type Decision = typeof DecisionType.infer

/**
 * `value` as a {@link Decision}, or null when it is not one. A run's answer is untrusted, so
 * anything malformed is ignored, never thrown, and `value` itself is never changed.
 */
export function parseDecision(value: unknown): Decision | null {
  const decision = DecisionType(value)
  return decision instanceof type.errors ? null : decision
}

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
  options: OptionType.array().atMostLength(OPTIONS_MAX),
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
 * Adds `input` unless an ask with its source, kind and question exists, open or closed. Answers the
 * new ask's id, or null when it added nothing: a duplicate, or input that is no ask. A run id that
 * names no run of this engine is kept as null.
 */
export async function recordAsk(
  sql: postgres.Sql,
  at: Date,
  input: unknown,
): Promise<string | null> {
  const ask = AskInputType(input)
  if (ask instanceof type.errors) return null
  const rows = await sql`INSERT INTO asks
      (id, project, issue, run_id, source, kind, question, options, context, created_at)
    VALUES (${uuidV7()}, ${ask.project}, ${ask.issue},
      (SELECT id FROM runs WHERE id = ${ask.runId}::uuid), ${ask.source}, ${ask.kind},
      ${ask.question}, ${sql.json(ask.options)}, ${ask.context}, ${at})
    ON CONFLICT (source, kind, question) DO NOTHING
    RETURNING id`
  return rows.length > 0 ? rows[0].id : null
}

/**
 * Where the owner answers: the panel's dashboard on `DOMAIN`, over http when `ENV` is `dev`.
 * Without a usable `DOMAIN`, a line that names the place instead.
 */
export function answerLink(env: EnvReader): string {
  const domain = env.get(`DOMAIN`)?.trim()
  const scheme = env.get(`ENV`) === `dev` ? `http` : `https`
  if (domain && /^[\w.-]+(:\d{1,5})?$/.test(domain)) return `${scheme}://${domain}/dashboard`
  return `the panel's dashboard, "Waiting on you"`
}

/** The push for a new decision: the question and where to answer it. */
export function askPush(project: string, question: string, link: string): Push {
  return {
    kind: PushKind.Ask,
    title: `${project}: decision needed`,
    body: `${question}\nAnswer: ${link}`,
  }
}
