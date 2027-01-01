/**
 * Remembers the usage limit a run's own `codex` call met, such as a lead's review: the call goes
 * straight to Codex, whose session file keeps its answer. The engine reads it at each later `codex`
 * call inside a run (`infra/scripts/engine-account-call.ts`) and when a lead starts, and holds the
 * account until the reset (docs/engine-runs.md, "A refusal at the usage limit"). Remembering only
 * saves a refused call, so nothing here refuses or fails one: a failure is a warning.
 *
 * @module
 */
import type postgres from "postgres"
import { type } from "arktype"
import { LIMIT_HOLD_MS, Provider, WEEKLY_FULL } from "@domain/engine"
import type { AccountCall } from "./account-call.ts"
import type { AccountFilesPort } from "./account-token.ts"
import { codexHome, SESSION_TAIL_BYTES, sessionDays } from "./codex.ts"
import { holdAccount } from "./limit-refusal.ts"
import { parse } from "./lines.ts"

/** How many of the newest session files are read for the last finished turn. */
const MAX_FILES = 20

const TaskComplete = type({
  type: `'event_msg'`,
  payload: {
    type: `'task_complete'`,
    // Unix seconds, before the year 5100: a Date can hold it.
    completed_at: `0 < number < 100000000000`,
    "error?": `unknown`,
  },
})

const LimitError = type({
  codex_error_info: `'usage_limit_exceeded'`,
  "message?": `string`,
})

const MONTHS = [`Jan`, `Feb`, `Mar`, `Apr`, `May`, `Jun`, `Jul`, `Aug`, `Sep`, `Oct`, `Nov`, `Dec`]

/** Codex's `try again at 4:59 AM.`, with `Dec 27th, 2026 ` before the time for another day. */
const RESET_TEXT =
  /try again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP])M\./

/**
 * The reset `message` names, in the host's local time as Codex prints it, or `null` when it names
 * none or an impossible one. A time alone is on the day of `refusedAt`.
 */
function resetAt(message: string, refusedAt: Date): Date | null {
  const match = RESET_TEXT.exec(message)
  if (!match) return null
  const [, monthName, dayText, yearText, hourText, minuteText, half] = match
  const hour = Number(hourText)
  const minute = Number(minuteText)
  if (hour < 1 || hour > 12 || minute > 59) return null
  const month = monthName ? MONTHS.indexOf(monthName) : refusedAt.getMonth()
  const day = dayText ? Number(dayText) : refusedAt.getDate()
  const year = yearText ? Number(yearText) : refusedAt.getFullYear()
  const reset = new Date(year, month, day, hour % 12 + (half === `P` ? 12 : 0), minute)
  return reset.getMonth() === month && reset.getDate() === day ? reset : null
}

/** The last finished turn in the last {@link SESSION_TAIL_BYTES} of `path`, or `null`. */
async function lastTurn(files: AccountFilesPort, path: string) {
  const size = await files.size(path)
  if (!size) return null
  const from = Math.max(0, size - SESSION_TAIL_BYTES)
  const bytes = await files.readFrom(path, from, SESSION_TAIL_BYTES)
  if (!bytes) return null
  for (const line of new TextDecoder().decode(bytes).split(`\n`).reverse()) {
    if (!line.includes(`"task_complete"`)) continue
    const event = TaskComplete(parse(line))
    if (!(event instanceof type.errors)) return event.payload
  }
  return null
}

/**
 * The refusal at the usage limit that the newest finished session under `codexHomeDir` ended in, or
 * `null`. Of the {@link MAX_FILES} newest session files, the first one whose last finished turn
 * succeeded or met the limit decides; a running session or another error says nothing.
 */
export async function readSessionRefusal(
  files: AccountFilesPort,
  codexHomeDir: string,
): Promise<{ resetsAt: Date | null; refusedAt: Date } | null> {
  let left = MAX_FILES
  for (const dir of await sessionDays(files, codexHomeDir)) {
    // A rollout's name starts with its time, so the last by name is the newest.
    const names = (await files.list(dir)).filter((name) => /^rollout-.*\.jsonl$/.test(name))
    for (const name of names.sort().reverse()) {
      if (left-- === 0) return null
      const turn = await lastTurn(files, `${dir}/${name}`)
      if (!turn) continue
      if (turn.error === undefined || turn.error === null) return null
      const error = LimitError(turn.error)
      if (error instanceof type.errors) continue
      const refusedAt = new Date(turn.completed_at * 1000)
      return { resetsAt: resetAt(error.message ?? ``, refusedAt), refusedAt }
    }
  }
  return null
}

