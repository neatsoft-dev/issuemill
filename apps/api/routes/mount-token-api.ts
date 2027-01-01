import type { Hono } from "hono"
import { countApiCall } from "@server/api-tokens/api-call-counts.ts"
import { createClientMetadataFetcher } from "@spy4x/server/mcp-oauth"
import type { APIContext } from "../_types.ts"
import type { ApiTokens } from "../services/api-tokens.ts"
import { createMcpGrants } from "../services/mcp-grants.ts"
import type { McpRouteDependencies } from "./mcp.ts"
import { createMcpOAuth, type McpOAuthOptions } from "./mcp-oauth.ts"
import {
  createTokenApiRoute,
  type TokenApiDependencies,
  type TokenApiResource,
} from "./token-api.ts"

/** What the token API and the authorization server need from `index.ts`. */
export interface TokenApiMount
  extends
    Omit<McpOAuthOptions, "clients" | "tokens">,
    Pick<TokenApiDependencies, "commandBus" | "queryBus" | "limitByIp" | "limitByToken"> {
  tokens: ApiTokens
  reportError: TokenApiDependencies["reportError"]
  /** What `/v1` serves, such as the notes' routes. */
  resources: readonly TokenApiResource[]
}

/**
 * Mounts the token API, whose routes accept a personal token and nothing else, and the
 * authorization server an app connects through, at the app host's root: the proxies put `/api` in
 * front (`@platform/oauth-paths.ts`). What that server hands out opens the engine's MCP server
 * alone (`mcp.ts`), so the caller gets what that route needs to accept it. On whatever `NOTES`
 * says: the resource list leaves the notes' routes out while they are off.
 */
export function mountTokenApi(
  app: Hono<APIContext>,
  options: TokenApiMount,
): { resourceMetadataUrl: string; authenticateGrant: McpRouteDependencies["authenticate"] } {
  const { sql, tokens, webAppUrl } = options
  const oauth = createMcpOAuth({
    ...options,
    clients: createClientMetadataFetcher({ trustedHosts: ["claude.ai"] }),
  })
  app.route("/", oauth.app)
  app.route(
    "/v1",
    createTokenApiRoute({
      commandBus: options.commandBus,
      queryBus: options.queryBus,
      limitByIp: options.limitByIp,
      limitByToken: options.limitByToken,
      reportError: options.reportError,
      authenticate: (c, presented) => tokens.authenticate(c, presented),
      authenticateGrant: () => Promise.resolve(null),
      auditRefusal: (c, tokenId, reason) => tokens.auditRefusal(c, tokenId, reason),
      countCall: (_c, groupId) => countApiCall(sql, groupId),
    }, options.resources),
  )
  return {
    resourceMetadataUrl: oauth.resourceMetadataUrl,
    authenticateGrant: createMcpGrants({ sql, tokens, webAppUrl }),
  }
}
