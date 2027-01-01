import { type APIRequestContext, expect } from "@playwright/test"
import { signUpWithCode } from "./sign-up.ts"

/**
 * Claude's own published metadata documents, the only two on the host the server trusts. The API
 * under test really loads them, so a spec that uses one needs the internet: a stand-in host would
 * have to be trusted by the product too.
 */
export const CLAUDE_AI = "https://claude.ai/oauth/mcp-oauth-client-metadata"
/** Claude Code's, whose app listens on the person's own computer, on any port. */
export const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata"

export const password = "Passw0rd!"

/** What `/api/test/set-role` takes, as `UserRole` in `@domain/identity` numbers them. */
const VIEWER = 1
const OPERATOR = 2

/** Signs `email` up over the API as `api`, as an operator: nobody below may approve an app. */
export async function newAccount(
  api: APIRequestContext,
  origin: string,
  email: string,
): Promise<void> {
  const signUp = await signUpWithCode(api, `${origin}/api/auth/password/sign-up`, {
    headers: { origin, "sec-fetch-site": "same-origin" },
    data: { email, password },
  })
  expect(signUp.ok(), await signUp.text()).toBe(true)
  await setRole(api, origin, email, OPERATOR)
}

/** Takes the operator role from `email`, whose sessions stay signed in. */
export async function demote(
  api: APIRequestContext,
  origin: string,
  email: string,
): Promise<void> {
  await setRole(api, origin, email, VIEWER)
}

async function setRole(api: APIRequestContext, origin: string, email: string, role: number) {
  const response = await api.post(`${origin}/api/test/set-role`, { data: { login: email, role } })
  expect(response.ok(), await response.text()).toBe(true)
}

/** Removes `email`'s account; `soft` for a `finally`, so the test's own error is the one shown. */
export async function removeAccount(
  api: APIRequestContext,
  origin: string,
  email: string,
  soft = false,
): Promise<void> {
  const response = await api.post(`${origin}/api/test/cleanup-user`, { data: { login: email } })
  ;(soft ? expect.soft : expect)(response.status(), await response.text()).toBe(200)
}
