import { expect } from "@std/expect"
import { Hono } from "hono"
import type { APIContext } from "../_types.ts"
import { mountTokenApi, type TokenApiMount } from "./mount-token-api.ts"

Deno.test("/v1/mcp never looks up an app's approval, which opens /mcp alone", async () => {
  const lookups: string[] = []
  // A tagged template: the only way the verifier of approvals reaches the database.
  const sql = Object.assign((strings: TemplateStringsArray) => {
    lookups.push(strings.join(`?`))
    return Promise.resolve([])
  }, { reserve: () => Promise.reject(new Error(`no connection is reserved here`)) })
  const app = new Hono<APIContext>().basePath(`/api`)
  const pass: TokenApiMount["limitByToken"] = async (_c, next) => await next()
  const { authenticateGrant } = mountTokenApi(
    app,
    {
      sql,
      webAppUrl: `https://app.example.com`,
      tokens: { authenticate: () => Promise.resolve(null) },
      rateLimits: { normal: pass, strictByUser: pass },
      limitByIp: pass,
      resources: [],
      limitByToken: pass,
      reportError: (_c: unknown, error: unknown) => {
        throw error
      },
    } as unknown as TokenApiMount,
  )

  const response = await app.request(`/api/v1/mcp`, {
    method: `POST`,
    headers: { authorization: `Bearer an-app-s-access-token` },
  })
  expect(response.status).toBe(401)
  // An OAuth hint here would send a client to an approval this endpoint never accepts.
  expect(response.headers.get(`www-authenticate`)).toBe(`Bearer realm="api"`)
  expect(lookups).toEqual([])

  // The same token presented where approvals count does reach the database.
  await authenticateGrant(undefined as never, `an-app-s-access-token`).catch(() => null)
  expect(lookups).not.toEqual([])
})
