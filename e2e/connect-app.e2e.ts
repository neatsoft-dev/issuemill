/**
 * An app connects to the MCP endpoint over OAuth, with nothing stubbed: the client is the MCP
 * project's own, it knows the endpoint's address alone, and it names itself with the metadata
 * document Claude Code publishes, which the API loads from claude.ai (so this needs the internet).
 * The person has used the app before, so a service worker answers their navigations: the approval
 * page has to reach the API through it, both on the way out and back from sign-in.
 */
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  type OAuthClientProvider,
  UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type {
  OAuthClientInformationMixed,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { uuidV7 } from "@jsr/spy4x__platform/universal/uuid"
import type { Locator, Page } from "@playwright/test"
import { expect, test } from "./fixtures/stack.ts"
import { gotoApp } from "./fixtures/app.ts"
import { CLAUDE_CODE, newAccount, password, removeAccount } from "./fixtures/approval.ts"

const appBase = "http://app.localhost"
const endpoint = `${appBase}/api/mcp`

/** Starts the MCP project's own client on the endpoint; `connected` fails until the app has a token. */
function connect(authProvider: OAuthClientProvider) {
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), { authProvider })
  const client = new Client({ name: "e2e", version: "1.0.0" })
  return { client, transport, connected: client.connect(transport) }
}

async function signIn(page: Page, email: string): Promise<void> {
  await page.locator("[data-e2e=auth-form-login]").fill(email)
  await page.locator("[data-e2e=auth-form-password]").fill(password)
  await page.locator("[data-e2e=auth-form-submit]").click()
}

/** Listens as a program on the person's computer does, for the address the approval sends back. */
async function listen(): Promise<{ redirectUrl: string; answer: Promise<URL>; close(): void }> {
  const arrived = Promise.withResolvers<URL>()
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost")
    if (url.pathname === "/callback") arrived.resolve(url)
    response.end("Connected")
  })
  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve))
  const { port } = server.address() as AddressInfo
  return {
    redirectUrl: `http://localhost:${port}/callback`,
    answer: arrived.promise,
    close: () => void server.close(),
  }
}

/**
 * What a client keeps between its steps, and the address it would open in the browser. Without
 * credentials of its own it names itself with Claude Code's document.
 */
function provider(redirectUrl: string, state: string, credentials?: OAuthClientInformationMixed) {
  const kept: { tokens?: OAuthTokens; verifier?: string; opens?: URL } = {}
  const oauth: OAuthClientProvider = {
    redirectUrl,
    clientMetadataUrl: credentials ? undefined : CLAUDE_CODE,
    clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: "none" },
    state: () => state,
    clientInformation: () => credentials ?? { client_id: CLAUDE_CODE },
    tokens: () => kept.tokens,
    saveTokens: (tokens: OAuthTokens) => void (kept.tokens = tokens),
    redirectToAuthorization: (url: URL) => void (kept.opens = url),
    saveCodeVerifier: (verifier: string) => void (kept.verifier = verifier),
    codeVerifier: () => kept.verifier ?? "",
    invalidateCredentials: () => void (kept.tokens = undefined),
  }
  return { kept, oauth }
}

test("an app finds the server, is approved after sign-in, reads the runs, and stops when revoked", async ({ page, playwright }) => {
  const email = `e2e-connect-${uuidV7().slice(-8)}@example.com`
  const api = await playwright.request.newContext()
  const listener = await listen()
  const state = uuidV7()
  const { kept, oauth } = provider(listener.redirectUrl, state)
  await removeAccount(api, appBase, email)
  try {
    await newAccount(api, appBase, email)
    await gotoApp(page, "/sign-in", page.locator("[data-e2e=auth-form-login]"))
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(() => true))
    await page.reload()
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true)

    // Without a token the endpoint refuses, and its answer alone leads the client to the page.
    const first = connect(oauth)
    await expect(first.connected).rejects.toThrow(UnauthorizedError)
    const approval = String(kept.opens)
    expect(approval.startsWith(`${appBase}/authorize?`), approval).toBe(true)

    await page.goto(approval)
    await expect(page).toHaveURL((url) => url.pathname === "/sign-in")
    await expect(page.getByText("Sign in to continue connecting the app.")).toBeVisible()
    await signIn(page, email)
    await expect(page).toHaveURL(approval)
    await page.locator("[data-e2e=approval-password]").fill(password)
    await page.locator("[data-e2e=approval-approve]").click()
    await expect(page).toHaveURL((url) => url.href.startsWith(listener.redirectUrl))

    const answer = await listener.answer
    expect(answer.searchParams.get("state")).toBe(state)
    await first.transport.finishAuth(answer.searchParams.get("code") ?? "")

    const { client, connected } = connect(oauth)
    await connected
    const tools = (await client.listTools()).tools.map((tool: { name: string }) => tool.name).sort()
    expect(tools).toEqual(["get_run", "list_runs", "needs_me", "queue", "spend"])
    const spend = await client.callTool({ name: "spend", arguments: {} })
    expect(spend.isError, JSON.stringify(spend)).toBeFalsy()

    // The person ends it in their profile, under the app's address and not the name it gives itself.
    await gotoApp(page, "/profile/api-tokens", page.locator("[data-e2e=api-tokens]"))
    const approved = page.locator("[data-e2e=api-token-details]")
    await expect(approved.locator("[data-e2e=api-token-app]")).toHaveText("App")
    await expect(approved).toContainText("Calls itself “Claude Code”")
    await page.getByRole("button", { name: "Revoke claude.ai (Claude Code)" }).click()
    await page.locator("[data-e2e=api-token-revoke-confirm]").getByRole("button", {
      name: "Revoke access",
    }).click()
    await expect(page.getByRole("button", { name: "Revoke claude.ai" })).toHaveCount(0)
    await expect(client.callTool({ name: "spend", arguments: {} })).rejects.toThrow(
      UnauthorizedError,
    )
    expect(kept.tokens).toBeUndefined()
  } finally {
    listener.close()
    await removeAccount(api, appBase, email, true)
    await api.dispose()
  }
})

