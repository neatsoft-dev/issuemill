import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Features from "./routes/[[lang]]/features.tsx"
import { handler as feature } from "./routes/[[lang]]/features/[slug].tsx"
import { FEATURE_PAGES, FEATURES } from "./features-data.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { pageMiddleware } from "./middleware.ts"
import { SITE_NAME } from "./brand.ts"
import type { State } from "./utils.ts"

const config = {
  apiUrl: "http://api:8000",
  webAppOrigin: "https://www.example.com",
  apiOrigin: "https://app.example.com",
}
const site = config.webAppOrigin
const info = {
  remoteAddr: { transport: "tcp", hostname: "192.0.2.7", port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** The features pages behind the website's middleware, with the newsletter on or off. */
function appWith(newsletter: boolean, blog = false) {
  return new App<State>()
    .use(
      pageMiddleware(config, () => Promise.reject(new Error("called the API")), () => newsletter),
    )
    .use((ctx) => {
      ctx.state.blog = blog
      return ctx.next()
    })
    .appWrapper(view(AppWrapper))
    .layout("*", view(Layout))
    .route("/features", { component: view(Features) })
    .route("/:lang/features", { component: view(Features) })
    .get("/features/:slug", feature.GET!)
    .get("/:lang/features/:slug", feature.GET!)
    .handler()
}
const handler = appWith(false)

async function get(path: string, app = handler) {
  const response = await app(new Request(`${site}${path}`), info)
  return { status: response.status, html: await response.text() }
}

/** The text of the page's `<h1>`, tags removed. */
function headingOne(html: string): string | undefined {
  return html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, "").trim()
}

/** The `<main>` element of the page, with its content. */
function main(html: string): string {
  return html.match(/<main\b[\s\S]*?<\/main>/)?.[0] ?? ``
}

/** Every `href` inside `html`. */
function hrefs(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((match) => match[1])
}

/** The entities of the page's JSON-LD `@graph`. */
function jsonLdGraph(html: string): Record<string, unknown>[] {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .flatMap((match) => JSON.parse(match[1])["@graph"])
}

/** HTML text as a page shows it: `'` and `"` unescaped. */
function unescape(html: string): string {
  return html.replaceAll("&#39;", "'").replaceAll("&quot;", `"`).replaceAll("&amp;", "&")
}

describe("the features page", () => {
  for (const language of SITE_LANGUAGES) {
    it(`shows every feature as a section in ${language}, and links each feature page in ${language}`, async () => {
      const t = siteTranslator(language)
      const { status, html } = await get(localePath(language, "/features"))

      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(t.t(`FeaturesHero.title`, { site: SITE_NAME })))
      const text = unescape(main(html))
      for (const { id, title } of FEATURES) {
        expect(text, id).toContain(`id="${id}"`)
        expect(text, id).toContain(t.t(title))
      }
      const pages = FEATURE_PAGES.map(({ page }) => localePath(language, `/features/${page.slug}`))
      expect(hrefs(main(html)).filter((href) => href.includes("/features/"))).toEqual(pages)
    })
  }

  it("is linked from the header and the footer in the page's language", async () => {
    const { html } = await get("/de/features")
    const label = siteTranslator(`de`).t(`SiteNav.features`)
    const linked = (part: string) =>
      [...(html.match(new RegExp(`<${part}\\b[\\s\\S]*?</${part}>`))?.[0] ?? ``)
        .matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)]
        .filter((match) => match[2].replace(/<[^>]+>/g, "").trim() === label)
        .map((match) => match[1])

    // The header draws its links twice: in its bar and in its menu for narrow screens.
    expect(new Set(linked("header"))).toEqual(new Set(["/de/features"]))
    expect(linked("footer")).toEqual(["/de/features"])
  })

  it("says what is not built yet and offers no sign-up, demo, trial or source link", async () => {
    const { html } = await get("/features")
    const content = main(html)

    expect(content).toContain(`data-e2e="features-not-yet"`)
    expect(content).toContain("There is no installer, no image and no public source yet.")
    expect(content).not.toMatch(/github\.com|\/sign-up|\/try\b|demo|app\.example\.com/i)
  })

  it("offers the newsletter while it is on, else the blog while it has a post, else nothing", async () => {
    const on = main((await get("/de/features", appWith(true, true))).html)
    const blog = main((await get("/de/features", appWith(false, true))).html)
    const off = main((await get("/de/features")).html)

    const follow = (html: string) =>
      hrefs(html.match(/<a\b[^>]*data-e2e="features-follow"[^>]*>/)?.[0] ?? ``)
    expect(follow(on)).toEqual(["/de/subscribe"])
    expect(follow(blog)).toEqual(["/de/blog"])
    expect(off).not.toContain(`features-follow`)
  })

  it("describes the software, its features and its questions in its structured data", async () => {
    const graph = jsonLdGraph((await get("/features")).html)
    const english = siteTranslator(`en`)

    const software = graph.find((entity) => String(entity["@id"]).endsWith("/#software"))
    expect(software?.featureList).toEqual(FEATURES.map(({ title }) => english.t(title)))
    const faq = graph.find((entity) => entity["@type"] === "FAQPage")
    expect((faq?.mainEntity as unknown[]).length).toBe(3)
  })
})

describe("a feature page", () => {
  for (const { title, page } of FEATURE_PAGES) {
    for (const language of [`en`, `de`, `ar`] as const) {
      it(`answers /features/${page.slug} in ${language} with its heading, answer and trail back to the features`, async () => {
        const t = siteTranslator(language)
        const { status, html } = await get(localePath(language, `/features/${page.slug}`))

        expect(status).toBe(200)
        expect(headingOne(html)).toBe(unescape(t.t(page.h1)))
        expect(unescape(html)).toContain(t.t(page.answer, { site: SITE_NAME }))
        const trail = graphOf(html, "BreadcrumbList")?.itemListElement as { name: string }[]
        expect(trail.map(({ name }) => name)).toEqual([
          SITE_NAME,
          t.t(`SiteNav.features`),
          t.t(title),
        ])
        expect(hrefs(main(html))).toContain(localePath(language, `/features`))
      })
    }
  }

  it("names every language version of itself and its questions in its structured data", async () => {
    const { html } = await get(`/features/issue-queue`)

    for (const language of SITE_LANGUAGES) {
      expect(html).toContain(
        `hreflang="${language}" href="${site}${localePath(language, `/features/issue-queue`)}"`,
      )
    }
    const faq = graphOf(html, "FAQPage")?.mainEntity as { name: string }[]
    expect(faq.map(({ name }) => name)).toEqual([
      "Can a model decide what runs next?",
      "What happens to a blocked issue?",
    ])
  })

  it("links no source, demo or sign-up from its content", async () => {
    for (const { page } of FEATURE_PAGES) {
      const { html } = await get(`/features/${page.slug}`)

      expect(main(html), page.slug).not.toMatch(/github\.com|\/sign-up|\/try\b|app\.example\.com/)
    }
  })

  for (const slug of [`no-such-feature`, `constructor`]) {
    it(`answers 404 for /features/${slug}, kept out of search, with the way to every feature`, async () => {
      const { status, html } = await get(`/de/features/${slug}`)

      expect(status).toBe(404)
      expect(html).toContain(`<meta name="robots" content="noindex`)
      expect(hrefs(main(html))).toContain(`/de/features`)
    })
  }
})

/** The JSON-LD entity of `type` on the page. */
function graphOf(html: string, type: string): Record<string, unknown> | undefined {
  return jsonLdGraph(html).find((entity) => entity["@type"] === type)
}
