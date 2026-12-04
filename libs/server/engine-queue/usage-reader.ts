/**
 * The fallback writer of `engine_usage` for {@link USAGE_ACCOUNT}, and the writer of
 * `engine_accounts`, the accounts the host has a sign-in for. Every account's reading comes from
 * its runs' `rate_limit_event` (`saveIngest`, docs/engine-queue.md, "Accounts"); while no run of
 * {@link USAGE_ACCOUNT} reported lately, the dispatcher reads its weekly usage with
 * `claude -p /usage` through the host's default login, with no token. The tick never does.
 *
 * @module
 */
import type postgres from "postgres"
import type { Exec } from "./github.ts"
import { liveProjects } from "./store.ts"
import { accountOf, type OfferedAccount, USAGE_ACCOUNT } from "@domain/engine"
import { readProjectAccounts, saveOfferedAccounts } from "@server/engine-settings/account.ts"
import { saveUsage } from "@server/engine-runs/usage.ts"

/** How often usage is read, as the old engine reads it. */
export const USAGE_READ_EVERY_MS = 6 * 60_000
/** How long one read may take before it is killed. */
export const USAGE_READ_TIMEOUT_MS = 60_000

const USAGE_COMMAND = [`claude`, `-p`, `/usage`, `--no-session-persistence`]
const WEEKLY_LINE = /^Current week \(all models\): (\d{1,3})% used/m

/**
 * The weekly usage in percent in the output of `claude -p /usage`, or `null` without the line.
 * Its session line is not read: Claude Code 2.1.331 prints none, and the runs report the session.
 */
export function parseWeekly(text: string): number | null {
  const weekly = WEEKLY_LINE.exec(text)
  return weekly ? Number(weekly[1]) : null
}

/**
 * What `claude -p /usage` printed on 2026-11-27 with an account's setup token
 * (`claude setup-token`, as `claude-as <profile> --setup` stores it) in `CLAUDE_CODE_OAUTH_TOKEN`:
 * the cost summary and no limits, because such a token lacks the `user:profile` scope the usage
 * read needs. So only the default login is read this way. Stderr is left out.
 */
export const TOKEN_USAGE_OUTPUT = `Estimated cost:        $0.0000
Total duration (API):  0s
Total duration (wall): 5s
Total code changes:    0 lines added, 0 lines removed
Usage:                 0 input, 0 output, 0 cache read, 0 cache write
`

/**
 * Reads the weekly usage through `run` with the host's default login, so `run` adds no token to
 * the child's environment; `null` when the command fails or prints no weekly line.
 */
export async function readWeekly(run: Exec): Promise<number | null> {
  const result = await run(USAGE_COMMAND, { signal: AbortSignal.timeout(USAGE_READ_TIMEOUT_MS) })
  return result.success ? parseWeekly(result.stdout) : null
}

/** What the refresher needs from the database. */
export interface UsageStore {
  /** The accounts of the live projects, each once; none while every project is shadow. */
  accounts(): Promise<string[]>
  /** When the stored reading of {@link USAGE_ACCOUNT} was taken, by a run or here, or `null`. */
  readAt(): Promise<Date | null>
  /** Stores `weekly` as {@link USAGE_ACCOUNT}'s weekly usage, keeping its session (`saveUsage`). */
  save(weekly: number, readAt: Date): Promise<void>
}

/** The {@link UsageStore} on `sql`. */
export function usageStore(sql: postgres.Sql): UsageStore {
  return {
    accounts: async () => {
      const [live, accounts] = await Promise.all([liveProjects(sql), readProjectAccounts(sql)])
      const used = [...live].map((project) => accountOf(accounts, project))
      return [...new Set(used.filter((account) => account !== null))].sort()
    },
    readAt: async () => {
      const [row] = await sql<{ read_at: Date }[]>`
        SELECT read_at FROM engine_usage WHERE account = ${USAGE_ACCOUNT}`
      return row?.read_at ?? null
    },
    save: (weekly, readAt) =>
      saveUsage(sql, USAGE_ACCOUNT, {
        session: null,
        weekly: { percent: weekly, resetsAt: null },
      }, readAt),
  }
}

/** What {@link usageRefresher} runs on. */
export interface UsageRefresherDeps {
  /** Runs the read with the host's default login: no account's token in the child's environment. */
  run: Exec
  store: UsageStore
  now(): Date
}

/**
 * A function to call on every poll. While a live project runs on {@link USAGE_ACCOUNT} and no
 * reading of it is younger than {@link USAGE_READ_EVERY_MS} (a run's or this one's), it reads that
 * account's weekly usage through the default login and stores it, at most once per
 * {@link USAGE_READ_EVERY_MS}: the last attempt is remembered, failed ones too. A time ahead of the
 * clock counts as old. Rejects when the read or the database fails, and then stores nothing new;
 * the old reading stays and goes stale, which holds no project: `accountStop` in stops.ts checks
 * only the sign-in and a refusal hold. No
 * other account is ever read here: its setup token prints only the cost summary
 * ({@link TOKEN_USAGE_OUTPUT}), so its reading comes from its runs alone.
 */
export function usageRefresher(deps: UsageRefresherDeps): () => Promise<void> {
  let lastAttempt: Date | null = null
  const recent = (at: Date) => {
    const age = deps.now().getTime() - at.getTime()
    return age >= 0 && age < USAGE_READ_EVERY_MS
  }
  return async () => {
    if (lastAttempt && recent(lastAttempt)) return
    if (!(await deps.store.accounts()).includes(USAGE_ACCOUNT)) return
    const readAt = await deps.store.readAt()
    if (readAt && recent(readAt)) return
    lastAttempt = deps.now()
    const weekly = await readWeekly(deps.run)
    if (weekly === null) throw new Error(`claude -p /usage failed or printed no usage`)
    await deps.store.save(weekly, deps.now())
  }
}

/** What {@link accountsRecorder} runs on. */
export interface AccountsRecorderDeps {
  /** The accounts with a sign-in on the host now, under every agent (`offeredAccounts`). */
  signedIn(): Promise<OfferedAccount[]>
  /** Replaces `engine_accounts` with `accounts`. */
  save(accounts: OfferedAccount[], at: Date): Promise<void>
  /** Writes one line to the dispatcher's log. */
  log(line: string): void
  now(): Date
}

/**
 * A function to call on every poll: looks which accounts the host has a sign-in for and records the
 * set when it differs from the one this process last recorded, so the pages offer only those and a
 * removed sign-in shows on its projects within a poll. A name signed in under two agents is offered
 * under neither, since a run could not tell which to start, and logged once each time the set
 * changes. Rejects when the host or the database fails, and then tries again on the next poll.
 */
export function accountsRecorder(deps: AccountsRecorderDeps): () => Promise<void> {
  let last: string | null = null
  return async () => {
    const found = await deps.signedIn()
    const count = new Map<string, number>()
    for (const { account } of found) count.set(account, (count.get(account) ?? 0) + 1)
    const accounts = found.filter(({ account }) => count.get(account) === 1)
    const twice = [...count].filter(([, n]) => n > 1).map(([name]) => name).sort()
    const key = JSON.stringify([accounts, twice])
    if (key === last) return
    if (twice.length > 0) {
      deps.log(`dispatcher: not offered, signed in under two agents: ${twice.join(`, `)}`)
    }
    await deps.save(accounts, deps.now())
    last = key
  }
}

/** The `save` of {@link accountsRecorder} on `sql`. */
export const saveAccounts = (sql: postgres.Sql) => async (accounts: OfferedAccount[], at: Date) => {
  await saveOfferedAccounts(sql, accounts, at)
}
