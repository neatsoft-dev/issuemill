import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { stub } from "@std/testing/mock"
import { Hono } from "hono"
import { createKvStore } from "@spy4x/platform/rate-limit"
import { ApiTokenAccess } from "@domain/api-tokens"
import { UserMFAStatus, UserRole } from "@domain/identity"
import type { LiveApiToken } from "@server/api-tokens/api-tokens.ts"
import type { EngineReader } from "@server/engine-overview/tools.ts"
import "@server/engine-settings/testing.ts"
import type { RunFilter } from "@server/engine-overview/read.ts"
import { apiError } from "../_testing/api-error.ts"
import { buildAuthData } from "../_testing/fake-auth.ts"
import type { APIContext } from "../_types.ts"
import { createTokenRateLimits } from "../middlewares/token-rate-limits.ts"
import { UNEXPECTED_ERROR_MESSAGE } from "../services/error-response.ts"
import { createMcpRoute } from "./mcp.ts"

/**
 * The MCP route with a stand-in token lookup and engine reader: who gets in, and what the
 * protocol and each tool answer. `tests/integration/mcp.integration.test.ts` runs it over real
 * tokens and real engine rows.
 */

const MCP = "http://app.example.com/api/mcp"
const OPERATOR = "tpl_operator0000000000000"
const VIEWER = "tpl_viewer000000000000000"
const RESOURCE_METADATA = "https://app.example.com/.well-known/oauth-protected-resource/api/mcp"
const RUN_ID = "019a0000-0000-7000-8000-000000000001"

function live(id: string, userId: number): LiveApiToken {
  return {
    id,
    userId,
    userMfa: UserMFAStatus.NOT_CONFIGURED,
    groupId: "019a0000-0000-7000-8000-0000000000aa",
    access: ApiTokenAccess.READ,
  }
}

const TOKENS = new Map([[OPERATOR, live("token-operator", 1)], [VIEWER, live("token-viewer", 2)]])
const ROLES = new Map([[1, UserRole.OPERATOR], [2, UserRole.VIEWER]])

function memoryKv() {
  const entries = new Map<string, unknown>()
  return createKvStore({
    backend: {
      get: (key) => Promise.resolve(entries.get(key)),
      set: (key, value) => Promise.resolve(void entries.set(key, value)),
      delete: (key) => Promise.resolve(void entries.delete(key)),
    },
  })
}

/** A reader that records each call and answers fixed rows. */
function fakeReader() {
  const calls: string[] = []
  const filters: RunFilter[] = []
  const spends: string[] = []
  const reader: EngineReader = {
    listRuns: (filter) => (calls.push(`listRuns`), filters.push(filter), Promise.resolve([])),
    getRun: (id) => (calls.push(`getRun ${id}`), Promise.resolve(null)),
    queue: (project, limit) => (
      calls.push(`queue ${project} ${limit}`), Promise.resolve({ counts: {}, open: [] })
    ),
    waiting: (project) => (
      calls.push(`waiting ${project}`),
        Promise.resolve({ rows: [], checkedAt: null, failures: [], signIns: [], heldGroups: [] })
    ),
    today: () => (calls.push(`today`), Promise.resolve(`2026-11-12`)),
    spend: (since, until) => {
      calls.push(`spend`)
      spends.push(`${since}..${until}`)
      const micros = since === until ? 1_500_000 : 4_250_000
      return Promise.resolve({ since, until, totalMicros: micros, days: [], projects: [] })
    },
  }
  return { reader, calls, filters, spends }
}

