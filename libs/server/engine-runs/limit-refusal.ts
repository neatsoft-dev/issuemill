/**
 * A run its agent's provider (Anthropic, OpenAI or Google) refused at its account's usage limit
 * (spy4x/ringmaster#365): read from the end of its `events.jsonl`, and of its stderr for an agent
 * that writes the refusal there, it ends `limited` instead of failed, costs its item no attempt,
 * does not count toward its account's failure hold, and holds only its account until the reset
 * (docs/engine-runs.md, "A refusal at the usage limit"). Each agent reads its own refusal
 * (`Agent.readRefusal`); this module holds Claude Code's reader.
 *
 * Claude Code says so twice in its `stream-json` output: a `rate_limit_event` whose
 * `rate_limit_info.status` is `rejected`, with the window's `resetsAt` in Unix seconds, and a
 * `result` event with `is_error` whose text reads "You've hit your … limit". Real refusals recorded
 * on the engine's host read this way; `testing/limit-refusal.ts` is a reconstruction made before
 * any was recorded (its module says from what).
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { LIMIT_HOLD_MS, limitHoldUntil, type Provider } from "@domain/engine"
import type { RunFilesPort } from "./files.ts"
import { parse } from "./lines.ts"

/** What a refusal at the usage limit names. */
export interface LimitRefusal {
  /** The reset of the refused window, or `null` when the output names none. */
  resetsAt: Date | null
  /** The seven-day window's reset, when the output names it. */
  weeklyReset: Date | null
  /** The provider refused the account's sign-in (HTTP 401 or 403), not its usage limit. */
  signIn: boolean
}

/** How many bytes from the end of `events.jsonl` are read for a refusal. */
export const REFUSAL_TAIL_BYTES = 256 * 1024

const seconds = `0 < number < 100000000000`

const Window = type({ "resetsAt?": seconds })

const RateLimitEvent = type({
  type: `'rate_limit_event'`,
  rate_limit_info: {
    status: `string`,
    "resetsAt?": seconds,
    "unifiedWindows?": { "seven_day?": Window },
  },
})

/** An API error that refused the sign-in: Claude Code's result, and the synthetic message before it. */
const AuthError = type({ type: `'result'`, is_error: `true`, api_error_status: `401 | 403` }).or({
  type: `'assistant'`,
  is_api_error_message: `true`,
  api_error_status: `401 | 403`,
})

const Assistant = type({ type: `'assistant'` })

const ErrorResult = type({ type: `'result'`, is_error: `true`, result: `string` })

/** The words Claude Code uses when the limit refused a request, in its current and older forms. */
const LIMIT_TEXT = /hit your (?:[\w-]+ )?limit|usage limit reached/i

const fromSeconds = (value: number | undefined): Date | null =>
  value === undefined ? null : new Date(value * 1000)

/**
 * The refusal `lines` show, or `null`: the last `rejected` `rate_limit_event` or the last error
 * result in the limit's words decides that there was one. Its reset is the rejected event's, or
 * `null` without one; the weekly reset is the newest any `rate_limit_event` of the lines named. A
 * rejected event followed by a later allowed one is no refusal: the run went on. A line that is an
 * API error with status 401 or 403 is a sign-in refusal (`signIn`, no reset), which a later
 * `rate_limit_event` or error result in the limit's words replaces and a later normal assistant
 * message ends.
 */
export function readRefusal(lines: readonly string[]): LimitRefusal | null {
  let refused = false
  let resetsAt: Date | null = null
  let weeklyReset: Date | null = null
  let signIn = false
  for (const line of lines) {
    if (!line.trim()) continue
    const value = parse(line)
    const event = RateLimitEvent(value)
    if (!(event instanceof type.errors)) {
      const info = event.rate_limit_info
      weeklyReset = fromSeconds(info.unifiedWindows?.seven_day?.resetsAt) ?? weeklyReset
      refused = info.status === `rejected`
      signIn = false
      resetsAt = refused ? fromSeconds(info.resetsAt) : null
      continue
    }
    if (!(AuthError(value) instanceof type.errors)) {
      refused = true
      signIn = true
      resetsAt = null
      continue
    }
    if (signIn && !(Assistant(value) instanceof type.errors)) {
      refused = false
      signIn = false
      continue
    }
    const result = ErrorResult(value)
    if (result instanceof type.errors || !LIMIT_TEXT.test(result.result)) continue
    refused = true
    signIn = false
  }
  return refused ? { resetsAt, weeklyReset, signIn } : null
}

/**
 * The refusal at the end of the events file `events` of `size` bytes, or `null`: its last
 * {@link REFUSAL_TAIL_BYTES}, whose first line is dropped when the window cut it. A missing file
 * shows none. `read` is the run's agent's reader (`Agent.readRefusal`), Claude Code's by default.
 * With `stderr`, the run's stderr file, `read` also gets that file's last
 * {@link STDERR_TAIL_LINES} lines out of its last {@link STDERR_MAX_BYTES}, whose first line is
 * dropped when the window cut it.
 */
