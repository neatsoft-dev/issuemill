/// <reference lib="deno.ns" />
import type postgres from "postgres"
import * as OTPAuth from "@hectorm/otpauth"
import { expect } from "@std/expect"
import { pkceChallenge } from "@spy4x/server/auth/oauth"
import { SecondFactorStatus } from "@spy4x/server/sign-in"
import { randomBase64Url } from "@spy4x/platform/tokens"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { API_TOKENS_MAX, ApiTokenAccess } from "@domain/api-tokens"
import { API_TOKEN_CREATED_MAIL_JOB } from "@server/jobs/api-token-mail.ts"
import { AuthAuditEventType, UserMFAStatus, UserRole } from "@domain/identity"
import { APPROVAL_FIELDS } from "@ui/auth/approval-screen.tsx"
import {
  type App,
  buildApp,
  formOf,
  inRequest,
  LOOPBACK,
  mcpStatus,
  METADATA_CLIENT as CLIENT_ID,
  METADATA_REDIRECT as REDIRECT,
  PASSWORD,
  type Person,
  person,
  SELF_NAME,
  USER_AGENT,
  VERIFIER,
  WEB_APP_URL,
  withFreshSchema,
  withSchema,
} from "./app-credentials.ts"
import { createApproval } from "./oauth-approval.ts"

/**
 * The page at `/authorize` against a real Postgres, through the real sign-in and the library's
 * authorization server, behind the API's own middleware: who may approve an app, and what a
 * refusal leaves behind. Only the app's metadata document is not fetched.
 */

const STATE = "state-only-the-app-knows"

async function query(changes: Record<string, string | null> = {}): Promise<string> {
  const all: Record<string, string | null> = {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: await pkceChallenge(VERIFIER),
    code_challenge_method: "S256",
    resource: `${WEB_APP_URL}/api/mcp`,
    scope: "read",
    state: STATE,
    ...changes,
  }
  const kept = Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== null)
  return `/authorize?${new URLSearchParams(kept)}`
}

function open({ app }: App, path: string, cookie = "", origin = WEB_APP_URL) {
  return app.request(`${origin.replace("https:", "http:")}/api${path}`, {
    headers: { cookie, "user-agent": USER_AGENT, "x-real-ip": "198.51.100.7" },
  })
}

/** Sends a form to the public address, as a browser on the page does. */
function post(
  { app }: App,
  path: string,
  fields: Record<string, string>,
  { cookie = "", headers = {} }: { cookie?: string; headers?: Record<string, string> } = {},
) {
  return app.request(`${WEB_APP_URL.replace("https:", "http:")}/api${path}`, {
    method: "POST",
    headers: {
      cookie,
      origin: "null",
      "sec-fetch-site": "same-origin",
      "user-agent": USER_AGENT,
      "x-real-ip": "198.51.100.7",
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams(fields),
  })
}

/** The `data-e2e` names of what the page shows. */
const shown = async (response: Response) =>
  [...(await response.text()).matchAll(/data-e2e="([^"]+)"/g)].map(([, name]) => name)

/** Everything an approval writes, so a refusal can be shown to have written none of it. */
async function written(sql: postgres.Sql) {
  const [row] = await sql<{ approvals: number; codes: number; audits: number }[]>`
    SELECT
      (SELECT COUNT(*)::int FROM api_tokens WHERE oauth_client_id IS NOT NULL) AS approvals,
      (SELECT COUNT(*)::int FROM mcp_oauth WHERE kind = 'code') AS codes,
      (SELECT COUNT(*)::int FROM auth_audits
        WHERE event_type = ${AuthAuditEventType.APP_APPROVED}) AS audits
  `
  return { ...row }
}
const NOTHING = { approvals: 0, codes: 0, audits: 0 }

const redeem = (app: App, code: string, redirectUri = REDIRECT, verifier = VERIFIER) =>
  post(app, "/token", {
    grant_type: "authorization_code",
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code_verifier: verifier,
    code,
  })

Deno.test("an approved app gets a code, and one audited row under its host that reads all groups", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const page = await open(app, path, ada.cookie)
    expect(page.status).toBe(200)
    expect(page.headers.get("cache-control")).toContain("no-store")
    const fields = await formOf(app, path, ada)
    // The page offers no choice, so a form that names one changes nothing.
    const approved = await post(app, path, { ...fields, groupId: ada.groupId, access: "2" }, ada)
    expect(approved.status).toBe(302)
    const back = new URL(approved.headers.get("location")!)
    expect(back.origin + back.pathname).toBe(REDIRECT)
    expect(back.searchParams.get("state")).toBe(STATE)
    const code = back.searchParams.get("code")!

    const rows = await sql<Record<string, unknown>[]>`
      SELECT id, name, user_id, group_id, access, oauth_client_id, oauth_loopback,
        oauth_client_name, revoked_at, expires_at - created_at AS lasts FROM api_tokens
    `
    expect(rows.length).toBe(1)
    expect(rows[0]).toMatchObject({
      name: "assistant.example.org",
      userId: ada.userId,
      groupId: null,
      access: ApiTokenAccess.READ,
      oauthClientId: CLIENT_ID,
      oauthLoopback: false,
      oauthClientName: SELF_NAME,
      revokedAt: null,
    })
    const audits = await sql<{ identifier: string; userAgent: string }[]>`
      SELECT identifier, user_agent FROM auth_audits
      WHERE event_type = ${AuthAuditEventType.APP_APPROVED}
    `
    expect(audits.length).toBe(1)
    expect(audits[0].userAgent).toBe(USER_AGENT)
    expect(audits[0].identifier).toContain(String(rows[0].id))
    const mails = await sql<{ aggregateId: string }[]>`
      SELECT aggregate_id FROM outbox_events WHERE event_kind = ${API_TOKEN_CREATED_MAIL_JOB}
    `
    expect(mails.map((mail) => mail.aggregateId)).toEqual([rows[0].id])

    expect((await redeem(app, code, REDIRECT, randomBase64Url(32))).status).toBe(400)
    // A refused attempt spends the code: the person approves again.
    const again = await post(app, path, await formOf(app, path, ada), ada)
    const next = new URL(again.headers.get("location")!).searchParams.get("code")!
    const redeemed = await redeem(app, next)
    expect(redeemed.status).toBe(200)
    const tokens = await redeemed.json()
    expect(tokens).toMatchObject({ token_type: "Bearer", scope: "read" })

    // Nothing secret in the log or the audit.
    const kept = JSON.stringify([app.logged, await sql`SELECT * FROM auth_audits`])
    for (
      const secret of [code, next, STATE, PASSWORD, tokens.access_token, tokens.refresh_token]
    ) {
      expect(kept).not.toContain(secret)
    }
  })
})

