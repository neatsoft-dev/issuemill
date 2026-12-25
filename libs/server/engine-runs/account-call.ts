/**
 * Whether a run's call to an account's command line is refused because the owner paused the
 * account (docs/engine-pause.md, "Pause one account"). The `codex`, `agy` and `claude-as` of
 * `infra/bin` ask through `infra/scripts/engine-account-call.ts` at each call, so an account
 * paused during a run is refused too.
 *
 * @module
 */
import type postgres from "postgres"
import { AccountName, pauseHold, Provider } from "@domain/engine"
import { readAccountPauses, readGroupAccountPauses } from "@server/engine-settings/account-pause.ts"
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
 * account is judged by that account; a bare `codex` or `agy` by every account of its agent in the
 * group of the run's account. A run or a pause that cannot be read refuses.
 */
export async function refusedAccountCall(
  sql: postgres.Sql,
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
    let account = named
    let pause = named === null ? undefined : (await readAccountPauses(sql, now)).get(named)
    if (named === null) {
      const provider = command === `agy` ? Provider.Antigravity : Provider.Codex
      const found = (await readGroupAccountPauses(sql, run.account, now))
        .find((entry) => entry.provider === provider)
      account = found?.account ?? null
      pause = found
    }
    if (!pause || account === null) return null
    const until = pause.until?.toISOString() ?? null
    return `${command}: ${pauseHold(account, pause.reason, until)}`.replace(/\s+/g, ` `)
  } catch {
    return cannotTell(command)
  }
}