test("a person creates credentials for an app, it connects with them, and stops when revoked", async ({ page, playwright, context }) => {
  const email = `e2e-credentials-${uuidV7().slice(-8)}@example.com`
  const api = await playwright.request.newContext()
  // Credentials take an https address only. Nothing answers there: the request itself has the code.
  const redirectUrl = "https://assistant.invalid/oauth/callback"
  const state = uuidV7()
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: appBase })
  const copied = async (button: string) => {
    await page.getByRole("button", { name: button }).click()
    return page.evaluate(() => navigator.clipboard.readText())
  }
  await removeAccount(api, appBase, email)
  try {
    await newAccount(api, appBase, email)
    await gotoApp(page, "/sign-in", page.locator("[data-e2e=auth-form-login]"))
    await signIn(page, email)
    await expect(page).not.toHaveURL((url) => url.pathname === "/sign-in")

    await gotoApp(page, "/profile/api-tokens", page.locator("[data-e2e=api-tokens]"))
    await page.getByRole("link", { name: "Connect an app" }).click()
    await expect(page.locator("[data-e2e=app-new-title]")).toBeFocused()
    expect(await copied("Copy address")).toBe(endpoint)
    await page.locator("[data-e2e=app-name]").fill("My assistant")
    await page.locator("[data-e2e=app-redirect]").fill(redirectUrl)
    await page.locator("[data-e2e=app-password]").fill(password)
    await page.locator("[data-e2e=app-create]").click()
    const client = {
      client_id: await copied("Copy Client ID"),
      client_secret: await copied("Copy Client secret"),
      token_endpoint_auth_method: "client_secret_post",
    }
    await page.locator("[data-e2e=app-done]").click()
    await expect(page.getByRole("button", { name: "Delete My assistant" })).toBeVisible()

    const { kept, oauth } = provider(redirectUrl, state, client)
    const first = connect(oauth)
    await expect(first.connected).rejects.toThrow(UnauthorizedError)
    await page.goto(String(kept.opens))
    await expect(page.getByRole("heading", { level: 1 })).toContainText("My assistant")
    await page.locator("[data-e2e=approval-password]").fill(password)
    const sentBack = page.waitForRequest((request) => request.url().startsWith(redirectUrl))
    await page.locator("[data-e2e=approval-approve]").click()
    const answer = new URL((await sentBack).url())
    expect(answer.searchParams.get("state")).toBe(state)
    await first.transport.finishAuth(answer.searchParams.get("code") ?? "")

    const second = connect(oauth)
    await second.connected
    const spend = await second.client.callTool({ name: "spend", arguments: {} })
    expect(spend.isError, JSON.stringify(spend)).toBeFalsy()

    await gotoApp(page, "/profile/api-tokens", page.locator("[data-e2e=api-tokens]"))
    const approved = page.getByRole("button", { name: "Revoke My assistant" })
    await expect(approved).toBeVisible()
    await expect(page.locator("[data-e2e=api-token-details]")).toContainText("All your groups")
    await approved.click()
    await page.getByRole("alertdialog").getByRole("button", { name: "Revoke access" }).click()
    await expect(approved).toHaveCount(0)
    await expect(second.client.callTool({ name: "spend", arguments: {} })).rejects.toThrow(
      UnauthorizedError,
    )
    expect(kept.tokens).toBeUndefined()

    // The credentials outlive the approval, until the person deletes them.
    await page.getByRole("button", { name: "Delete My assistant" }).click()
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete credentials" }).click()
    await expect(page.getByRole("button", { name: "Delete My assistant" })).toHaveCount(0)
  } finally {
    await removeAccount(api, appBase, email, true)
    await api.dispose()
  }
})

