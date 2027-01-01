/**
 * The Slack app's installs (docs/slack.md): one row per workspace in `slack_installs`, its bot
 * token sealed with `SLACK_TOKEN_KEY` and `slack_installs:<team_id>` as context, so a ciphertext
 * copied onto another row does not open. Nothing here hands the ciphertext or the token to a route
 * answer: `readToken` is only for calling Slack.
 *
 * @module
 */

import type postgres from "postgres"
import type { SecretCipher } from "@spy4x/server/crypto"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { canSteerEngine, type SlackInstallView } from "@domain/identity"
import type { AnswerInput } from "@domain/engine"
import { liveUserRole } from "@server/auth/admin-users.ts"
import { answerInTransaction } from "@server/engine-asks/+lib.ts"
import { readGroupScope } from "@server/engine-settings/groups.ts"

/** What a finished install stores. */
export interface SlackInstallInput {
  /** The person who installed it. */
  userId: number
  teamId: string
  teamName: string | null
  appId: string
  botUserId: string
  installerSlackId: string | null
  /** Granted bot scopes, comma-separated, as Slack sends them. */
  scopes: string
  /** The bot token, `xoxb-…`. Sealed before it is written. */
  token: string
}

/** The installs store; each `remove*` answers whether a row went. */
export interface SlackInstalls {
  /** A verified button press. Only the current installer can answer. */
  answer(press: {
    teamId: string
    appId: string
    channelId: string
    userId: string
    messageTs: string
    input: AnswerInput
    requestId: string | null
  }): Promise<boolean>
  /**
   * Stores an install, replacing the workspace's row when it has one. The channel stays only when
   * the same person installs again.
   */
  save(install: SlackInstallInput): Promise<void>
  /**
   * The sealed token of the person's install, or `null` when they own no such row.
   * `open` can throw CryptoError, but the sealed value still identifies the install.
   */
  readToken(userId: number, id: string): Promise<{ sealed: string; open(): Promise<string> } | null>
  /** The person's installs, oldest first, without their tokens. */
  list(userId: number): Promise<SlackInstallView[]>
  /** Keeps the channel to post in; `false` when the person owns no install `id`. */
  setChannel(userId: number, id: string, channelId: string): Promise<boolean>
  /**
   * Whether the workspace's row holds this very bot token.
   *
   * @throws CryptoError when the stored token does not open.
   */
  holdsToken(teamId: string, token: string): Promise<boolean>
  /** Deletes only the install read before revocation. A reinstall keeps the same id. */
  remove(userId: number, id: string, sealed: string): Promise<boolean>
  /** Deletes the workspace's install unless it is newer than the uninstall event. */
  removeByTeam(teamId: string, eventTime?: number): Promise<boolean>
  /** Deletes an install with a revoked bot unless it is newer than the revocation event. */
  removeByBot(teamId: string, botUserIds: readonly string[], eventTime?: number): Promise<boolean>
}

const contextOf = (teamId: string) => `slack_installs:${teamId}`

/** The installs store over `sql`, sealing tokens with `cipher`. */
export function createSlackInstalls(
  { sql, cipher }: { sql: postgres.Sql; cipher: SecretCipher },
): SlackInstalls {
  // Slack reports whole seconds. Only saving an install advances updated_at.
  const installedBy = (eventTime?: number) =>
    eventTime === undefined ? sql`` : sql`AND floor(extract(epoch FROM updated_at)) <= ${eventTime}`

  return {
    answer: ({ teamId, appId, channelId, userId, messageTs, input, requestId }) =>
      sql.begin(async (tx) => {
        // Keep the install and channel current through the write. A reinstall can reuse the
        // row and installer, so reject messages posted before the latest OAuth exchange too.
        const [link] = await tx<{ id: number }[]>`
          SELECT user_id AS id FROM slack_installs
          WHERE team_id = ${teamId} AND app_id = ${appId} AND channel_id = ${channelId}
            AND installer_slack_id = ${userId} AND extract(epoch FROM updated_at) <= ${messageTs}::numeric
          FOR SHARE`
        if (!link) return false
        const db = tx as unknown as postgres.Sql
        const role = await liveUserRole(db, link.id)
        if (!canSteerEngine(role)) return false
        const scope = await readGroupScope(db, link.id, role)
        const actor = { userId: link.id, requestId }
        return (await answerInTransaction(tx, input, actor, scope)).outcome === `answered`
      }),

    save: async (install) => {
      const sealed = await cipher.encrypt(install.token, contextOf(install.teamId))
      await sql`
        INSERT INTO slack_installs
          (id, user_id, team_id, team_name, app_id, bot_user_id, installer_slack_id, scopes,
            bot_token_encrypted)
        VALUES (${uuidV7()}, ${install.userId}, ${install.teamId}, ${install.teamName},
          ${install.appId}, ${install.botUserId}, ${install.installerSlackId}, ${install.scopes},
          ${sealed})
        ON CONFLICT (team_id) DO UPDATE SET
          user_id = EXCLUDED.user_id,
          channel_id = CASE WHEN slack_installs.user_id = EXCLUDED.user_id
            THEN slack_installs.channel_id END,
          team_name = EXCLUDED.team_name,
          app_id = EXCLUDED.app_id,
          bot_user_id = EXCLUDED.bot_user_id,
          installer_slack_id = EXCLUDED.installer_slack_id,
          scopes = EXCLUDED.scopes,
          bot_token_encrypted = EXCLUDED.bot_token_encrypted,
          updated_at = CURRENT_TIMESTAMP
      `
    },

    readToken: async (userId, id) => {
      const [row] = await sql<{ team: string; sealed: string }[]>`
        SELECT team_id AS team, bot_token_encrypted AS sealed
        FROM slack_installs WHERE id = ${id} AND user_id = ${userId}
      `
      if (!row) return null
      return { sealed: row.sealed, open: () => cipher.decrypt(row.sealed, contextOf(row.team)) }
    },

    list: async (userId) =>
      await sql<SlackInstallView[]>`
        SELECT id, team_name, channel_id FROM slack_installs
        WHERE user_id = ${userId} ORDER BY created_at, id
      `,

    setChannel: async (userId, id, channelId) =>
      (await sql`
        UPDATE slack_installs SET channel_id = ${channelId}
        WHERE id = ${id} AND user_id = ${userId}
      `).count > 0,

    holdsToken: async (teamId, token) => {
      const [row] = await sql<{ sealed: string }[]>`
        SELECT bot_token_encrypted AS sealed FROM slack_installs WHERE team_id = ${teamId}
      `
      return row ? await cipher.decrypt(row.sealed, contextOf(teamId)) === token : false
    },

    remove: async (userId, id, sealed) =>
      (await sql`
        DELETE FROM slack_installs WHERE id = ${id} AND user_id = ${userId}
          AND bot_token_encrypted = ${sealed}
      `).count > 0,

    removeByTeam: async (teamId, eventTime) =>
      (await sql`
        DELETE FROM slack_installs WHERE team_id = ${teamId} ${installedBy(eventTime)}
      `).count > 0,

    removeByBot: async (teamId, botUserIds, eventTime) =>
      (await sql`
        DELETE FROM slack_installs
        WHERE team_id = ${teamId} AND bot_user_id = ANY(${botUserIds as string[]})
          ${installedBy(eventTime)}
      `).count > 0,
  }
}
