/**
 * The writer of `engine_usage`, the reading a pass holds the live projects of {@link USAGE_ACCOUNT}
 * on (docs/engine-queue.md, "What it reads"), and of `engine_accounts`, the accounts the host has
 * a sign-in for. The dispatcher runs `claude -p /usage` on its polls through the host's default
 * login, with no token; the tick never does.
 *
 * @module
 */
import type postgres from "postgres"
import type { Exec } from "./github.ts"
import type { Usage } from "./mirror.ts"
import { liveProjects } from "./store.ts"
import { accountOf, USAGE_ACCOUNT } from "@domain/engine"
import { readProjectAccounts, saveOfferedAccounts } from "@server/engine-settings/account.ts"

/** How often usage is read, as the old engine reads it. */
export const USAGE_READ_EVERY_MS = 6 * 60_000
/** How long one read may take before it is killed. */
export const USAGE_READ_TIMEOUT_MS = 60_000

const USAGE_COMMAND = [`claude`, `-p`, `/usage`, `--no-session-persistence`]
const SESSION_LINE = /^Current session: (\d{1,3})% used/m
const SESSION_START = /^Current session/m
const WEEKLY_LINE = /^Current week \(all models\): (\d{1,3})% used/m

/** The warning a reading without a session line logs. */
export const NO_SESSION_LINE =
  `dispatcher: claude -p /usage printed no session line; session usage reads 0 and the session stop is off`

/**
 * The usage in the output of `claude -p /usage`, or `null` without the weekly line or with a line
 * starting `Current session` it cannot read. Claude Code 2.1.331 prints no session line, even while
 * sessions run, so a missing one reads as session 0, which means "not known": the session stop is
 * off until the line comes back, and only the weekly stop guards the engine.
 */
export function parseUsage(text: string): Usage | null {
  const weekly = WEEKLY_LINE.exec(text)
  if (!weekly) return null
  const session = SESSION_LINE.exec(text)
  if (!session && SESSION_START.test(text)) return null
  return { session: session ? Number(session[1]) : 0, weekly: Number(weekly[1]) }
}

/**
 * What `claude -p /usage` printed on 2026-11-27 with an account's setup token
 * (`claude setup-token`, as `claude-as <profile> --setup` stores it) in `CLAUDE_CODE_OAUTH_TOKEN`:
 * the cost summary and no limits, because such a token lacks the `user:profile` scope the usage
 * read needs. Stderr is left out.
 */
export const TOKEN_USAGE_OUTPUT = `Estimated cost:        $0.0000
Total duration (API):  0s
Total duration (wall): 5s
Total code changes:    0 lines added, 0 lines removed
Usage:                 0 input, 0 output, 0 cache read, 0 cache write
`

/**
 * The line logged once per process for a live project's `account` other than
 * {@link USAGE_ACCOUNT}: its usage is never read, since its setup token prints
 * {@link TOKEN_USAGE_OUTPUT}, and its projects start without a usage check.
 */
export const usageNotRead = (account: string) =>
  `dispatcher: usage of ${account} is not read: its setup token prints no limits, so its projects start without a usage check`

/**
 * Reads usage through `run` with the host's default login, so `run` adds no token to the child's
 * environment; `null` when the command fails or prints no usage. A reading without a session line
 * calls `warn` with {@link NO_SESSION_LINE}.
 */
export async function readUsage(
  run: Exec,
  warn: (text: string) => void = () => {},
): Promise<Usage | null> {
  const result = await run(USAGE_COMMAND, { signal: AbortSignal.timeout(USAGE_READ_TIMEOUT_MS) })
  if (!result.success) return null
  const usage = parseUsage(result.stdout)
  if (usage && !SESSION_START.test(result.stdout)) warn(NO_SESSION_LINE)
  return usage
}

/** What the refresher needs from the database. */
export interface UsageStore {
  /** The accounts of the live projects, each once; none while every project is shadow. */
  accounts(): Promise<string[]>
  /** When the stored reading of {@link USAGE_ACCOUNT} was taken, or `null` without one. */
  readAt(): Promise<Date | null>
  /** Stores `usage` as the one reading of {@link USAGE_ACCOUNT}. */
  save(usage: Usage, readAt: Date): Promise<void>
}