Deno.test("opening the page approves nothing, whatever its address says", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const fields = await formOf(app, await query(), ada)
    expect((await open(app, await query(fields), ada.cookie)).status).toBe(200)
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("a wrong password and a missing one give no grant, and the same page goes on", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    for (const password of ["wrong-Passw0rd!", ""]) {
      const refused = await post(
        app,
        path,
        { ...fields, [APPROVAL_FIELDS.password]: password },
        ada,
      )
      expect([password, refused.status]).toEqual([password, 400])
      expect(await refused.text()).not.toContain("wrong-Passw0rd!")
      expect(await written(sql)).toEqual(NOTHING)
    }
    expect((await post(app, path, fields, ada)).status).toBe(302)
  })
})

Deno.test("a person below operator can neither open the form nor approve", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    // The page was open before the demotion: the form is checked again when it is sent.
    await sql`UPDATE users SET role = ${UserRole.VIEWER} WHERE id = ${ada.userId}`
    const opened = await shown(await open(app, path, ada.cookie))
    expect(opened).toContain("approval-operator")
    expect(opened).not.toContain("approval-approve")
    const sent = await post(app, path, fields, ada)
    expect(sent.status).toBe(403)
    expect(await shown(sent)).toContain("approval-operator")
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("the page tells an administrator, one made so after signing in too, that the app also reads projects of no group", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    const setRole = (role: UserRole) =>
      sql`UPDATE users SET role = ${role} WHERE id = ${ada.userId}`
    const opened = async () => await shown(await open(app, path, ada.cookie))
    expect(await opened()).toContain("approval-reads")
    expect(await opened()).not.toContain("approval-unassigned")
    // The role changes after the sign-in, so the session is older than it.
    await setRole(UserRole.ADMIN)
    expect(await opened()).toContain("approval-unassigned")
    const refused = await post(app, path, { ...fields, [APPROVAL_FIELDS.password]: "wrong" }, ada)
    expect(await shown(refused)).toContain("approval-unassigned")
    await setRole(UserRole.OPERATOR)
    expect(await opened()).not.toContain("approval-unassigned")
  })
})