/**
 * Holds `account` when the newest finished session under `codexHomeDir` met its usage limit,
 * for run `runId`. Reads nothing while a limit already holds it. A refusal naming no reset holds
 * for {@link LIMIT_HOLD_MS} from when it was refused, whatever `now` or a usage reading says: it
 * stays the newest session while calls are refused, so it would else renew its own hold.
 */
export async function recordCodexRefusal(
  sql: postgres.Sql,
  files: AccountFilesPort,
  codexHomeDir: string,
  account: string,
  runId: string,
  now: Date,
): Promise<void> {
  const [held] = await sql`
    SELECT 1 FROM engine_account_holds
    WHERE account = ${account} AND until > ${now} AND failures_wait_ms IS NULL AND NOT sign_in`
  if (held) return
  const refusal = await readSessionRefusal(files, codexHomeDir)
  if (!refusal) return
  if (refusal.resetsAt && refusal.resetsAt > now) {
    // The recheck saves the refill when it lifts the hold. Allow the same rounding as holdRefilled.
    const [refilled] = await sql`
      SELECT 1 FROM engine_usage
      WHERE account = ${account} AND weekly_read_at > ${refusal.refusedAt} AND weekly < ${WEEKLY_FULL}
        AND weekly_resets_at > ${refusal.resetsAt}::timestamptz + interval '2 minutes'
        AND (session_resets_at IS NULL OR session_resets_at NOT BETWEEN
          ${refusal.resetsAt}::timestamptz - interval '2 minutes' AND
          ${refusal.resetsAt}::timestamptz + interval '2 minutes')`
    if (refilled) return
  }
  const resetsAt = refusal.resetsAt ?? new Date(refusal.refusedAt.getTime() + LIMIT_HOLD_MS)
  // `holdAccount` holds nothing for a reset already past.
  await holdAccount(sql, account, { resetsAt, weeklyReset: null, signIn: false }, runId, now)
}

/** The Codex accounts in the group of `own`; the accounts of no group count as one group. */
async function groupCodexAccounts(sql: postgres.Sql, own: string): Promise<string[]> {
  const rows = await sql<{ account: string }[]>`
    SELECT e.account FROM engine_accounts e
      LEFT JOIN account_groups a ON a.account = e.account
     WHERE e.provider = ${Provider.Codex} AND a.group_id IS NOT DISTINCT FROM
       (SELECT group_id FROM account_groups WHERE account = ${own})
     ORDER BY e.account`
  return rows.map((row) => row.account)
}

/** Runs `work`, and turns its failure into a warning. */
async function orWarn(warn: (line: string) => void, work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch (error) {
    warn(`codex: cannot remember a usage limit: ${(error as Error).message}`)
  }
}

/**
 * After the group check: records the refusal in the sign-in folder the call
 * would use. Its `CODEX_HOME` names the account; a bare call uses `~/.codex`, which counts as the
 * run's group's Codex account only when the group has exactly one. Any other folder, and any other
 * command, reads nothing.
 */
export async function rememberCallRefusal(
  sql: postgres.Sql,
  files: AccountFilesPort,
  call: AccountCall,
  own: string,
  account: string | null,
  now: Date,
): Promise<void> {
  const { command, codexHome: named, home, runId } = call
  if (command !== `codex` || !home) return
  const warn = (line: string) => files.warn?.(line)
  await orWarn(warn, async () => {
    if (!named) {
      const accounts = await groupCodexAccounts(sql, own)
      account = accounts.length === 1 ? accounts[0] : null
    }
    if (account === null) return
    const dir = named ? codexHome(home, account) : `${home}/.codex`
    await recordCodexRefusal(sql, files, dir, account, runId, now)
  })
}

/**
 * Before a lead's brief is written: records the refusals in the folders its calls could use, each
 * Codex account's own of its group, and `~/.codex` when the group has exactly one.
 */
export async function rememberLeadRefusals(
  sql: postgres.Sql,
  files: AccountFilesPort,
  lead: { home: string | undefined; own: string; runId: string; now: Date },
  warn: (line: string) => void,
): Promise<void> {
  const { home, own, runId, now } = lead
  if (!home) return
  await orWarn(warn, async () => {
    const accounts = await groupCodexAccounts(sql, own)
    const folders = accounts.map((account) => [codexHome(home, account), account])
    if (accounts.length === 1) folders.push([`${home}/.codex`, accounts[0]])
    for (const [dir, account] of folders) {
      await orWarn(warn, () => recordCodexRefusal(sql, files, dir, account, runId, now))
    }
  })
}
