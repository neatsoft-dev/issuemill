/**
 * The fallback writer of `engine_usage`, and the writer of `engine_accounts`, the accounts the host
 * has a sign-in for. Every account's reading comes from its runs' `rate_limit_event` (`saveIngest`,
 * docs/engine-queue.md, "Accounts"); while no run of a Claude account in use reported lately, the
 * dispatcher pings that account through its command ({@link PING_ARGS}) and takes the same event
 * from the ping's stream. The tick never does.
 *
 * @module
 */
import type postgres from "postgres"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { liveProjects } from "./store.ts"
import { accountOf, commandArgv, type OfferedAccount, Provider } from "@domain/engine"
import {
  readAccountProviders,
  readProjectAccounts,
  saveOfferedAccounts,
} from "@server/engine-settings/account.ts"
import { readAccountCommands } from "@server/engine-settings/account-command.ts"
import { readEvents } from "@server/engine-runs/stream.ts"
import { saveUsage, type UsageReading } from "@server/engine-runs/usage.ts"

/** How often usage is read, as the old engine reads it. */
export const USAGE_READ_EVERY_MS = 6 * 60_000
/** How long one read may take before it is killed. */
export const USAGE_READ_TIMEOUT_MS = 60_000
/** How soon a failed attempt (read or save) is tried again, instead of {@link USAGE_READ_EVERY_MS}. */
export const USAGE_RETRY_MS = 60_000
/** How many retries in a row a failed attempt gets before one {@link USAGE_READ_EVERY_MS} wait. */
export const USAGE_RETRIES = 3

/**
 * The arguments of the ping after the account's command: one cheap turn whose `stream-json`
 * output carries the account's `rate_limit_event`. `claude -p /usage` cannot be the read: with a
 * setup token it prints only the cost summary, since such a token lacks the `user:profile` scope
 * (checked on 2026-12-15 with Claude Code 2.1.346). `--safe-mode` drops CLAUDE.md, skills and MCP,
 * and `--setting-sources ""` stops reading user settings, whose `env` can still load plugins under
 * safe mode: the ping then takes about 1.3 s and 19,000 tokens instead of 4.3 s and 39,000. Never
 * `--bare`: it ignores OAuth tokens, so a `claude-as` sign-in would break.
 */
export const PING_ARGS = [
  `-p`,
  `Reply with OK.`,
  `--model`,
  `haiku`,
  `--output-format`,
  `stream-json`,
  `--verbose`,
  `--no-session-persistence`,
  `--max-turns`,
  `1`,
  `--safe-mode`,
  `--setting-sources`,
  ``,
]

/** A Claude account the refresher reads, with its command split into words; `null` is none. */
export interface UsageAccount {
  account: string
  command: string[] | null
}

/**
 * Runs `argv` as `account`. With a command the child signs itself in; without one the host hands
 * it the account's token. Rejects when there is no sign-in to hand over.
 */
export type AccountExec = (
  account: UsageAccount,
  argv: string[],
  options: { signal: AbortSignal },
) => Promise<RunCommandResult>

/** An account's reading, or why the ping gave none, worded for the dispatcher's log. */
export type UsageRead = { success: true; output: UsageReading } | { success: false; error: string }

/**
 * Pings `account` through its command, plain `claude` without one, and reads its weekly usage
 * (and its session, when the event has that window) from the stream's last `rate_limit_event`. A
 * weekly window in the stream counts whatever the exit code, since at the weekly limit the CLI may
 * exit 1 with the reading printed. A failure says which it was: the timeout fired, the command
 * exited non-zero with no weekly window (with its last stderr line), or the stream had none.
 */
export async function readAccountUsage(
  run: AccountExec,
  account: UsageAccount,
): Promise<UsageRead> {
  const command = account.command ?? [`claude`]
  const name = command.join(` `)
  const signal = AbortSignal.timeout(USAGE_READ_TIMEOUT_MS)
  const result = await run(account, [...command, ...PING_ARGS], { signal })
  if (signal.aborted) {
    return { success: false, error: `${name} timed out after ${USAGE_READ_TIMEOUT_MS / 1000} s` }
  }
  const limits = readEvents(result.stdout.split(`\n`)).limits
  if (limits?.weekly) return { success: true, output: limits }
  if (!result.success) {
    const line = result.stderr.split(`\n`).map((text) => text.trim()).filter(Boolean).at(-1)
    const tail = line ? `: ${line.slice(0, 200)}` : ``
    return { success: false, error: `${name} failed with exit code ${result.code}${tail}` }
  }
  return { success: false, error: `${name} printed no weekly usage` }
}

/** What the refresher needs from the database. */
export interface UsageStore {
  /** The Claude accounts of the live projects, each once with its command, in name order. */
  accounts(): Promise<UsageAccount[]>
  /** When `account`'s stored reading was taken, by a run or here, or `null`. */
  readAt(account: string): Promise<Date | null>
  /** Stores `reading` as `account`'s (`saveUsage`, which keeps a window the reading lacks). */
  save(account: string, reading: UsageReading, readAt: Date): Promise<void>
}

