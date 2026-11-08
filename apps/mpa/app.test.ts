import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App, asset, setStaticFiles } from "@spy4x/preact-server"
import { h } from "preact"
import {
  pageMiddleware,
  securityHeadersMiddleware,
  staticFilesMiddleware,
  UNVERSIONED_FILE_CACHE,
} from "./middleware.ts"
import type { MpaConfig } from "./config.ts"
import type { State } from "./utils.ts"

const config: MpaConfig = {
  apiUrl: "http://api:8000",
  webAppOrigin: "https://app.example.com",
  apiOrigin: "https://app.example.com",
}
const sameOrigin = { origin: config.webAppOrigin, "sec-fetch-site": "same-origin" }
const info = {
  remoteAddr: { transport: "tcp", hostname: "192.0.2.7", port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

/** A fake API that answers every call with `answer()` and records each request's JSON body. */
function fakeApi(answer: (path: string, method: string) => Response) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    const text = await request.text()
    calls.push({ method: request.method, path, body: text ? JSON.parse(text) : null })
    return answer(path, request.method)
  }
  return { calls, fetch: fetch as typeof globalThis.fetch }
}

/** The page middleware around one page and one post that reaches the API. */
function appWith(fetch: typeof globalThis.fetch) {
  return new App<State>()
    .use(pageMiddleware(config, fetch))
    .get("/page", (ctx) => ctx.html("<p>page</p>"))
    .post("/act", async (ctx) => {
      await ctx.state.api.call("POST", "/api/act")
      return new Response(null, { status: 204 })
    })
    .handler()
}

/** Runs `run` and returns every line it wrote with `console.error`, as text. */
async function errorLog(run: () => Promise<void>): Promise<string[]> {
  const logged: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "))
  try {
    await run()
  } finally {
    console.error = original
  }
  return logged
}

function formPost(path: string, fields: Record<string, string>, headers = sameOrigin): Request {
  return new Request(`${config.webAppOrigin}${path}`, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
  })
}

describe("pageMiddleware", () => {
  it("refuses a post another site sends before the API hears of it", async () => {
    const { calls, fetch } = fakeApi(() => Response.json({}))

    const response = await appWith(fetch)(
      formPost("/act", {}, { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }),
      info,
    )

    expect(response.status).toBe(403)
    expect(calls).toEqual([])
  })

  it("lets the site's own post through to the API", async () => {
    const { calls, fetch } = fakeApi(() => Response.json({}))

    const response = await appWith(fetch)(formPost("/act", {}), info)

    expect(response.status).toBe(204)
    expect(calls.map((call) => call.path)).toEqual(["/api/act"])
  })

  it("lets a same-origin post under no-referrer through, whose origin is null", async () => {
    const { calls, fetch } = fakeApi(() => Response.json({}))

    const response = await appWith(fetch)(
      formPost("/act", {}, { origin: "null", "sec-fetch-site": "same-origin" }),
      info,
    )

    expect(response.status).toBe(204)
    expect(calls).toHaveLength(1)
  })

  it("lets a browser keep a page but revalidate it before showing it again", async () => {
    const { fetch } = fakeApi(() => Response.json({}))

    const response = await appWith(fetch)(new Request(`${config.webAppOrigin}/page`), info)

    expect(response.headers.get("cache-control")).toBe("no-cache")
  })
})

