import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Compare from "./routes/[[lang]]/compare.tsx"
import Features from "./routes/[[lang]]/features.tsx"
import { ALTERNATIVES, CHECKED_ON, COMPARE_ROWS, PRODUCTS } from "./compare-data.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { pageMiddleware } from "./middleware.ts"
import { AUTHOR_URL, REPOSITORY_URL, SITE_NAME } from "./brand.ts"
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

/** The compare page and the features page behind the website's middleware, newsletter off. */
const handler = new App<State>()
  .use(pageMiddleware(config, () => Promise.reject(new Error("called the API")), () => false))
  .use((ctx) => {
    ctx.state.blog = false
    return ctx.next()
  })
  .appWrapper(view(AppWrapper))
  .layout("*", view(Layout))
  .route("/compare", { component: view(Compare) })
  .route("/:lang/compare", { component: view(Compare) })
  .route("/features", { component: view(Features) })
  .route("/:lang/features", { component: view(Features) })
  .handler()

async function get(path: string) {
  const response = await handler(new Request(`${site}${path}`), info)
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

/** Every `href` of a link inside `html`. */
function hrefs(html: string): string[] {
  return [...html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map((match) => match[1])
}

/** The JSON-LD entity of `type` on the page. */
function graphOf(html: string, type: string): Record<string, unknown> | undefined {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)]
    .flatMap((match) => JSON.parse(match[1])["@graph"] as Record<string, unknown>[])
    .find((entity) => entity["@type"] === type)
}

/** HTML text as a page shows it: `'`, `"` and `&` unescaped. */
function unescape(html: string): string {
  return html.replaceAll("&#39;", "'").replaceAll("&quot;", `"`).replaceAll("&amp;", "&")
}

describe("the compare page", () => {
  for (const language of SITE_LANGUAGES) {
    it(`answers /compare in ${language} with its heading, a column per product, a row per capability and the check date`, async () => {
      const t = siteTranslator(language)
      const { status, html } = await get(localePath(language, "/compare"))

      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(t.t(`Compare.heroTitle`, { site: SITE_NAME })))
      const content = main(html)
      const shown = content.match(new RegExp(`<time datetime="${CHECKED_ON}"[^>]*>([^<]+)<`))?.[1]
      expect(shown, `the hero's check date`).toBeDefined()
      // The table's caption names the same day, in the page's language.
      expect(content.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/)?.[1]).toContain(shown)
      const columns = [...content.matchAll(/<th\b[^>]*scope="col"[^>]*>([\s\S]*?)<\/th>/g)]
        .map((match) => match[1].replace(/<[^>]+>/g, " "))
      expect(columns.length).toBe(PRODUCTS.length + 1)
      PRODUCTS.forEach((product, index) => expect(columns[index + 1]).toContain(product))
      expect(content.match(/<th\b[^>]*scope="row"/g)?.length).toBe(COMPARE_ROWS.length)
      for (const { capability } of COMPARE_ROWS) {
        expect(unescape(content), capability).toContain(t.t(capability))
      }
    })
  }

  it("names every language version of itself", async () => {
    const { html } = await get(`/compare`)

    for (const language of SITE_LANGUAGES) {
      expect(html).toContain(
        `hreflang="${language}" href="${site}${localePath(language, `/compare`)}"`,
      )
    }
    expect(html).toContain(`hreflang="x-default" href="${site}/compare"`)
  })

  it("dates the page by its check, and names its author, its trail and its questions in its structured data", async () => {
    const { html } = await get(`/ru/compare`)
    const t = siteTranslator(`ru`)

    const webPage = graphOf(html, "WebPage")
    expect(webPage?.dateModified).toBe(CHECKED_ON)
    expect(webPage?.inLanguage).toBe(`ru`)
    expect(webPage?.url).toBe(`${site}/ru/compare`)
    const trail = graphOf(html, "BreadcrumbList")?.itemListElement as { name: string }[]
    expect(trail.map(({ name }) => name)).toEqual([SITE_NAME, t.t(`Compare.crumb`)])
    const faq = graphOf(html, "FAQPage")?.mainEntity as { name: string }[]
    expect(faq.map(({ name }) => name)).toEqual([
      t.t(`CompareFaq.neutralQuestion`),
      t.t(`CompareFaq.todayQuestion`, { site: SITE_NAME }),
      t.t(`CompareFaq.addsQuestion`, { site: SITE_NAME }),
    ])
  })

  it("explains every Partial in its row's note", () => {
    for (const { capability, note, values } of COMPARE_ROWS) {
      expect(values.length, capability).toBe(PRODUCTS.length)
      if (values.includes(`partial`)) expect(note, capability).toBeDefined()
    }
  })

  for (const language of [`en`, `ar`] as const) {
    it(`gives each alternative in ${language} a card with when to pick it, the day its pages were read and a link to each page`, async () => {
      const t = siteTranslator(language)
      const content = unescape(main((await get(localePath(language, "/compare"))).html))
      // The hero's "Checked" date, as the page writes it in this language.
      const checked = content.match(new RegExp(`<time datetime="${CHECKED_ON}"[^>]*>([^<]*)<`))
      const read = t.t(`CompareAlt.pagesRead`, { date: checked![1] })

      for (const { id, pickWhen, sources } of ALTERNATIVES) {
        const card = content.match(
          new RegExp(`<article\\b[^>]*id="${id}"[\\s\\S]*?</article>`),
        )?.[0] ?? ``
        expect(card, id).toContain(t.t(pickWhen, { site: SITE_NAME }))
        expect(card, id).toContain(read)
        expect(hrefs(card), id).toEqual(sources.map(({ href }) => href))
      }
    })
  }

  it("links no sign-up, trial, demo, admin or source of its own, and no outside page but its sources and the author's site", async () => {
    const content = main((await get("/compare")).html)
    const sources = new Set(ALTERNATIVES.flatMap(({ sources }) => sources.map(({ href }) => href)))

    expect(content).not.toMatch(/\/sign-up|\/try\b|\/admin\b|demo|app\.example\.com/i)
    expect(content).not.toContain(REPOSITORY_URL)
    const outside = hrefs(content).filter((href) => /^https?:/.test(href))
    const author = new URL(AUTHOR_URL).host
    expect(outside.filter((href) => !sources.has(href) && new URL(href).host !== author))
      .toEqual([])
  })

  it("is linked from the features page in the page's language", async () => {
    for (const language of [`en`, `de`, `ar`] as const) {
      const { html } = await get(localePath(language, "/features"))
      const box = html.match(/<p\b[^>]*data-e2e="features-compare"[\s\S]*?<\/p>/)?.[0] ?? ``

      expect(hrefs(box), language).toEqual([localePath(language, "/compare")])
    }
  })
})