export async function readRunRefusal(
  files: RunFilesPort,
  events: string,
  size: number,
  read: (lines: readonly string[], stderr?: readonly string[]) => LimitRefusal | null = readRefusal,
  stderr?: string,
): Promise<LimitRefusal | null> {
  const from = Math.max(0, size - REFUSAL_TAIL_BYTES)
  const bytes = await files.readFrom(events, from, REFUSAL_TAIL_BYTES)
  if (!bytes) return null
  const all = new TextDecoder().decode(bytes).split(`\n`)
  const lines = from === 0 ? all : all.slice(1)
  if (stderr === undefined) return read(lines)
  const start = Math.max(0, (await files.size(stderr) ?? 0) - STDERR_MAX_BYTES)
  const errors = await files.readFrom(stderr, start, STDERR_MAX_BYTES)
  const errorLines = errors ? new TextDecoder().decode(errors).split(`\n`) : []
  const tail = (start === 0 ? errorLines : errorLines.slice(1)).slice(-STDERR_TAIL_LINES)
  return read(lines, tail)
}

/** How much of a run's stderr file a refusal reader may get; an agent writes little there. */
export const STDERR_MAX_BYTES = 1024 * 1024

/** How many of the stderr file's last lines a refusal reader gets. */
export const STDERR_TAIL_LINES = 200

/** An account a usage limit holds until `until`, and its agent, `null` when it has no sign-in. */
export interface SpentAccount {
  account: string
  provider: Provider | null
  until: Date
}

/**
 * The usage-limit holds in force at `now`, by account: of the account `named`, in whatever group,
 * or without one of the accounts in `own`'s group, where the accounts of no group count as one
 * group. Holds after failed leads or a refused sign-in are left out. So is `own`, the account of
 * the asking run: the engine's own start of a run goes through the same check, and a run on a held
 * account has to meet the provider's answer and end `limited`, not `failed`.
 */
export async function readSpentAccounts(
  sql: postgres.Sql,
  own: string,
  now: Date,
  named: string | null = null,
): Promise<SpentAccount[]> {
  const asked = named === null
    ? sql`a.group_id IS NOT DISTINCT FROM
        (SELECT group_id FROM account_groups WHERE account = ${own})`
    : sql`h.account = ${named}`
  const rows = await sql<SpentAccount[]>`
    SELECT h.account, e.provider, h.until FROM engine_account_holds h
      LEFT JOIN engine_accounts e ON e.account = h.account
      LEFT JOIN account_groups a ON a.account = h.account
     WHERE h.failures_wait_ms IS NULL AND NOT h.sign_in AND h.until > ${now}
       AND h.account <> ${own} AND ${asked}
     ORDER BY h.account`
  return [...rows]
}

/**
 * Holds `account` after its provider refused run `runId` at its usage limit at `now`, until the time
 * `limitHoldUntil` gives: the reset the refusal names; else the session reset of the account's
 * last usage reading (`engine_usage`) when its weekly window is not full; else the next weekly
 * reset (the reading's, else the one the run's earlier events named); else one hour. A named reset
 * already past holds nothing and answers `null`. One row per account, so a later refusal replaces
 * the earlier one, but never shortens a hold still running; a hold after failed leads
 * (`holdOnTwoFailures`) that ends later stays one, and else becomes this refusal's. Idempotent: the same refusal recorded
 * twice leaves the same row. A sign-in refusal (`signIn`) holds for one hour from `now`, whatever
 * the resets, and marks the row `sign_in`; the next run after the hour retries and costs nothing if
 * refused again. Answers the hold's end.
 */
export async function holdAccount(
  sql: postgres.Sql | postgres.TransactionSql,
  account: string,
  refusal: LimitRefusal,
  runId: string,
  now: Date,
): Promise<Date | null> {
  const [read] = await sql<
    { weekly: number; sessionReset: Date | null; weeklyReset: Date | null }[]
  >`
    SELECT weekly, session_resets_at AS "sessionReset", weekly_resets_at AS "weeklyReset"
    FROM engine_usage WHERE account = ${account}`
  const until = refusal.signIn ? new Date(now.getTime() + LIMIT_HOLD_MS) : limitHoldUntil({
    named: refusal.resetsAt,
    weekly: read?.weekly ?? null,
    sessionReset: read?.sessionReset ?? null,
    weeklyReset: read?.weeklyReset ?? refusal.weeklyReset,
  }, now)
  if (!until) return null
  const [row] = await sql<{ until: Date }[]>`
    INSERT INTO engine_account_holds (account, until, run_id, sign_in)
    VALUES (${account}, ${until}, ${runId}, ${refusal.signIn})
    ON CONFLICT (account) DO UPDATE SET
      until = GREATEST(engine_account_holds.until, EXCLUDED.until),
      failures_wait_ms = CASE WHEN EXCLUDED.until >= engine_account_holds.until THEN NULL
        ELSE engine_account_holds.failures_wait_ms END,
      sign_in = CASE WHEN EXCLUDED.until >= engine_account_holds.until THEN EXCLUDED.sign_in
        ELSE engine_account_holds.sign_in END,
      run_id = EXCLUDED.run_id,
      created_at = now()
    RETURNING until`
  return row.until
}