describe("securityHeadersMiddleware", () => {
  /** The app as `main.ts` builds it: the security headers first, then the page middleware. */
  async function securedApp(appConfig = config) {
    const { fetch } = fakeApi(() => Response.json({}))
    return new App<State>()
      .use(await securityHeadersMiddleware(appConfig))
      .use(pageMiddleware(appConfig, fetch))
      .get("/page", (ctx) => ctx.html("<p>page</p>"))
      .get("/rendered", (ctx) => ctx.render(h("p", null, "page")))
      .get("/broken", () => {
        throw new Error("a route failed")
      })
      .handler()
  }

  const policy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; " +
    "frame-ancestors 'none'"

  function expectSecurityHeaders(response: Response) {
    expect(response.headers.get("content-security-policy")).toBe(policy)
    expect(response.headers.get("x-content-type-options")).toBe("nosniff")
    expect(response.headers.get("referrer-policy")).toBe("no-referrer")
    expect(response.headers.get("x-frame-options")).toBe("DENY")
    expect(response.headers.get("strict-transport-security")).toBe(
      "max-age=15552000; includeSubDomains",
    )
  }

  it("sends the policy, nosniff, no-referrer, the frame ban and HSTS with a page", async () => {
    const response = await (await securedApp())(new Request(`${config.webAppOrigin}/page`), info)

    expect(response.status).toBe(200)
    expectSecurityHeaders(response)
    expect(response.headers.get("cache-control")).toBe("no-cache")
  })

  it("sends a rendered page the same policy, with no inline script to allow (#623)", async () => {
    const response = await (await securedApp())(
      new Request(`${config.webAppOrigin}/rendered`),
      info,
    )

    expect(await response.text()).not.toMatch(/<script(?![^>]*type="application\/json")[^>]*>[^<]/)
    expectSecurityHeaders(response)
    expect(response.headers.get("cache-control")).toBe("no-cache")
  })

  it("sends them with the 404 of an unknown address, inside the site's frame", async () => {
    const response = await (await securedApp())(new Request(`${config.webAppOrigin}/nope`), info)

    expect(response.status).toBe(404)
    expectSecurityHeaders(response)
    const page = await response.text()
    expect(page).toContain("Page not found")
    expect(page).toContain(`data-e2e="site-brand"`)
  })

  it("sends them with the 500 of a route that throws, inside the site's frame, and logs the error with the path but not the query", async () => {
    let response = new Response()
    const logged = await errorLog(async () => {
      response = await (await securedApp())(
        new Request(`${config.webAppOrigin}/broken?token=token-from-the-link`),
        info,
      )
    })

    expect(response.status).toBe(500)
    expectSecurityHeaders(response)
    expect(response.headers.get("cache-control")).toBe("no-cache")
    const page = await response.text()
    expect(page).toContain("Something went wrong")
    expect(page).toContain(`data-e2e="site-brand"`)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toContain("GET /broken failed")
    expect(logged[0]).toContain("a route failed")
    expect(logged[0]).not.toContain("token-from-the-link")
  })

  it("sends them with the refusal of a post from another site", async () => {
    const response = await (await securedApp())(
      formPost("/page", {}, { origin: "https://attacker.example", "sec-fetch-site": "cross-site" }),
      info,
    )

    expect(response.status).toBe(403)
    expectSecurityHeaders(response)
  })

  it("keeps every source to its own origin on a website with its own domain", async () => {
    const website = { ...config, webAppOrigin: "https://www.example.com" }

    const response = await (await securedApp(website))(
      new Request(`${website.webAppOrigin}/page`),
      info,
    )

    expect(response.headers.get("content-security-policy")).toBe(policy)
  })

  it("allows the Umami origin to load its tracker and take its events, and nothing more", async () => {
    const analytics = { origin: "https://stats.example.com", websiteId: "site" }

    const response = await (await securedApp({ ...config, analytics }))(
      new Request(`${config.webAppOrigin}/page`),
      info,
    )

    expect(response.headers.get("content-security-policy")).toBe(
      policy
        .replace("script-src 'self'", "script-src 'self' https://stats.example.com")
        .replace("connect-src 'self'", "connect-src 'self' https://stats.example.com"),
    )
  })
})

describe("an MPA on its own domain", () => {
  const ownDomain = { ...config, webAppOrigin: "https://www.example.com" }

  /** An app whose one action calls the API, with a fake API that records each call's headers. */
  function ownDomainApp() {
    const seen: Headers[] = []
    const fetch = (input: string | URL | Request, init?: RequestInit) => {
      seen.push(new Request(input, init).headers)
      return Promise.resolve(Response.json({}))
    }
    const handler = new App<State>()
      .use(pageMiddleware(ownDomain, fetch as typeof globalThis.fetch))
      .post("/act", async (ctx) => {
        await ctx.state.api.call("POST", "/api/act")
        return new Response(null, { status: 204 })
      })
      .handler()
    const post = (headers: Record<string, string>) =>
      handler(new Request(`${ownDomain.webAppOrigin}/act`, { method: "POST", headers }), info)
    return { seen, post }
  }

  it("presents its own posts to the API as coming from the API's origin", async () => {
    const { seen, post } = ownDomainApp()

    const response = await post({ origin: ownDomain.webAppOrigin, "sec-fetch-site": "same-origin" })

    expect(response.status).toBe(204)
    expect(seen[0].get("origin")).toBe(ownDomain.apiOrigin)
    expect(seen[0].get("sec-fetch-site")).toBe("same-origin")
  })

  it("refuses a post from the API's origin before calling the API", async () => {
    const { seen, post } = ownDomainApp()

    const response = await post({ origin: ownDomain.apiOrigin, "sec-fetch-site": "same-origin" })

    expect(response.status).toBe(403)
    expect(seen).toEqual([])
  })

  it("passes an origin of null on unchanged for the API to judge", async () => {
    const { seen, post } = ownDomainApp()

    await post({ origin: "null", "sec-fetch-site": "same-origin" })

    expect(seen[0].get("origin")).toBe("null")
  })
})

describe("staticFilesMiddleware", () => {
  /** An app in production mode whose build holds one static file, `/shots/home.webp`. */
  function staticApp() {
    setStaticFiles({
      root: ".",
      files: {
        "/shots/home.webp": { filePath: "home.webp", hash: "home", contentType: "image/webp" },
      },
      fs: {
        open: (path) =>
          Promise.resolve(
            path === "./home.webp"
              ? { size: 4, body: new Blob([new Uint8Array(4)]).stream(), close: () => {} }
              : null,
          ),
      },
    })
    const app = new App<State>().use(staticFilesMiddleware())
    return app.handler()
  }

  it("sends a file whose address carries the build id as immutable for a year", async () => {
    const response = await staticApp()(
      new Request(`${config.webAppOrigin}${asset("/shots/home.webp")}`),
      info,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
  })

  it("sends a file whose address has no build id for an hour, never as immutable", async () => {
    const response = await staticApp()(
      new Request(`${config.webAppOrigin}/shots/home.webp`),
      info,
    )

    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe(UNVERSIONED_FILE_CACHE)
    expect(UNVERSIONED_FILE_CACHE).toBe("public, max-age=3600")
  })
})
