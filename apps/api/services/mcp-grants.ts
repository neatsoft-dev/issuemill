import type postgres from "postgres"
import { isUuid } from "@spy4x/platform/universal/uuid"
import { createAccessTokenVerifier } from "@spy4x/server/mcp-oauth"
import { PostgresOAuthStore } from "@spy4x/server/mcp-oauth/postgres-store"
import { apiTokenRows } from "@server/api-tokens/api-tokens.ts"
import type { McpRouteDependencies } from "../routes/mcp.ts"
import type { ApiTokens } from "./api-tokens.ts"

/** The address of the MCP endpoint, the one resource an OAuth token is issued for. */
export function mcpResourceUrl(webAppUrl: string): string {
  return new URL("/api/mcp", webAppUrl).href
}

/** Options for {@link createMcpGrants}. */
export interface McpGrantsOptions {
  /** The API's pool: it holds the approvals and the library's OAuth records. */
  sql: postgres.Sql
  /** The rules an approval shares with a personal token: refusal, audit and use. */
  tokens: Pick<ApiTokens, "admit">
  /** The web app's address. A token is accepted only when it was issued for its `/api/mcp`. */
  webAppUrl: string
}

/**
 * Turns an OAuth access token into the approval it acts as, for `/api/mcp` alone. The token's
 * record names the approval's row as its subject; the row says who acts and whether the approval
 * still stands, so ending the row ends the client's access at once.
 *
 * `null` for a token that is unknown or expired, was issued for another resource, or names no
 * approval of its own client. An approval that was revoked or has expired is refused and audited as
 * a personal token is. The scope is not looked at: an app may name none, every tool only reads, and
 * the approval page said so. Throws when Postgres fails.
 */
export function createMcpGrants(
  { sql, tokens, webAppUrl }: McpGrantsOptions,
): McpRouteDependencies["authenticate"] {
  const verifier = createAccessTokenVerifier(new PostgresOAuthStore({ sql }))
  const approvals = apiTokenRows(sql)
  const resource = mcpResourceUrl(webAppUrl)

  return async (c, presented) => {
    if (presented === undefined) return null
    const grant = await verifier.verify(presented)
    if (!grant || grant.resource !== resource) return null
    // The subject is text in the store: only a UUID may reach the row's `uuid` column.
    if (!grant.subject || !isUuid(grant.subject)) return null
    const found = await approvals.findApproval(grant.subject)
    // Checked before the audit: a token of another client says nothing about this approval.
    if (!found || found.oauthClientId !== grant.clientId) return null
    return await tokens.admit(c, found)
  }
}
