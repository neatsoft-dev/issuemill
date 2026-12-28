/**
 * The command the usage ping runs as each Claude Code account (docs/queue-dispatch.md, "Accounts"),
 * such as `claude-as personal`: stored in `account_commands` and set only from `engine:settings`
 * on the host, since it names a program the dispatcher runs. Runs do not use it. An account
 * without a row uses the same named launcher for a subscription.
 *
 * @module
 */
import type postgres from "postgres"
import { ACCOUNT_COMMAND_SET_EVENT } from "@domain/engine"
import type { ProjectActor } from "./add-project.ts"
import { ACCOUNT_ENTITY } from "./groups.ts"

/** What a set answers: the account's command now and the one before, `null` for none. */
export interface AccountCommandChange {
  account: string
  command: string | null
  previous: string | null
}

/** Every account's command, by account. */
export async function readAccountCommands(sql: postgres.Sql): Promise<Map<string, string>> {
  const rows = await sql<{ account: string; command: string }[]>`
    SELECT account, command FROM account_commands ORDER BY account`
  return new Map(rows.map((row) => [row.account, row.command]))
}

/**
 * Sets `account`'s command to `value`, or clears it with `null`, in one transaction with its
 * `account.command_set` audit row (`{ account, old, new }`). The same value writes nothing, so a
 * set sent twice logs once. `account` must be an `AccountName` and `value` an `AccountCommand`.
 */
export async function setAccountCommand(
  sql: postgres.Sql,
  account: string,
  value: string | null,
  actor: ProjectActor,
): Promise<AccountCommandChange> {
  return await sql.begin(async (tx) => {
    const db = tx as unknown as postgres.Sql
    const [row] = await db<{ command: string }[]>`
      SELECT command FROM account_commands WHERE account = ${account} FOR UPDATE`
    const previous = row?.command ?? null
    const change = { account, command: value, previous }
    if (value === previous) return change
    if (value === null) await db`DELETE FROM account_commands WHERE account = ${account}`
    else {
      await db`
        INSERT INTO account_commands (account, command, updated_by)
        VALUES (${account}, ${value}, ${actor.userId})
        ON CONFLICT (account) DO UPDATE
          SET command = EXCLUDED.command, updated_by = EXCLUDED.updated_by, updated_at = now()`
    }
    await db`
      INSERT INTO audit_events (event_kind, actor_user_id, request_id, entity_type, details)
      VALUES (
        ${ACCOUNT_COMMAND_SET_EVENT}, ${actor.userId}, ${actor.requestId}, ${ACCOUNT_ENTITY},
        ${db.json({ account, old: previous, new: value })}
      )`
    return change
  }) as AccountCommandChange
}