function buildApp(limit = 100) {
  const looked: (string | undefined)[] = []
  const refusals: string[] = []
  const stores = new Map<string, ReturnType<typeof memoryKv>>()
  const limits = createTokenRateLimits({
    windowMs: 60_000,
    limit,
    store: (name) => stores.get(name) ?? stores.set(name, memoryKv()).get(name)!,
    onStoreError: (error) => {
      throw error
    },
  })
  const fake = fakeReader()
  const readers: string[] = []
  const route = createMcpRoute({
    authenticate: (_c, presented) => {
      looked.push(presented)
      return Promise.resolve(TOKENS.get(presented ?? ``) ?? null)
    },
    roleOf: (userId) => Promise.resolve(ROLES.get(userId) ?? null),
    auditRefusal: (_c, tokenId, reason) => (
      refusals.push(`${tokenId} ${reason}`), Promise.resolve()
    ),
    resourceMetadataUrl: RESOURCE_METADATA,
    limitByIp: limits.failuresByIp,
    limitByToken: limits.byToken,
    reader: ({ userId, groupId }, role) => (
      readers.push(`${userId} ${groupId} ${role}`), Promise.resolve(fake.reader)
    ),
  })
  // A signed-in session, as a browser with a cookie would have: the route must not use it.
  const app = new Hono<APIContext>().basePath("/api")
  app.use("*", async (c, next) => {
    c.set("requestId", "req-test-1")
    c.set("auth", buildAuthData())
    await next()
  })
  app.route("/mcp", route)
  return { app, looked, refusals, readers, ...fake }
}

function headers(authorization?: string): Record<string, string> {
  return {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "x-real-ip": "198.51.100.7",
    cookie: "sessionIdToken=1:token",
    ...(authorization ? { authorization } : {}),
  }
}

let nextId = 1

function rpc(app: Hono<APIContext>, method: string, params?: unknown, auth = `Bearer ${OPERATOR}`) {
  return app.request(MCP, {
    method: "POST",
    headers: headers(auth),
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  })
}

interface RpcAnswer {
  result?: { content?: { type: string; text: string }[] } & Record<string, unknown>
  error?: { code: number; message: string }
}

async function call(app: Hono<APIContext>, name: string, args?: unknown): Promise<RpcAnswer> {
  const response = await rpc(app, "tools/call", { name, arguments: args })
  expect(response.status).toBe(200)
  return await response.json()
}

/** The JSON a tool answered as its one text content. */
async function toolJson(app: Hono<APIContext>, name: string, args?: unknown): Promise<unknown> {
  const answer = await call(app, name, args)
  expect(answer.error).toBeUndefined()
  return JSON.parse(answer.result!.content![0].text)
}