/** The {@link UsageStore} on `sql`. */
export function usageStore(sql: postgres.Sql): UsageStore {
  return {
    accounts: async () => {
      const [live, accounts] = await Promise.all([liveProjects(sql), readProjectAccounts(sql)])
      return [...new Set([...live].map((project) => accountOf(accounts, project)))].sort()
    },
    readAt: async () => {
      const [row] = await sql<{ read_at: Date }[]>`
        SELECT read_at FROM engine_usage WHERE account = ${USAGE_ACCOUNT}`
      return row?.read_at ?? null
    },
    save: async ({ session, weekly }, readAt) => {
      await sql`
        INSERT INTO engine_usage (account, session, weekly, read_at)
        VALUES (${USAGE_ACCOUNT}, ${session}, ${weekly}, ${readAt})
        ON CONFLICT (account) DO UPDATE
          SET session = excluded.session, weekly = excluded.weekly, read_at = excluded.read_at`
    },
  }
}

/** What {@link usageRefresher} runs on. */
export interface UsageRefresherDeps {
  /** Runs the read with the host's default login: no account's token in the child's environment. */
  run: Exec
  store: UsageStore
  now(): Date
  /** Takes the warning of a reading without a session line, and each {@link usageNotRead} line. */
  log(text: string): void
}

/**
 * A function to call on every poll. While a live project runs on {@link USAGE_ACCOUNT}, it reads
 * that account's usage through the default login and stores the reading, at most once per
 * {@link USAGE_READ_EVERY_MS}: the last attempt is remembered, failed ones too, and a stored reading
 * younger than that spares a restarted process the call. A time ahead of the clock counts as old.
 * Rejects when the read or the database fails, and then stores nothing new; a failed reading holds
 * that account's projects (`accountStop` in stops.ts). Any other account of a live project is never
 * read: its setup token prints only the cost summary ({@link TOKEN_USAGE_OUTPUT}). Each such
 * account logs {@link usageNotRead} once per process and holds nothing.
 */
export function usageRefresher(deps: UsageRefresherDeps): () => Promise<void> {
  let lastAttempt: Date | null = null
  const logged = new Set<string>()
  const recent = (at: Date) => {
    const age = deps.now().getTime() - at.getTime()
    return age >= 0 && age < USAGE_READ_EVERY_MS
  }
  return async () => {
    if (lastAttempt && recent(lastAttempt)) return
    const accounts = await deps.store.accounts()
    for (const account of accounts) {
      if (account === USAGE_ACCOUNT || logged.has(account)) continue
      logged.add(account)
      deps.log(usageNotRead(account))
    }
    if (!accounts.includes(USAGE_ACCOUNT)) return
    const readAt = await deps.store.readAt()
    if (readAt && recent(readAt)) return
    lastAttempt = deps.now()
    const usage = await readUsage(deps.run, deps.log)
    if (!usage) throw new Error(`claude -p /usage failed or printed no usage`)
    await deps.store.save(usage, deps.now())
  }
}

/** What {@link accountsRecorder} runs on. */
export interface AccountsRecorderDeps {
  /** The accounts with a non-empty token file on the host now, by name. */
  signedIn(): Promise<string[]>
  /** Replaces `engine_accounts` with `accounts`. */
  save(accounts: string[], at: Date): Promise<void>
  now(): Date
}

/**
 * A function to call on every poll: looks which accounts the host has a sign-in for and records the
 * set when it differs from the one this process last recorded, so the pages offer only those and a
 * removed token file shows on its projects within a poll. Rejects when the host or the database
 * fails, and then tries again on the next poll.
 */
export function accountsRecorder(deps: AccountsRecorderDeps): () => Promise<void> {
  let last: string | null = null
  return async () => {
    const accounts = await deps.signedIn()
    const key = accounts.join(`\n`)
    if (key === last) return
    await deps.save(accounts, deps.now())
    last = key
  }
}

/** The `save` of {@link accountsRecorder} on `sql`. */
export const saveAccounts = (sql: postgres.Sql) => async (accounts: string[], at: Date) => {
  await saveOfferedAccounts(sql, accounts, at)
}
