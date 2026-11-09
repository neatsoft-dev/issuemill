import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Home, { HOME_HEAD } from "./routes/index.tsx"
import { handler as robots } from "./routes/robots.txt.ts"
import { handler as theme } from "./routes/theme.js.ts"
import { handler as sitemap } from "./routes/sitemap.xml.ts"
import { pageMiddleware } from "./middleware.ts"
import { REPOSITORY_URL } from "./site.tsx"
import { HIRE_PAGE_URL } from "./hire.ts"
import { SITE_PAGES } from "./pages.ts"
import { localePath, SITE_LANGUAGES } from "./languages.ts"
import type { MpaConfig } from "./config.ts"
import type { State } from "./utils.ts"

/** The website on its own domain, so a link to the website and a link to the SPA differ. */
const config = {
  apiUrl: "http://api:8000",
  webAppOrigin: "https://www.example.com",
  apiOrigin: "https://app.example.com",
}
const site = config.webAppOrigin
const spa = config.apiOrigin
const info = {
  remoteAddr: { transport: "tcp", hostname: "192.0.2.7", port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

const neverCalled = () => Promise.reject(new Error("the website called the API"))

/** A page component, typed for `App.route`: `define.page` types its props for one handler. */
const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** The website's pages behind its middleware and its `_app` document, as in production. */
function siteWith(siteConfig: MpaConfig = config, newsletter = false) {
  return new App<State>()
    .use(pageMiddleware(siteConfig, neverCalled, () => newsletter))
    .appWrapper(view(AppWrapper))
    .layout("*", view(Layout))
    .get("/robots.txt", robots.GET!)
    .get("/theme.js", theme.GET!)
    .get("/sitemap.xml", sitemap.GET!)
    .route("/", { component: view(Home) })
    .route("/:lang", { component: view(Home) })
    .handler()
}
const handler = siteWith()
/** The same website with mail subscriptions on. */
const withNewsletter = siteWith(config, true)
/** The same website counting visits in a Umami. */
const UMAMI = {
  origin: "https://stats.example.com",
  websiteId: "0199f1a2-0000-7000-8000-000000000001",
}
const withAnalytics = siteWith({ ...config, analytics: UMAMI })

async function page(path: string, app = handler): Promise<{ status: number; html: string }> {
  const response = await app(new Request(`${site}${path}`), info)
  return { status: response.status, html: await response.text() }
}

/** The `<a>` whose text is `text`, or `undefined`: its whole opening tag, to read `href` from. */
function linksNamed(html: string, text: string): string[] {
  return [...html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)]
    .filter((match) => match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() === text)
    .map((match) => match[0])
}

function linkNamed(html: string, text: string): string | undefined {
  return linksNamed(html, text)[0]
}

function hrefOf(tag: string | undefined): string | undefined {
  return tag?.match(/href="([^"]*)"/)?.[1]
}

function headingOne(html: string): string | undefined {
  return html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim()
}

/** The `content` of the `<meta>` whose `property` or `name` is `key`. */
function metaContent(html: string, key: string): string | undefined {
  return html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)"`))?.[1]
    .replaceAll("&quot;", `"`).replaceAll("&#39;", "'").replaceAll("&amp;", "&")
}

/** The entities of the page's JSON-LD `@graph`, or none when the page has no structured data. */
function jsonLdGraph(html: string): Record<string, unknown>[] {
  const scripts = [
    ...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g),
  ]
  return scripts.flatMap((match) => JSON.parse(match[1])["@graph"])
}