/** The text of `element` that is outside a screen `width` wide, by its lines; empty when none is. */
function textOutside(element: Element, width: number): string[] {
  const range = document.createRange()
  range.selectNodeContents(element)
  return Array.from(range.getClientRects())
    .filter(({ left, right }) => left < 0 || right > width)
    .map(({ left, right }) => `${element.textContent}: ${left} to ${right}`)
}

test("a 60-character app name without spaces stays on a phone's screen in the lists, both questions and every message", async ({ page, playwright }) => {
  const email = `e2e-long-name-${uuidV7().slice(-8)}@example.com`
  const api = await playwright.request.newContext()
  const redirectUri = "https://assistant.invalid/oauth/callback"
  const name = "Donaudampfschifffahrtselektrizitaetenhauptbetriebswerkbauunt"
  expect(name).toHaveLength(60)
  const width = 390
  await page.setViewportSize({ width, height: 844 })
  const staysInside = async (locator: Locator) => {
    await expect(locator).toContainText(name)
    expect.soft(await locator.evaluate(textOutside, width)).toEqual([])
  }
  const asks = async (row: string, confirm: string) => {
    await page.getByRole("button", { name: `${row} ${name}` }).click()
    const dialog = page.getByRole("alertdialog")
    await staysInside(dialog)
    for (const button of [confirm, "Cancel"]) {
      await expect.soft(dialog.getByRole("button", { name: button })).toBeInViewport({ ratio: 1 })
    }
    await dialog.getByRole("button", { name: confirm }).click()
    await expect(dialog).toHaveCount(0)
  }
  await removeAccount(api, appBase, email)
  try {
    await newAccount(api, appBase, email)
    await gotoApp(page, "/sign-in", page.locator("[data-e2e=auth-form-login]"))
    await signIn(page, email)
    await expect(page).not.toHaveURL((url) => url.pathname === "/sign-in")
    await gotoApp(page, "/apps/new", page.locator("[data-e2e=app-name]"))
    await page.locator("[data-e2e=app-name]").fill(name)
    await page.locator("[data-e2e=app-redirect]").fill(redirectUri)
    await page.locator("[data-e2e=app-password]").fill(password)
    await page.locator("[data-e2e=app-create]").click()
    const client = {
      client_id: await page.locator("[data-e2e=app-client-id] code").innerText(),
      client_secret: await page.locator("[data-e2e=app-client-secret] code").innerText(),
      token_endpoint_auth_method: "client_secret_post",
    }
    const { kept, oauth } = provider(redirectUri, uuidV7(), client)
    await expect(connect(oauth).connected).rejects.toThrow(UnauthorizedError)
    const approval = await page.context().newPage()
    await approval.goto(String(kept.opens))
    await approval.locator("[data-e2e=approval-password]").fill(password)
    const sentBack = approval.waitForRequest((request) => request.url().startsWith(redirectUri))
    await approval.locator("[data-e2e=approval-approve]").click()
    await sentBack
    await approval.close()

    // The browser asks about the secret, which nobody copied.
    page.on("dialog", (dialog) => void dialog.accept())
    await gotoApp(page, "/profile/api-tokens", page.locator("[data-e2e=api-tokens]"))
    const names = page.locator("[data-e2e=api-tokens] dt")
    await expect(names).toHaveText([name, name])
    for (const row of await names.all()) await staysInside(row)
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)

    // The server is away once for each: the failure names the app too.
    const away = /\/api\/(tokens|app-credentials)\/[^/]+$/
    await page.route(away, (route) => route.abort())
    await asks("Revoke", "Revoke access")
    await staysInside(page.locator("[data-e2e^=api-token-revoke-failed]"))
    await asks("Delete", "Delete credentials")
    await staysInside(page.locator("[data-e2e^=app-credentials-delete-failed]"))
    await page.unroute(away)

    await asks("Revoke", "Revoke access")
    await staysInside(page.locator("[data-e2e=api-token-revoked]"))
    await asks("Delete", "Delete credentials")
    await staysInside(page.locator("[data-e2e=app-credentials-deleted]"))
  } finally {
    await removeAccount(api, appBase, email, true)
    await api.dispose()
  }
})
