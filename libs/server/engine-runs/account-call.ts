/**
 * Whether a run's call names an account outside its group, the owner paused the
 * account (docs/engine-pause.md, "Pause one account") or a usage limit holds it
 * (docs/engine-runs.md, "A refusal at the usage limit"). The `codex`, `agy` and `claude-as` of
 * `infra/bin` ask through `infra/scripts/engine-account-call.ts` at each call, so an account
 * paused or spent during a run is refused too.
 *
 * @module
 */
import type postgres from "postgres"
import { AccountName, groupPauseStop, limitHold, pauseHold, Provider } from "@domain/engine"
import { readAccountPauses, readGroupAccountPauses } from "@server/engine-settings/account-pause.ts"
import { readAccountGroupPause } from "@server/engine-settings/group-pause.ts"
import type { AccountFilesPort } from "./account-token.ts"
import { rememberCallRefusal } from "./codex-refusal.ts"
import { readSpentAccounts } from "./limit-refusal.ts"
import { getRun } from "./store.ts"

/** One call of `codex`, `agy` or `claude-as` inside a run. */
export interface AccountCall {
  command: string
  /** The call's first argument: the account `claude-as` is to sign in as. */
  argument?: string
  codexHome?: string
  home?: string
  /** `AGENT_RUN_ID`, as the call's environment has it. */
  runId: string
}

/** Why a call is refused when its account's pause cannot be read. */
export const cannotTell = (command: string) =>
  `${command}: cannot tell whether the account is paused`

/** The account whose sign-in folder `CODEX_HOME` is, `$HOME/.config/codex-<account>`. */
function codexAccount({ codexHome, home }: AccountCall): string | null {
  const prefix = `${home}/.config/codex-`
  if (!home || !codexHome?.startsWith(prefix)) return null
  const name = codexHome.slice(prefix.length).replace(/\/+$/, ``)
  return AccountName.allows(name) ? name : null
}

/**
 * Why `call` is refused at `now`, on one line, or `null` when it may go on. A call that names its
 * account must belong to the run's group before we read its session or check its holds.
 * A bare `codex` or `agy` is judged by every account of its agent in the
 * group of the run's account. A pause wins over a usage-limit hold, and the run's own account is
 * never refused for a hold ({@link readSpentAccounts}). A run, a pause or a hold that cannot be
 * read refuses.
 */
export async function refusedAccountCall(
  sql: postgres.Sql,
  files: AccountFilesPort,
  call: AccountCall,
  now: Date,
): Promise<string | null> {
  const { command } = call
  let named: string | null = null
  if (command === `claude-as`) {
    // `claude-as` reports a missing or invalid name itself.
    if (!AccountName.allows(call.argument)) return null
    named = call.argument as string
  } else if (command === `codex`) named = codexAccount(call)
  try {
    const run = await getRun(sql, call.runId)
    if (!run?.account) return cannotTell(command)
    if (named !== null) {
      // Explicit members may have no sign-in. Unassigned accounts share one group, but
      // an arbitrary name with no row in either table is not an unassigned account.
      const rows = await sql<{ account: string }[]>`
        SELECT account FROM engine_accounts FULL JOIN account_groups USING (account)
         WHERE group_id IS NOT DISTINCT FROM
           (SELECT group_id FROM account_groups WHERE account = ${run.account})
        UNION SELECT ${run.account}::text ORDER BY account`
      const allowed = rows.map((row) => row.account)
      if (!allowed.includes(named)) {
        return `${command}: ${named} is outside this run's group. Allowed accounts: ${
          allowed.join(`, `)
        }`
      }
    }
    await rememberCallRefusal(sql, files, call, run.account, named, now)
    const refusal = (why: string) => `${command}: ${why}`.replace(/\s+/g, ` `)
    const groupPaused = await readAccountGroupPause(sql, run.account, now)
    if (groupPaused) {
      return refusal(
        groupPauseStop(
          groupPaused.group.name,
          groupPaused.pause.reason,
          groupPaused.pause.until?.toISOString() ?? null,
        ),
      )
    }
    let account = named
    let pause = named === null ? undefined : (await readAccountPauses(sql, now)).get(named)
    const provider = command === `agy` ? Provider.Antigravity : Provider.Codex
    if (named === null) {
      const found = (await readGroupAccountPauses(sql, run.account, now))
        .find((entry) => entry.provider === provider)
      account = found?.account ?? null
      pause = found
    }
    if (pause && account !== null) {
      return refusal(pauseHold(account, pause.reason, pause.until?.toISOString() ?? null))
    }
    const spent = (await readSpentAccounts(sql, run.account, now, named))
      .find((entry) => named !== null || entry.provider === provider)
    return spent ? refusal(limitHold(spent.account, spent.until.toISOString())) : null
  } catch {
    return cannotTell(command)
  }
}