/** The {@link UsageStore} on `sql`. */
export function usageStore(sql: postgres.Sql): UsageStore {
  return {
    accounts: async () => {
      const [live, accounts, providers, commands] = await Promise.all([
        liveProjects(sql),
        readProjectAccounts(sql),
        readAccountProviders(sql),
        readAccountCommands(sql),
      ])
      const used = new Set([...live].map((project) => accountOf(accounts, project)))
      // Only accounts signed in to Claude Code: another agent's usage comes from its own files.
      return [...used].filter((account) => account !== null)
        .filter((account) => providers.get(account) === Provider.Claude).sort()
        .map((account) => {
          const command = commands.get(account)
          return { account, command: command === undefined ? null : commandArgv(command) }
        })
    },
    readAt: async (account) => {
      const [row] = await sql<{ read_at: Date }[]>`
        SELECT read_at FROM engine_usage WHERE account = ${account}`
      return row?.read_at ?? null
    },
    save: (account, reading, readAt) => saveUsage(sql, account, reading, readAt),
  }
}

/** What {@link usageRefresher} runs on. */
export interface UsageRefresherDeps {
  run: AccountExec
  store: UsageStore
  now(): Date
}

/**
 * A function to call on every poll. For each Claude account a live project runs on with no reading
 * younger than {@link USAGE_READ_EVERY_MS} (a run's or this one's), it pings the account
 * ({@link readAccountUsage}) and stores the reading; the accounts are pinged at once. Per account,
 * the next attempt waits {@link USAGE_READ_EVERY_MS} after a success, {@link USAGE_RETRY_MS} after a
 * failed read or save, and {@link USAGE_READ_EVERY_MS} once after every {@link USAGE_RETRIES}
 * retries in a row failed, then the retries start again; a success resets that count. A time ahead
 * of the clock counts as old. Rejects when the database fails, or after every ping ended when any
 * failed, naming each failed account and its reason; that account keeps its old reading, which
 * goes stale and holds no project: `accountStop` in stops.ts checks only the sign-in and a
 * refusal hold.
 */
export function usageRefresher(deps: UsageRefresherDeps): () => Promise<void> {
  const attempts = new Map<string, { at: Date; failures: number }>()
  const recent = (at: Date, ms: number) => {
    const age = deps.now().getTime() - at.getTime()
    return age >= 0 && age < ms
  }
  const due = async ({ account }: UsageAccount) => {
    const last = attempts.get(account)
    if (last) {
      const wait = last.failures % (USAGE_RETRIES + 1) === 0 ? USAGE_READ_EVERY_MS : USAGE_RETRY_MS
      if (recent(last.at, wait)) return false
    }
    const readAt = await deps.store.readAt(account)
    return !(readAt && recent(readAt, USAGE_READ_EVERY_MS))
  }
  const refresh = async (account: UsageAccount) => {
    // Counted as failed until the save is done, so a throw anywhere below counts.
    const at = deps.now()
    attempts.set(account.account, {
      at,
      failures: (attempts.get(account.account)?.failures ?? 0) + 1,
    })
    try {
      const read = await readAccountUsage(deps.run, account)
      if (!read.success) throw new Error(read.error)
      await deps.store.save(account.account, read.output, deps.now())
      attempts.set(account.account, { at, failures: 0 })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`${account.account}: ${reason}`)
    }
  }
  return async () => {
    const accounts: UsageAccount[] = []
    for (const account of await deps.store.accounts()) {
      if (await due(account)) accounts.push(account)
    }
    const results = await Promise.allSettled(accounts.map(refresh))
    const reasons = results.flatMap((result) =>
      result.status === `rejected` ? [(result.reason as Error).message] : []
    )
    if (reasons.length > 0) throw new Error(reasons.join(`; `))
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

/** What {@link usagePoll} runs on. */
export interface UsagePollDeps {
  /** Records the accounts on offer ({@link accountsRecorder}). */
  record(): Promise<void>
  /** Reads and saves the usage ({@link usageRefresher}). */
  refresh(): Promise<void>
  log(line: string): void
}

/**
 * The dispatcher's usage work for one poll: record the accounts on offer, then refresh the usage.
 * A failed recording is logged and the refresh runs all the same, so a database or host fault
 * there never leaves a usage stop on a stale reading; a failed refresh rejects, for the
 * dispatcher to log.
 */
export function usagePoll(deps: UsagePollDeps): () => Promise<void> {
  return async () => {
    try {
      await deps.record()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      deps.log(`dispatcher: accounts not recorded: ${reason}`)
    }
    await deps.refresh()
  }
}

/** The `save` of {@link accountsRecorder} on `sql`. */
export const saveAccounts = (sql: postgres.Sql) => async (accounts: OfferedAccount[], at: Date) => {
  await saveOfferedAccounts(sql, accounts, at)
}
