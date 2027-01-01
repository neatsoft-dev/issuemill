import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Home, { HOME_HEAD } from "./routes/index.tsx"
import siteDe from "@i18n/site/de.ts"
import { languageMiddleware, pageMiddleware } from "./middleware.ts"
import { listSeparator, localePath, pathLanguage, segmentLanguage } from "./languages.ts"
import { LANGUAGES, SITE_LANGUAGES } from "@domain/identity"
import { SITE_NAME } from "./site.tsx"
import type { MpaConfig } from "./config.ts"
import type { State } from "./utils.ts"

const config: MpaConfig = {
  apiUrl: "http://api:8000",
  webAppOrigin: "https://www.example.com",
  apiOrigin: "https://app.example.com",
}
const site = config.webAppOrigin
const GERMAN_TITLE = siteDe[`Home.title`].replace(`{site}`, SITE_NAME)
const info = {
  remoteAddr: { transport: "tcp", hostname: "192.0.2.7", port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>

/** A page component, typed for `App.route`. */
const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** A page behind the language guard at the address shape `routes/[[lang]]/` gives it. */
const guarded = new App<State>()
  .get("{/:lang}?/page", languageMiddleware, (ctx) => ctx.text(`page`))
  .handler()

/** Real pages behind the website's middleware, `_app` and root layout, as in production. */
const pages = new App<State>()
  .use(pageMiddleware(config, () => Promise.reject(new Error(`no API`)), () => false))
  .appWrapper(view(AppWrapper))
  .layout("*", view(Layout))
  .route("/", { component: view(Home) })
  .route("/:lang", { component: view(Home) })
  .handler()

/** The guard behind the website's middleware, with the home page at both its addresses. */
const routed = new App<State>()
  .use(pageMiddleware(config, () => Promise.reject(new Error(`no API`)), () => false))
  .get("/", (ctx) => ctx.text(`home`))
  .get("{/:lang}?/page", languageMiddleware, (ctx) => ctx.text(`page`))
  .post("{/:lang}?/page", languageMiddleware, (ctx) => ctx.text(`posted`))
  .get("/:lang", languageMiddleware, (ctx) => ctx.text(`home`))
  .handler()

async function get(app: typeof guarded, path: string) {
  const response = await app(new Request(`${site}${path}`), info)
  return {
    status: response.status,
    location: response.headers.get(`location`),
    html: await response.text(),
  }
}

describe("the language segment of an address (#276)", () => {
  it("serves each language at its own prefix and the default one without a prefix", () => {
    expect(segmentLanguage(undefined)).toEqual({ kind: `serve`, language: `en` })
    for (const language of SITE_LANGUAGES.filter((language) => language !== `en`)) {
      expect(segmentLanguage(language)).toEqual({ kind: `serve`, language })
    }
  })

  it("answers 200 for each language the website serves and 404 for every other one (#2757)", async () => {
    for (const language of LANGUAGES) {
      const { status } = await get(routed, localePath(language, `/page`))
      expect([language, status]).toEqual([language, SITE_LANGUAGES.includes(language) ? 200 : 404])
    }
  })

  it("redirects the default language's own prefix", () => {
    expect(segmentLanguage(`en`)).toEqual({ kind: `redirect` })
  })

  it("refuses anything that is not exactly a served language", () => {
    for (
      const segment of [
        ``,
        `xx`,
        `..`,
        `.`,
        `%2E%2E`,
        `de%2F..`,
        `de/..`,
        `__proto__`,
        `constructor`,
        `toString`,
        `PT-br`,
        `pt-br`,
        `DE`,
        `de `,
        `en-US`,
      ]
    ) {
      expect(segmentLanguage(segment), segment).toEqual({ kind: `missing` })
    }
  })

  it("reads a page's language and its path from the address alone", () => {
    expect(pathLanguage(`/de/page`)).toEqual({ language: `de`, path: `/page` })
    expect(pathLanguage(`/pt-BR`)).toEqual({ language: `pt-BR`, path: `/` })
    expect(pathLanguage(`/page`)).toEqual({ language: `en`, path: `/page` })
    expect(pathLanguage(`/PT-br/page`)).toEqual({ language: `en`, path: `/PT-br/page` })
    expect(pathLanguage(`/__proto__/page`)).toEqual({
      language: `en`,
      path: `/__proto__/page`,
    })
  })

  it("builds each language's address of a page, keeping a fragment on the home page", () => {
    expect(localePath(`en`, `/page`)).toBe(`/page`)
    expect(localePath(`de`, `/page`)).toBe(`/de/page`)
    expect(localePath(`ar`, `/`)).toBe(`/ar`)
    expect(localePath(`ru`, `/#status`)).toBe(`/ru#status`)
  })
})

describe("languageMiddleware", () => {
  it("lets the default language and every served language through", async () => {
    for (const language of SITE_LANGUAGES) {
      const { status } = await get(guarded, localePath(language, `/page`))
      expect(status, language).toBe(200)
    }
  })

  it("answers /en/… with a 301 to the address without the prefix, keeping the query", async () => {
    const { status, location } = await get(guarded, `/en/page?plan=team`)

    expect(status).toBe(301)
    expect(location).toBe(`/page?plan=team`)
  })

  it("answers 404 for an unknown or wrongly written language, and for an empty segment", async () => {
    for (
      const path of [
        `/xx/page`,
        `/PT-br/page`,
        `/__proto__/page`,
        `/constructor/page`,
        `/de%2F..%2Fadmin/page`,
        `/%2E%2E%2Fde/page`,
      ]
    ) {
      const { status } = await get(guarded, path)
      expect(status, path).toBe(404)
    }
  })

  it("serves //page as /page and //de as /de, since the server collapses repeated slashes before it routes", async () => {
    expect((await get(guarded, `//page`)).status).toBe(200)
    expect((await get(pages, `//de`)).html).toContain(
      `<link rel="canonical" href="${site}/de"`,
    )
  })

  it("serves /../page as /page, since the URL parser resolves the dot segment first", async () => {
    expect(new URL(`${site}/%2E%2E/page`).pathname).toBe(`/page`)
    expect((await get(guarded, `/%2E%2E/page`)).status).toBe(200)
  })
})

describe("an address that ends in a slash", () => {
  it("answers 301 to the address without the slash, keeping the query, and that address answers 200", async () => {
    for (
      const [path, target] of [
        [`/page/`, `/page`],
        [`/de/page/?plan=team`, `/de/page?plan=team`],
        [`/de/`, `/de`],
      ]
    ) {
      const { status, location } = await get(routed, path)
      expect(status, path).toBe(301)
      expect(location, path).toBe(target)
      expect((await get(routed, target)).status, target).toBe(200)
    }
  })

  it("keeps the redirect on this site when the address starts with two slashes", async () => {
    const { status, location } = await get(routed, `//evil.com/`)

    expect(status).toBe(301)
    expect(location).toBe(`/evil.com`)
  })

  it("leaves a POST alone, since a 301 would turn it into a GET", async () => {
    const post = new Request(`${site}/page/`, {
      method: `POST`,
      headers: { origin: site, "sec-fetch-site": `same-origin` },
    })

    const response = await routed(post, info)

    expect(response.status).not.toBe(403)
    expect(response.status).not.toBe(301)
  })
})

describe("a page's head in each language", () => {
  it("names the page's language and direction on <html>", async () => {
    expect((await get(pages, `/`)).html).toContain(`<html lang="en" dir="ltr"`)
    expect((await get(pages, `/de`)).html).toContain(`<html lang="de" dir="ltr"`)
    expect((await get(pages, `/ar`)).html).toContain(`<html lang="ar" dir="rtl"`)
  })

  it("links every language version and x-default, and points the canonical at its own language", async () => {
    const { html } = await get(pages, `/de`)

    for (const language of SITE_LANGUAGES) {
      expect(html).toContain(
        `<link rel="alternate" hreflang="${language}" href="${site}${localePath(language, `/`)}"`,
      )
    }
    expect(html).toContain(`<link rel="alternate" hreflang="x-default" href="${site}/"`)
    expect(html).toContain(`<link rel="canonical" href="${site}/de"`)
    expect(html).toContain(`<meta property="og:locale" content="de_DE"`)
  })

  it("translates the title and description", async () => {
    const { html } = await get(pages, `/de`)

    expect(html).toContain(`<title>${GERMAN_TITLE}</title>`)
    expect(html).not.toContain(`<title>${HOME_HEAD.title}</title>`)
  })

  it("joins two phrases with the language's own comma", () => {
    expect(listSeparator(`ar`)).toBe(`، `)
    expect(listSeparator(`ja`)).toBe(`、`)
    expect(listSeparator(`zh-CN`)).toBe(`，`)
    expect(listSeparator(`en`)).toBe(`, `)
    expect(listSeparator(`de`)).toBe(`, `)
  })
})