describe("the public website", () => {
  it("answers the home page with what Ringmaster is, the sign-in and source links and its head tags", async () => {
    const { status, html } = await page("/")

    expect(status).toBe(200)
    expect(headingOne(html)).toBe("Every headless Claude Code run, live in one panel")
    // The header, the hero and the footer each have one.
    expect(linksNamed(html, "Sign in").map(hrefOf)).toEqual(Array(3).fill(`${spa}/sign-in`))
    expect(hrefOf(linkNamed(html, "View the source"))).toBe(REPOSITORY_URL)
    expect(html).toContain(`<title>${HOME_HEAD.title}</title>`)
    expect(html).toContain(`<link rel="canonical" href="${site}/"`)
    expect(metaContent(html, "description")).toBe(HOME_HEAD.description)
    expect(html.match(/<title>/g)).toHaveLength(1)
  })

  it("keeps a marked place for the demo video and plays no video until one is recorded", async () => {
    const { html } = await page("/")

    expect(html).toContain(`data-e2e="home-demo-slot"`)
    expect(html).toContain("A short video of the panel will be here soon.")
    expect(html).not.toContain("<video")
  })

  it("offers teams Anton's help after the demo, from a home page band and the footer, both linking to his booking page", async () => {
    const { html } = await page("/")
    const band = html.slice(
      html.indexOf(`aria-labelledby="team-title"`),
      html.indexOf("</section>", html.indexOf(`aria-labelledby="team-title"`)),
    )
    const footer = html.slice(html.indexOf("<footer"))
    const href = HIRE_PAGE_URL.replaceAll("&", "&amp;")

    expect(HIRE_PAGE_URL).toBe(
      "https://antonshubin.com/book?utm_source=ringmaster&utm_medium=referral&utm_campaign=team-ai-workflow",
    )
    expect(html.indexOf(`data-e2e="home-demo-slot"`)).toBeLessThan(html.indexOf(`id="team-title"`))
    expect(band).toContain("Want your team to work this way?")
    expect(hrefOf(linkNamed(band, "Talk to me about your team (opens antonshubin.com)"))).toBe(href)
    expect(band).toContain(`data-umami-event="hire-me"`)
    expect(hrefOf(linkNamed(footer, "Work with Anton (opens antonshubin.com)"))).toBe(href)
  })

  it("names no other product and no prices, and no newsletter or blog while both are off", async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, "/"))

      expect(html, language).not.toMatch(/\bSeed\b|seedsaas|\$\d|newsletter|subscribe|\/blog/i)
    }
  })

  it("shows the newsletter form in the home page's footer while subscriptions are on, posting to the subscribe page", async () => {
    const { html } = await page("/", withNewsletter)
    const footer = html.slice(html.indexOf("<footer"))

    expect(footer).toContain(`<form method="post" action="/subscribe"`)
    expect(footer).toContain(`data-e2e="footer-subscribe-email"`)
    expect((await page("/")).html).not.toContain(`action="/subscribe"`)
  })

  it("keeps every title within 60 characters, naming Ringmaster once, and every description within 155", async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, "/"))
      const title = html.match(/<title>([^<]*)<\/title>/)![1].replaceAll("&#39;", "'")
      const description = metaContent(html, "description")!

      expect(title.length, `${language}: ${title}`).toBeLessThanOrEqual(60)
      expect(title.match(/Ringmaster/g), `${language}: ${title}`).toHaveLength(1)
      expect(description.length, `${language}: ${description}`).toBeLessThanOrEqual(155)
    }
  })

  it("gives the page the Ringmaster mark as its tab icon and the canvas of the page's palette as its theme colour", async () => {
    const { html } = await page("/")

    expect(html).toContain(`<link rel="icon" type="image/svg+xml" href="/favicon.svg"`)
    expect(html).toContain(
      `<meta name="theme-color" content="#f3f4f6" media="not all and (prefers-color-scheme: dark) and (scripting: enabled)"`,
    )
    expect(html).toContain(
      `<meta name="theme-color" content="#080b10" media="(prefers-color-scheme: dark) and (scripting: enabled)"`,
    )
  })

  it("starts the page with a link that skips to the main content, then one header, main and footer", async () => {
    const { html } = await page("/")
    const body = html.slice(html.indexOf("<body"))

    expect(body.match(/<a\b[^>]*>/)?.[0]).toContain(`href="#main"`)
    expect(linkNamed(body, "Skip to content")).toContain(`href="#main"`)
    expect(body.match(/<main\b[^>]*>/g)).toEqual([
      `<main id="main" tabindex="-1" class="outline-none">`,
    ])
    expect(body.slice(0, body.indexOf("<main")).match(/<header\b/g)).toHaveLength(1)
    expect(body.slice(body.indexOf("</main>")).match(/<footer\b/g)).toHaveLength(1)
  })

  it("describes the home page as the site about one software entity with its source code", async () => {
    const { html } = await page("/")
    const graph = jsonLdGraph(html)
    const software = graph.find((entity) => entity["@id"] === `${site}/#software`)

    expect(software?.name).toBe("Ringmaster")
    expect(software?.codeRepository).toBe(REPOSITORY_URL)
    expect(graph.find((entity) => entity["@type"] === "WebSite")?.about).toEqual({
      "@id": `${site}/#software`,
    })
  })

  it("serves the theme script from its own origin, as the content security policy requires", async () => {
    const { html } = await page("/")
    const response = await handler(new Request(`${site}/theme.js`), info)

    expect(html).toMatch(/<head>[\s\S]*<script src="\/theme.js"[^>]*><\/script>[\s\S]*<\/head>/)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(await response.text()).toContain("prefers-color-scheme")
  })

  it("names each AI search bot in robots.txt with the same rules as every other crawler, and the sitemap", async () => {
    const response = await handler(new Request(`${site}/robots.txt`), info)
    const text = await response.text()

    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    // The pages a mailed link opens are kept out; everything else is open.
    const rules = "Disallow: /subscribe/confirm\nDisallow: /unsubscribe\nAllow: /\n"
    for (const agent of ["*", "OAI-SearchBot", "PerplexityBot", "Claude-SearchBot", "Bingbot"]) {
      expect(text, agent).toContain(`User-agent: ${agent}\n${rules}`)
    }
    expect(text).not.toMatch(/Disallow: \/\n/)
    expect(text).toContain(`Sitemap: ${site}/sitemap.xml`)
  })

  it("lists the home page in the sitemap once per language, and the newsletter page only while subscriptions are on", async () => {
    const locsOf = async (app: typeof handler) => {
      const response = await app(new Request(`${site}/sitemap.xml`), info)
      expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
      return [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    }
    const addresses = (paths: string[]) =>
      paths.flatMap((path) =>
        SITE_LANGUAGES.map((language) => `${site}${localePath(language, path)}`)
      )

    expect(await locsOf(handler)).toEqual(addresses(["/"]))
    expect(await locsOf(withNewsletter)).toEqual(addresses(["/", "/subscribe"]))
    expect(SITE_PAGES.map(({ path }) => path)).toEqual(["/", "/subscribe"])
  })

  it("loads no tracker and no script of its own while analytics is off", async () => {
    const { html } = await page("/")

    expect(html).not.toContain("script.js")
    expect(html).not.toContain("/analytics.js")
  })

  it("loads Umami's tracker, counting only on its own host and honouring Do Not Track, then its own events", async () => {
    const { html } = await page("/", withAnalytics)

    const tracker = html.match(/<script[^>]*src="https:\/\/stats\.example\.com\/script\.js"[^>]*>/)
      ?.[0]
    expect(tracker).toContain(`data-website-id="${UMAMI.websiteId}"`)
    expect(tracker).toContain(`data-domains="www.example.com"`)
    expect(tracker).toContain(`data-do-not-track="true"`)
    expect(html.indexOf("stats.example.com/script.js")).toBeLessThan(html.indexOf("/analytics.js"))
  })
})