Deno.test("an app cannot ask for more than to read", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const refused = await open(app, await query({ scope: "read write" }), ada.cookie)
    expect(new URL(refused.headers.get("location")!).searchParams.get("error"))
      .toBe("invalid_scope")
    // An app that names no scope reads too.
    const path = await query({ scope: null })
    const approved = await post(app, path, await formOf(app, path, ada), ada)
    const code = new URL(approved.headers.get("location")!).searchParams.get("code")!
    expect(await mcpStatus(app, (await (await redeem(app, code)).json()).access_token)).toBe(200)
  })
})

Deno.test("an approval that fails halfway writes nothing, is reported, and can be sent again", async () => {
  await withFreshSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    // The mail is the last thing written.
    await sql`ALTER TABLE outbox_events RENAME TO outbox_events_away`
    const failed = await post(app, path, fields, ada)
    expect(failed.status).toBe(500)
    expect(await shown(failed)).toContain("approval-error")
    expect(app.reported.length).toBe(1)
    expect(await written(sql)).toEqual(NOTHING)
    await sql`ALTER TABLE outbox_events_away RENAME TO outbox_events`
    expect((await post(app, path, fields, ada)).status).toBe(302)
  })
})

Deno.test("wrong passwords here and in personal tokens share one lock", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    const wrong = { ...fields, [APPROVAL_FIELDS.password]: "nope" }
    const statuses: number[] = []
    for (let attempt = 0; attempt < 6; attempt++) {
      statuses.push((await post(app, path, wrong, ada)).status)
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400, 400])
    const locked = await post(app, path, fields, ada)
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(await shown(locked)).toContain("approval-error")
    expect(await written(sql)).toEqual(NOTHING)
    // The sign-in's own check of the same account stands behind the same lock.
    await expect(
      inRequest(sql, (signIn) => signIn.checkPassword(ada.userId, PASSWORD)),
    ).rejects.toThrow()
  })
})

const totpCode = (secret: string, timestamp: number) =>
  new OTPAuth.TOTP({
    secret: OTPAuth.Secret.fromBase32(secret),
    algorithm: "SHA1",
    digits: 6,
    period: 30,
  }).generate({ timestamp })

Deno.test("a person with an authenticator app approves only with the password and a code used once", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const secret = await enrol(sql, ada)
    const path = await query()
    const fields = await formOf(app, path, ada)
    const code = totpCode(secret, Date.now())
    const attempt = async (changes: Record<string, string>) => {
      const response = await post(app, path, { ...fields, ...changes }, ada)
      return [response.status, await written(sql)]
    }
    expect(await attempt({})).toEqual([400, NOTHING])
    expect(await attempt({ [APPROVAL_FIELDS.code]: totpCode(secret, Date.now() + 600_000) }))
      .toEqual([400, NOTHING])
    expect(await attempt({ [APPROVAL_FIELDS.code]: code, [APPROVAL_FIELDS.password]: "nope" }))
      .toEqual([400, NOTHING])
    // The wrong password did not spend the code.
    const [status, after] = await attempt({ [APPROVAL_FIELDS.code]: code })
    expect([status, after]).toEqual([302, { approvals: 1, codes: 1, audits: 1 }])

    const next = await formOf(app, path, ada)
    const replayed = await post(app, path, { ...next, [APPROVAL_FIELDS.code]: code }, ada)
    expect(replayed.status).toBe(400)
  })
})

Deno.test("wrong codes end in a lock that refuses the right code too", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const secret = await enrol(sql, ada)
    const path = await query()
    const fields = await formOf(app, path, ada)
    const send = (code: string) => post(app, path, { ...fields, [APPROVAL_FIELDS.code]: code }, ada)
    const wrong = totpCode(secret, Date.now() + 600_000)
    let status = 400
    let attempts = 0
    while (status === 400 && attempts++ < 10) status = (await send(wrong)).status
    expect([status, attempts]).toEqual([429, 7])

    const locked = await send(totpCode(secret, Date.now()))
    expect(locked.status).toBe(429)
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0)
    expect(await shown(locked)).toContain("approval-error")
    expect(await written(sql)).toEqual(NOTHING)
  })
})

/** Turns on an authenticator app for the person; their session has passed it. */
async function enrol(sql: postgres.Sql, { userId, cookie }: Person): Promise<string> {
  const secret = new OTPAuth.Secret({ size: 20 }).base32
  await sql`
    INSERT INTO user_totp (user_id, secret, confirmed_at) VALUES (${userId}, ${secret}, now())
  `
  await sql`UPDATE users SET mfa = ${UserMFAStatus.CONFIGURED} WHERE id = ${userId}`
  await sql`UPDATE auth_sessions SET second_factor = ${SecondFactorStatus.Completed}
    WHERE user_id = ${userId}`
  if (!cookie) throw new Error("the person is not signed in")
  return secret
}