describe("MCP route", () => {
  describe("refuses every call without an operator's live token", () => {
    it("refuses a call without an Authorization header with 401 and a Bearer challenge", async () => {
      const { app, calls } = buildApp()
      const response = await app.request(MCP, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
      expect(response.status).toBe(401)
      expect(response.headers.get("www-authenticate"))
        .toBe(`Bearer realm="mcp", resource_metadata="${RESOURCE_METADATA}"`)
      expect((await apiError(response)).reason).toBe("TOKEN_INVALID")
      expect(calls).toEqual([])
    })

    it("refuses a call with only a session cookie, though the session is signed in", async () => {
      const { app, looked } = buildApp()
      const response = await app.request(MCP, { method: "POST", headers: headers(), body: "{}" })
      expect(response.status).toBe(401)
      expect(looked).toEqual([undefined])
    })

    it("refuses a malformed Authorization header or an unknown token with 401", async () => {
      const { app, calls } = buildApp()
      for (const auth of [`Basic ${btoa("a:b")}`, `Bearer`, `Bearer not-a-token`]) {
        const response = await rpc(app, "tools/list", undefined, auth)
        expect(response.status).toBe(401)
        expect(response.headers.get("www-authenticate")).toContain("Bearer")
      }
      expect(calls).toEqual([])
    })

    it("refuses a live token of an account below operator with 403 and audits it", async () => {
      const { app, refusals, calls } = buildApp()
      const response = await rpc(app, "tools/list", undefined, `Bearer ${VIEWER}`)
      expect(response.status).toBe(403)
      expect(response.headers.get("www-authenticate")).toContain(`error="insufficient_scope"`)
      expect((await apiError(response)).reason).toBe("TOKEN_SCOPE")
      expect(refusals).toEqual(["token-viewer scope"])
      expect(calls).toEqual([])
    })

    it("answers 429 with Retry-After once bad tokens spend the address's budget", async () => {
      const { app } = buildApp(2)
      for (let i = 0; i < 2; i++) {
        expect((await rpc(app, "tools/list", undefined, "Bearer tpl_guess")).status).toBe(401)
      }
      const limited = await rpc(app, "tools/list", undefined, "Bearer tpl_guess")
      expect(limited.status).toBe(429)
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0)
    })

    it("serves an operator's token from an address whose budget bad tokens spent", async () => {
      const { app } = buildApp(2)
      for (let i = 0; i < 3; i++) await rpc(app, "tools/list", undefined, "Bearer tpl_guess")
      expect((await rpc(app, "tools/list", undefined, "Bearer tpl_guess")).status).toBe(429)
      expect((await rpc(app, "tools/list")).status).toBe(200)
    })

    it("bounds a non-operator token's 403s by its own budget, not the address's", async () => {
      const { app, refusals } = buildApp(2)
      const asViewer = () => rpc(app, "tools/list", undefined, `Bearer ${VIEWER}`)
      expect((await asViewer()).status).toBe(403)
      expect((await asViewer()).status).toBe(403)
      expect((await asViewer()).status).toBe(429)
      expect(refusals).toEqual(["token-viewer scope", "token-viewer scope"])
      expect((await rpc(app, "tools/list", undefined, "Bearer tpl_guess")).status).toBe(401)
    })
  })

  describe("speaks MCP to an operator's token", () => {
    it("answers initialize with the server's name and its tools capability", async () => {
      const { app } = buildApp()
      const response = await rpc(app, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      })
      expect(response.status).toBe(200)
      const answer: RpcAnswer = await response.json()
      expect(answer.result!.serverInfo).toEqual({
        name: "issuemill",
        title: "Issuemill",
        version: "1.0.0",
      })
      expect(answer.result!.capabilities).toMatchObject({ tools: {} })
    })

    it("lists the five tools, each with an object JSON Schema", async () => {
      const { app } = buildApp()
      const answer: RpcAnswer = await (await rpc(app, "tools/list")).json()
      const tools = answer.result!.tools as {
        name: string
        description: string
        inputSchema: { type: string }
      }[]
      expect(tools.map((tool) => tool.name)).toEqual([
        "list_runs",
        "get_run",
        "queue",
        "needs_me",
        "spend",
      ])
      for (const tool of tools) expect(tool.inputSchema.type).toBe("object")
      expect(tools.find((tool) => tool.name === "queue")!.description)
        .toContain("limit 1 to 200 (default 50)")
    })

    it("reads for the token's owner and group by the owner's live role, read on each request", async () => {
      const { app, readers } = buildApp()
      await toolJson(app, "get_run", { id: RUN_ID })
      ROLES.set(1, UserRole.ADMIN)
      try {
        await toolJson(app, "get_run", { id: RUN_ID })
      } finally {
        ROLES.set(1, UserRole.OPERATOR)
      }
      const group = "019a0000-0000-7000-8000-0000000000aa"
      expect(readers).toEqual([`1 ${group} ${UserRole.OPERATOR}`, `1 ${group} ${UserRole.ADMIN}`])
    })

    it("passes list_runs filters to the reader with the default limit", async () => {
      const { app, filters } = buildApp()
      await toolJson(app, "list_runs", { project: "shop", since: "2026-11-01T00:00:00Z" })
      await toolJson(app, "list_runs", { limit: 100, status: "done" })
      expect(filters).toEqual([
        { project: "shop", since: new Date("2026-11-01T00:00:00Z"), limit: 20 },
        { status: "done", limit: 100 },
      ])
    })

    it("returns the first 50 queue items by default and counts all matches", async () => {
      const { app, reader } = buildApp()
      const open = Array.from({ length: 201 }, (_, i) => ({
        issue: `spy4x/seed#${i + 1}`,
        title: "Task",
        status: "queued",
        source: "plan",
        attempts: 0,
        reason: null,
        skipped: null,
        prs: [],
        waitsOn: [],
        blockers: [],
      }))
      const counts = { queued: open.length }
      reader.queue = (_, limit) => Promise.resolve({ counts, open: open.slice(0, limit) })
      const result = await toolJson(app, "queue") as { open: unknown[]; total: number }
      expect(result.open).toHaveLength(50)
      expect(result.open).toEqual(open.slice(0, 50))
      expect(result.total).toBe(201)
    })

    it("passes both queue limit bounds with and without a project", async () => {
      const { app, calls } = buildApp()
      await toolJson(app, "queue", { project: "seed", limit: 1 })
      await toolJson(app, "queue", { limit: 200 })
      expect(calls).toEqual(["queue seed 1", "queue null 200"])
    })

    it("answers get_run, queue and needs_me from the reader", async () => {
      const { app, calls } = buildApp()
      expect(await toolJson(app, "get_run", { id: RUN_ID })).toEqual({ run: null })
      expect(await toolJson(app, "queue", {})).toEqual({ counts: {}, open: [], total: 0 })
      expect(await toolJson(app, "needs_me", { project: "seed" })).toEqual({
        rows: [],
        checkedAt: null,
        failures: [],
        signIns: [],
        heldGroups: [],
      })
      expect(calls).toEqual([`getRun ${RUN_ID}`, `queue null 50`, `waiting seed`])
    })

    it("answers spend for today by default, in micros, with today's total", async () => {
      const { app, spends } = buildApp()
      expect(await toolJson(app, "spend")).toEqual({
        zone: "Asia/Ho_Chi_Minh",
        today: { day: "2026-11-12", micros: 1_500_000 },
        since: "2026-11-12",
        until: "2026-11-12",
        totalMicros: 1_500_000,
        days: [],
        projects: [],
      })
      expect(spends).toEqual(["2026-11-12..2026-11-12"])
    })

    it("reads today's total apart when spend covers a range up to today", async () => {
      const { app, spends } = buildApp()
      const answer = await toolJson(app, "spend", { since: "2026-11-01" }) as Record<
        string,
        unknown
      >
      expect(answer.totalMicros).toBe(4_250_000)
      expect(answer.today).toEqual({ day: "2026-11-12", micros: 1_500_000 })
      expect(spends).toEqual(["2026-11-01..2026-11-12", "2026-11-12..2026-11-12"])
    })
  })

  describe("answers bad arguments with an MCP error and reads nothing", () => {
    const BAD: [string, unknown][] = [
      ["list_runs", { limit: "5" }],
      ["list_runs", { limit: 0 }],
      ["list_runs", { limit: 101 }],
      ["list_runs", { limit: 2.5 }],
      ["list_runs", { since: "yesterday" }],
      ["list_runs", { since: "2026-W01" }],
      ["list_runs", { projekt: "seed" }],
      ["list_runs", { project: "x".repeat(10_000) }],
      ["get_run", {}],
      ["get_run", { id: "not-a-uuid" }],
      ["queue", { project: 7 }],
      ["queue", { limit: 0 }],
      ["queue", { limit: 201 }],
      ["queue", { limit: 1.5 }],
      ["queue", { limit: "5" }],
      ["queue", { limit: null }],
      ["queue", { limt: 1 }],
      ["needs_me", { limit: 1 }],
      ["needs_me", { project: "" }],
      ["spend", { since: "2026-02-30" }],
      ["spend", { since: "12/11/2026" }],
      ["spend", { since: "2026-11-12", until: "2026-11-11" }],
      ["spend", { since: "2025-01-01", until: "2026-11-12" }],
    ]
    for (const [name, args] of BAD) {
      it(`refuses ${name} ${JSON.stringify(args).slice(0, 60)}`, async () => {
        const { app, calls } = buildApp()
        const answer = await call(app, name, args)
        expect(answer.error?.code).toBe(-32602)
        expect(calls.filter((entry) => entry !== `today`)).toEqual([])
      })
    }

    it("refuses an unknown tool with an MCP error", async () => {
      const { app, calls } = buildApp()
      const answer = await call(app, "drop_tables", {})
      expect(answer.error).toEqual({
        code: -32602,
        message: expect.stringContaining("Unknown tool"),
      })
      expect(calls).toEqual([])
    })

    it("answers a tool's unexpected error with a generic message and logs the raw one", async () => {
      const { app, reader } = buildApp()
      const raw = `relation "engine_queue" does not exist`
      reader.queue = () => Promise.reject(new Error(raw))
      const logged = stub(console, "error")
      try {
        const answer = await call(app, "queue", {})
        expect(answer.error).toEqual({
          code: -32603,
          message: `MCP error -32603: ${UNEXPECTED_ERROR_MESSAGE}`,
        })
        expect(JSON.stringify(answer)).not.toContain(raw)
        expect(
          logged.calls.some((entry) =>
            entry.args.some((arg) => String(arg).includes(JSON.stringify(raw).slice(1, -1)))
          ),
        )
          .toBe(true)
      } finally {
        logged.restore()
      }
    })

    it("answers a batch of up to 100 calls one by one, one alone, and refuses 101 with -32600", async () => {
      const { app, calls } = buildApp(200)
      const batch = (size: number) =>
        app.request(MCP, {
          method: "POST",
          headers: headers(`Bearer ${OPERATOR}`),
          body: JSON.stringify(Array.from({ length: size }, (_, i) => ({
            jsonrpc: "2.0",
            id: i + 1,
            method: "tools/call",
            params: { name: "queue", arguments: {} },
          }))),
        })
      const answers = await (await batch(100)).json() as RpcAnswer[]
      expect(answers).toHaveLength(100)
      expect(calls).toHaveLength(100)
      // A batch of one gets its answer alone, not in an array, as docs/mcp.md says.
      const lone = await (await batch(1)).json()
      expect(Array.isArray(lone)).toBe(false)
      expect((lone as RpcAnswer).result?.content).toHaveLength(1)
      const refused = await batch(101)
      expect(refused.status).toBe(400)
      expect(((await refused.json()) as RpcAnswer).error?.code).toBe(-32600)
      expect(calls).toHaveLength(101)
    })

    it("charges one unit per call in a batch and refuses calls beyond the budget without running them", async () => {
      const batchReq = (
        app: Hono<APIContext>,
        body: unknown,
        auth = `Bearer ${OPERATOR}`,
      ) =>
        app.request(MCP, {
          method: "POST",
          headers: headers(auth),
          body: typeof body === "string" ? body : JSON.stringify(body),
        })
      const callItems = (size: number) =>
        Array.from({ length: size }, (_, i) => ({
          jsonrpc: "2.0",
          id: i + 1,
          method: "tools/call",
          params: { name: "queue", arguments: {} },
        }))

      // Single tools/call costs 1 unit.
      {
        const { app, calls } = buildApp(5)
        const res = await rpc(app, "tools/call", { name: "queue", arguments: {} })
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(calls).toHaveLength(1)
      }

      // Single tools/list costs 1 unit.
      {
        const { app } = buildApp(5)
        const res = await rpc(app, "tools/list")
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
      }

      // Batch of 1 costs 1 unit and returns its lone answer.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, callItems(1))
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(Array.isArray(await res.json())).toBe(false)
        expect(calls).toHaveLength(1)
      }

      // Batch of N within budget costs N units; only limit - N more single calls succeed.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, callItems(3))
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("2")
        expect(calls).toHaveLength(3)
        expect((await rpc(app, "tools/list")).status).toBe(200)
        expect((await rpc(app, "tools/list")).status).toBe(200)
        expect((await rpc(app, "tools/list")).status).toBe(429)
      }

      // Batch of N exactly filling remaining budget runs all N; next call returns 429.
      {
        const { app, calls } = buildApp(3)
        const res = await batchReq(app, callItems(3))
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("0")
        expect(calls).toHaveLength(3)
        const limited = await rpc(app, "tools/list")
        expect(limited.status).toBe(429)
        expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0)
      }

      // Batch exceeding remaining budget returns 429 with Retry-After and runs 0 calls.
      {
        const { app, calls } = buildApp(5)
        expect((await batchReq(app, callItems(3))).status).toBe(200)
        expect(calls).toHaveLength(3)
        const over = await batchReq(app, callItems(3))
        expect(over.status).toBe(429)
        expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0)
        expect(over.headers.get("ratelimit-remaining")).toBe("0")
        expect(calls).toHaveLength(3)
      }

      // Batch larger than the total limit returns 429 with Retry-After and runs 0 calls.
      {
        const { app, calls } = buildApp(5)
        const over = await batchReq(app, callItems(6))
        expect(over.status).toBe(429)
        expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0)
        expect(over.headers.get("ratelimit-remaining")).toBe("0")
        expect(calls).toHaveLength(0)
      }

      // Batch of mixed methods (tools/list + tools/call) costs N units.
      {
        const { app, calls } = buildApp(5)
        const mixed = [
          { jsonrpc: "2.0", id: 1, method: "tools/list" },
          { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "queue", arguments: {} } },
          { jsonrpc: "2.0", id: 3, method: "tools/list" },
        ]
        const res = await batchReq(app, mixed)
        expect(res.status).toBe(200)
        expect(res.headers.get("ratelimit-remaining")).toBe("2")
        expect(calls).toHaveLength(1)
      }

      // Oversized batch (101 items) returns 400 -32600, runs 0 calls, costs 1 unit.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, callItems(101))
        expect(res.status).toBe(400)
        expect(((await res.json()) as RpcAnswer).error?.code).toBe(-32600)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(calls).toHaveLength(0)
      }

      // Empty batch ([]) costs 1 unit and runs 0 calls.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, [])
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(calls).toHaveLength(0)
      }

      // Invalid JSON body returns 400 -32700 and costs 1 unit.
      {
        const { app } = buildApp(5)
        const res = await batchReq(app, "{not json")
        expect(res.status).toBe(400)
        expect(((await res.json()) as RpcAnswer).error?.code).toBe(-32700)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
      }

      // Body over 64 KiB returns 413 before parsing and costs 1 unit.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "queue", arguments: { project: "x".repeat(70_000) } },
        })
        expect(res.status).toBe(413)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(calls).toHaveLength(0)
      }

      // Non-POST request (GET/DELETE) costs 1 unit.
      {
        const { app } = buildApp(5)
        const get = await app.request(MCP, {
          method: "GET",
          headers: headers(`Bearer ${OPERATOR}`),
        })
        expect(get.headers.get("ratelimit-remaining")).toBe("4")
        const del = await app.request(MCP, {
          method: "DELETE",
          headers: headers(`Bearer ${OPERATOR}`),
        })
        expect(del.headers.get("ratelimit-remaining")).toBe("3")
      }

      // Non-operator token (403 TOKEN_SCOPE) with batch body spends 1 unit, not batch units.
      {
        const { app, calls } = buildApp(5)
        const res = await batchReq(app, callItems(4), `Bearer ${VIEWER}`)
        expect(res.status).toBe(403)
        expect(res.headers.get("ratelimit-remaining")).toBe("4")
        expect(calls).toHaveLength(0)
      }
    })

    it("answers a body that is not JSON with a parse error", async () => {
      const { app } = buildApp()
      const response = await app.request(MCP, {
        method: "POST",
        headers: headers(`Bearer ${OPERATOR}`),
        body: "{not json",
      })
      expect(response.status).toBe(400)
      expect(((await response.json()) as RpcAnswer).error?.code).toBe(-32700)
    })

    it("refuses a body over 64 KiB with 413 before parsing it", async () => {
      const { app, calls } = buildApp()
      const response = await app.request(MCP, {
        method: "POST",
        headers: headers(`Bearer ${OPERATOR}`),
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "queue",
            arguments: { project: "x".repeat(70_000) },
          },
        }),
      })
      expect(response.status).toBe(413)
      expect(calls).toEqual([])
    })
  })
})