Deno.test("a session that owes its second factor, like no session, goes to sign-in and back with the same query", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    const signIn = `/sign-in?${new URLSearchParams({ next: path })}`
    const sentAway = async (cookie: string) => {
      for (
        const response of [
          await open(app, path, cookie),
          await post(app, path, fields, { cookie }),
        ]
      ) {
        expect([response.status, response.headers.get("location")]).toEqual([302, signIn])
        expect(response.headers.get("cache-control")).toBe("no-store")
      }
    }
    await sentAway("")
    await sentAway("sessionIdToken=1:forged.signature")
    await enrol(sql, ada)
    // A session from before the authenticator app says "not required" and still owes the code.
    for (const owed of [SecondFactorStatus.NotRequired, SecondFactorStatus.Pending]) {
      await sql`UPDATE auth_sessions SET second_factor = ${owed} WHERE user_id = ${ada.userId}`
      await sentAway(ada.cookie)
    }
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("a person without a password cannot approve", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    await sql`UPDATE auth_keys SET method = 'google', secret = NULL WHERE user_id = ${ada.userId}`
    expect(await shown(await open(app, path, ada.cookie))).toContain("approval-noPassword")
    const sent = await post(app, path, fields, ada)
    expect(sent.status).toBe(403)
    expect(await shown(sent)).toContain("approval-noPassword")
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("another site can neither send the form nor put the page in a frame", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    for (
      const headers of [
        { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
        { origin: "null", "sec-fetch-site": "cross-site" },
        { origin: "https://evil.example.com", "sec-fetch-site": "same-site" },
      ]
    ) {
      const refused = await post(app, path, fields, { ...ada, headers })
      expect(refused.status).toBe(403)
      expect(refused.headers.get("location")).toBeNull()
    }
    expect(await written(sql)).toEqual(NOTHING)

    // The page itself, a dead end and the page after a wrong password.
    for (
      const response of [
        await open(app, path, ada.cookie),
        await open(app, await query({ client_id: null }), ada.cookie),
        await post(app, path, { ...fields, [APPROVAL_FIELDS.password]: "nope" }, ada),
      ]
    ) {
      const policy = response.headers.get("content-security-policy")!
      expect(policy).toContain("default-src 'none'")
      expect(policy).toContain("frame-ancestors 'none'")
      expect(policy).toContain("font-src 'self'")
      expect(policy).toContain("style-src 'unsafe-inline'")
      // It would stop the redirect back to the app that follows the form.
      expect(policy).not.toContain("form-action")
      expect(response.headers.get("x-frame-options")).toBe("DENY")
      expect(response.headers.get("referrer-policy")).toBe("no-referrer")
      await response.body?.cancel()
    }
  })
})

Deno.test("an unknown app or redirect address is a dead end, never a redirect", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    for (
      const [changes, hook] of [
        [{ client_id: "https://other.example.org/client.json" }, "approval-unreachable"],
        [{ client_id: uuidV7() }, "approval-unknown"],
        [{ client_id: null }, "approval-broken"],
        [{ redirect_uri: null }, "approval-broken"],
        [{ redirect_uri: "https://evil.example/callback" }, "approval-redirect"],
        [{ redirect_uri: `${REDIRECT}/../steal` }, "approval-redirect"],
      ] as const
    ) {
      const response = await open(app, await query(changes), ada.cookie)
      expect(response.status).toBe(400)
      expect(response.headers.get("location")).toBeNull()
      expect(await shown(response)).toContain(hook)
    }
    const path = await query()
    const fields = await formOf(app, path, ada)
    await sql`DELETE FROM mcp_oauth`
    const expired = await post(app, path, fields, ada)
    expect(expired.headers.get("location")).toBeNull()
    expect(await shown(expired)).toContain("approval-expired")
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("an app that skips PKCE or asks for the plain method gets an error, not the page", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    for (
      const changes of [
        { code_challenge: null },
        { code_challenge_method: "plain" },
        { code_challenge_method: null },
      ] as Record<string, string | null>[]
    ) {
      const response = await open(app, await query(changes), ada.cookie)
      expect(response.status).toBe(302)
      const back = new URL(response.headers.get("location")!)
      expect(back.origin + back.pathname).toBe(REDIRECT)
      expect(back.searchParams.get("error")).toBe("invalid_request")
      expect(back.searchParams.has("code")).toBe(false)
    }
  })
})

Deno.test("what the app says about itself is text on the page, not markup, and never the stored name", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const html = await (await open(app, await query(), ada.cookie)).text()
    expect(html).not.toContain("<img")
    expect(html).toContain("&lt;img src=x onerror=alert(1)")
    expect(html).toContain("assistant.example.org")
    const hostile = await open(
      app,
      await query({ client_id: `https://x.example/"><script>alert(1)</script>` }),
      ada.cookie,
    )
    expect(await hostile.text()).not.toContain("<script>alert")
  })
})

Deno.test("Cancel needs no password, answers access_denied and leaves nothing", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const { consent_id } = await formOf(app, path, ada)
    const cancelled = await post(app, path, { consent_id, decision: "deny" }, ada)
    expect(cancelled.status).toBe(302)
    const back = new URL(cancelled.headers.get("location")!)
    expect(back.origin + back.pathname).toBe(REDIRECT)
    expect(Object.fromEntries(back.searchParams)).toMatchObject({
      error: "access_denied",
      state: STATE,
    })
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("at the limit of live tokens only an app that connects again gets the form", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    const clients = Array.from({ length: API_TOKENS_MAX }, (_, i) => `https://a${i}.example/c.json`)
    for (const clientId of clients) await createApproval(sql, { ...ada, clientId })

    expect(await shown(await open(app, path, ada.cookie))).toContain("approval-limit")
    expect((await post(app, path, fields, ada)).status).toBe(403)

    // One of them is an earlier approval of the same app.
    await sql`
      UPDATE api_tokens SET oauth_client_id = ${CLIENT_ID} WHERE oauth_client_id = ${clients[0]}
    `
    expect(await shown(await open(app, path, ada.cookie))).toContain("approval-replaces")
    // Several local apps can share one address, so a loopback approval replaces none.
    const local = await query({ redirect_uri: LOOPBACK })
    expect(await shown(await open(app, local, ada.cookie))).toContain("approval-limit")
    expect((await post(app, path, await formOf(app, path, ada), ada)).status).toBe(302)
  })
})

Deno.test("an app on the person's own computer is stored as one", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const ada = await person(sql, "ada@example.com")
    const path = await query({ redirect_uri: LOOPBACK })
    expect((await post(app, path, await formOf(app, path, ada), ada)).status).toBe(302)
    const [row] = await sql<{ oauthLoopback: boolean }[]>`SELECT oauth_loopback FROM api_tokens`
    expect(row.oauthLoopback).toBe(true)
  })
})

Deno.test("anonymous callers of /authorize, /token and /revoke are counted by address", async () => {
  await withSchema(async (sql) => {
    const path = await query()
    for (
      const send of [
        (app: App) => open(app, path),
        (app: App) => post(app, path, {}),
        (app: App) => redeem(app, "unknown"),
        (app: App) => post(app, "/revoke", { token: "unknown" }),
      ]
    ) {
      const app = await buildApp(sql, { limit: 2 })
      await send(app)
      expect((await send(app)).status).not.toBe(429)
      const limited = await send(app)
      expect(limited.status).toBe(429)
      expect(limited.headers.get("retry-after")).not.toBeNull()
    }
  })
})

Deno.test("password checks on the page spend the budget every password check has", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql, { strictLimit: 1 })
    const ada = await person(sql, "ada@example.com")
    const path = await query()
    const fields = await formOf(app, path, ada)
    const wrong = { ...fields, [APPROVAL_FIELDS.password]: "nope" }
    expect((await post(app, path, wrong, ada)).status).toBe(400)
    const spent = await post(app, path, fields, ada)
    expect(spent.status).toBe(429)
    expect(await shown(spent)).toContain("approval-error")
    expect(await written(sql)).toEqual(NOTHING)
  })
})

Deno.test("the discovery documents name the public addresses, and the admin host has none of it", async () => {
  await withSchema(async (sql) => {
    const app = await buildApp(sql)
    const server = await (await open(app, "/.well-known/oauth-authorization-server")).json()
    expect(server).toMatchObject({
      issuer: WEB_APP_URL,
      authorization_endpoint: `${WEB_APP_URL}/authorize`,
      token_endpoint: `${WEB_APP_URL}/token`,
      revocation_endpoint: `${WEB_APP_URL}/revoke`,
      code_challenge_methods_supported: ["S256"],
    })
    const resource = await open(app, "/.well-known/oauth-protected-resource/api/mcp")
    expect(await resource.json()).toMatchObject({
      resource: `${WEB_APP_URL}/api/mcp`,
      authorization_servers: [WEB_APP_URL],
    })
    for (
      const path of [
        await query(),
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-protected-resource/api/mcp",
      ]
    ) {
      expect((await open(app, path, "", "https://admin.example.com")).status).toBe(404)
    }
  })
})
