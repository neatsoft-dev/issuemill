import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Home, { COUNTING_POST, HOME_HEAD, HOME_OFFERS, homePage } from "./routes/index.tsx"
import { denoFileSystem } from "@spy4x/platform/server/deno-fs"
import { renderBlogBody } from "@server/blog/render.ts"
import { readSeedPosts } from "@server/blog/seed-posts.ts"
import { postAddress } from "./blog.ts"
import { DARK_MEDIA } from "./components/shot.tsx"
import { SHOT_DEVICES, shotSrc, shotSrcset } from "./shots.ts"
import Pricing from "./routes/[[lang]]/pricing.tsx"
import HowItWorks from "./routes/[[lang]]/how-it-works.tsx"
import { handler as topic } from "./routes/[[lang]]/how-it-works/[slug].tsx"
import Compare from "./routes/[[lang]]/compare.tsx"
import { handler as comparison } from "./routes/[[lang]]/compare/[slug].tsx"
import { COMPARE_FACTS, COMPARE_PATH, COMPARE_SLUGS } from "./compare-data.ts"
import Glossary from "./routes/[[lang]]/glossary.tsx"
import { handler as service } from "./routes/[[lang]]/services/[slug].tsx"
import Developers from "./routes/[[lang]]/developers.tsx"
import Security, { ANTHROPIC_TERMS, SECURITY_PATH } from "./routes/[[lang]]/security.tsx"
import About from "./routes/[[lang]]/about.tsx"
import Privacy, { PRIVACY_HEAD } from "./routes/[[lang]]/privacy.tsx"
import Terms, { TERMS_HEAD } from "./routes/[[lang]]/terms.tsx"
import DocsIndex from "./routes/[[lang]]/docs/index.tsx"
import { handler as doc } from "./routes/[[lang]]/docs/[slug].tsx"
import { handler as changelog } from "./routes/[[lang]]/changelog.tsx"
import { handler as changelogFeed } from "./routes/changelog.xml.ts"
import { handler as llms } from "./routes/llms.txt.ts"
import { handler as subscribe } from "./routes/[[lang]]/subscribe/index.ts"
import { handler as contact } from "./routes/[[lang]]/contact.tsx"
import { handler as robots } from "./routes/robots.txt.ts"
import { handler as theme } from "./routes/theme.js.ts"
import { handler as sitemap } from "./routes/sitemap.xml.ts"
import { handler as videoSitemap } from "./routes/video-sitemap.xml.ts"
import { handler as video } from "./routes/video/[file].ts"
import {
  DEMO_VIDEO,
  DIGEST_VIDEO,
  HOW_IT_WORKS_VIDEO,
  LIMITS_VIDEO,
  NEEDS_YOU_VIDEO,
  QUEUE_VIDEO,
  REVIEWER_VIDEO,
  SECURITY_VIDEO,
} from "./demo-video.ts"
import { money, type WebsiteNumbers, websiteNumbers } from "./numbers.ts"
import { PRICES } from "./services.ts"
import { pageMiddleware } from "./middleware.ts"
import { PAGE_VIEW, ticketApi } from "./page-test-kit.ts"
import { REPOSITORY_URL, SITE_NAME, siteFormat } from "./site.tsx"
import { ogImageAlt, type OgImageKey } from "./og-images.ts"
import { SITE_PAGES } from "./pages.ts"
import { DOC_SLUGS } from "./docs-site.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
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
function siteWith(
  siteConfig: MpaConfig = config,
  newsletter = false,
  blog = false,
  home: unknown = Home,
) {
  return new App<State>()
    .use(pageMiddleware(siteConfig, newsletter ? ticketApi : neverCalled, () => newsletter))
    .use((ctx) => {
      ctx.state.blog = blog
      ctx.state.blogAddresses = new Set(
        blog ? [`/blog/claude-code-cost-per-merged-pull-request`] : [],
      )
      return ctx.next()
    })
    .appWrapper(view(AppWrapper))
    .layout("*", view(Layout))
    .get("/robots.txt", robots.GET!)
    .get("/theme.js", theme.GET!)
    .get("/sitemap.xml", sitemap.GET!)
    .get("/video-sitemap.xml", videoSitemap.GET!)
    .get("/video/:file", video.GET!)
    .route("/", { component: view(home) })
    .route("/pricing", { component: view(Pricing) })
    .route("/:lang/pricing", { component: view(Pricing) })
    .route("/how-it-works", { component: view(HowItWorks) })
    .route("/:lang/how-it-works", { component: view(HowItWorks) })
    .get("/how-it-works/:slug", topic.GET!)
    .get("/:lang/how-it-works/:slug", topic.GET!)
    .route("/compare", { component: view(Compare) })
    .route("/:lang/compare", { component: view(Compare) })
    .get("/services/:slug", service.GET!)
    .get("/:lang/services/:slug", service.GET!)
    .get("/compare/:slug", comparison.GET!)
    .get("/:lang/compare/:slug", comparison.GET!)
    .route("/glossary", { component: view(Glossary) })
    .route("/:lang/glossary", { component: view(Glossary) })
    .route("/developers", { component: view(Developers) })
    .route("/:lang/developers", { component: view(Developers) })
    .route("/security", { component: view(Security) })
    .route("/:lang/security", { component: view(Security) })
    .route("/about", { component: view(About) })
    .route("/:lang/about", { component: view(About) })
    .route("/privacy", { component: view(Privacy) })
    .route("/terms", { component: view(Terms) })
    .route("/docs", { component: view(DocsIndex) })
    .get("/docs/:slug", doc.GET!)
    .get("/:lang/docs/:slug", doc.GET!)
    .get("/changelog", changelog.GET!)
    .get("/changelog.xml", changelogFeed.GET!)
    .get("/llms.txt", llms.GET!)
    .get("/subscribe", subscribe.GET!)
    .get("/contact", contact.GET!)
    .get("/:lang/contact", contact.GET!)
    // Last: a language's home page would answer every one-segment address above it.
    .route("/:lang", { component: view(home) })
    .handler()
}
const handler = siteWith()
/** The same website before a demo video exists. */
const withoutVideo = siteWith(config, false, false, homePage(undefined))
/** Numbers unlike the real file's, each distinct, so a value typed into the page cannot pass. */
const OTHER_NUMBERS: WebsiteNumbers = {
  period: { from: `2026-03-02`, to: `2026-03-29`, days: 28 },
  projects: 7,
  runs: { total: 2345, done: 1111, parked: 1222, waiting: 33, blocked: 44, failed: 55 },
  mergedPrs: { total: 666, reviewed: 655, firstRoundPasses: 321 },
  costPerMergedPr: { medianCents: 789, p90Cents: 998 },
}
const withOtherNumbers = siteWith(config, false, false, homePage(DEMO_VIDEO, OTHER_NUMBERS))
const withoutNumbers = siteWith(config, false, false, homePage(DEMO_VIDEO, {}))
const { period: _, ...undated } = OTHER_NUMBERS
const withoutPeriod = siteWith(config, false, false, homePage(DEMO_VIDEO, undated))
/** The home page with the pilot price open, and with it closed, whatever `PILOT_OPEN` says. */
const pilotOpen = siteWith(config, false, false, homePage(DEMO_VIDEO, undefined, true))
const pilotShut = siteWith(config, false, false, homePage(DEMO_VIDEO, undefined, false))
/** The same website with mail subscriptions on. */
const withNewsletter = siteWith(config, true)
/** The same website with a live blog post, so the header links the blog. */
const withBlog = siteWith(config, false, true)
/** The same website counting visits in a Umami. */
const UMAMI = {
  origin: "https://stats.example.com",
  websiteId: "0199f1a2-0000-7000-8000-000000000001",
}
const withAnalytics = siteWith({ ...config, analytics: UMAMI })

async function page(path: string, app = handler): Promise<{ status: number; html: string }> {
  const response = await app(new Request(`${site}${path}`, PAGE_VIEW), info)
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

/** The first `<tag>` element of `html`, with its content, or `undefined`. */
function element(html: string, tag: string): string | undefined {
  return html.match(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`))?.[0]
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
  // A code font that arrives after the text moves the rows of a guide's table under the reader.
  it("loads the code font early on developers and docs, in every language, and not on the home page", async () => {
    const loadsCodeFont = async (path: string) =>
      /<link rel="preload" href="\/fonts\/geist-mono[^"]*"/.test((await page(path)).html)

    for (
      const path of [
        "/developers",
        "/ar/developers",
        "/docs",
        "/ar/docs",
        "/docs/settings",
        "/ar/docs/settings",
      ]
    ) {
      expect([path, await loadsCodeFont(path)]).toEqual([path, true])
    }
    for (const path of ["/", "/ar", "/de", "/pricing", "/docs-extra"]) {
      expect([path, await loadsCodeFont(path)]).toEqual([path, false])
    }
  })

  it("answers the home page with one headline, Write to me to the contact page, the quiet link for developers and its head tags, and no sign-in link", async () => {
    const { status, html } = await page("/")
    const hero = html.slice(html.indexOf(`id="hero"`), html.indexOf(`id="how"`))

    expect(status).toBe(200)
    expect(html.match(/<h1\b/g)).toHaveLength(1)
    expect(headingOne(html)).toBe("AI agents build your software. I run them for you.")
    expect(hrefOf(linkNamed(hero, "Write to me"))).toBe(`/contact`)
    expect(hrefOf(linkNamed(hero, "Technical details for your developer →"))).toBe(`/developers`)
    expect(hrefOf(linkNamed(hero, "Anton Shubin"))).toBe(`/about`)
    // The header, the hero, the closing band and the footer each have one.
    expect(linksNamed(html, "Write to me").map(hrefOf)).toEqual(Array(4).fill(`/contact`))
    expect(html).not.toContain(`sign-in`)
    expect(html).not.toContain(`${spa}/sign-in`)
    expect(html).not.toMatch(/>\s*Sign in\s*</)
    expect(html).toContain(`<title>${HOME_HEAD.title}</title>`)
    expect(html).toContain(`<link rel="canonical" href="${site}/"`)
    expect(metaContent(html, "description")).toBe(HOME_HEAD.description)
    expect(html.match(/<title>/g)).toHaveLength(1)
  })

  it("plays the demo video in the hero from its poster only on a press, at a fixed size, named by its length, with Watch how it works jumping to it", async () => {
    const { html } = await page("/")
    const hero = html.slice(html.indexOf(`id="hero"`), html.indexOf(`id="how"`))
    const video = element(hero, "video")!
    const open = video.match(/<video\b[^>]*>/)![0]
    const watch = linksNamed(hero, "Watch how it works")

    expect(watch.map(hrefOf)).toEqual([`#watch`])
    expect(watch[0]).toContain(`data-umami-event="demo-play"`)
    // The link's target wraps the frame, which clips: a margin on the video itself would be lost.
    expect(hero).toMatch(/<div id="watch" class="-mt-4 scroll-mt-16 pt-4"><figure\b/)
    expect(html).toMatch(/<section id="hero"[^>]*class="[^"]*\boverflow-clip\b/)
    expect(html.match(/<video\b/g)).toHaveLength(1)
    expect(open).toContain(`preload="none"`)
    expect(open).not.toContain(`autoplay`)
    expect(open).toContain(`controls`)
    expect(open).toContain(`poster="${DEMO_VIDEO.posterSmall}"`)
    expect(open).toContain(`width="1280" height="800"`)
    expect(open).toContain(
      `aria-label="Issuemill at work, a video of ${DEMO_VIDEO.seconds} seconds with music and no speech"`,
    )
    expect(video).toContain(
      `<source src="${DEMO_VIDEO.webm}?__v=dev" type="video/webm; codecs=&quot;vp9, opus&quot;"`,
    )
    expect(video).toContain(`<source src="${DEMO_VIDEO.mp4}?__v=dev" type="video/mp4"`)
    expect(hrefOf(linkNamed(video, `Download the video (MP4, ${DEMO_VIDEO.mp4Size})`))).toBe(
      DEMO_VIDEO.mp4,
    )
  })

  it("draws no Watch link, no player and no VideoObject while there is no video, and shows the Now screen in the hero instead", async () => {
    const { html } = await page("/", withoutVideo)
    const hero = html.slice(html.indexOf(`id="hero"`), html.indexOf(`id="how"`))

    expect(linksNamed(html, "Watch how it works")).toEqual([])
    expect(html).not.toContain(`href="#watch"`)
    expect(html).not.toMatch(/<video\b/)
    expect(jsonLdGraph(html).map((entity) => entity["@type"])).not.toContain("VideoObject")
    expect(hero).toContain(shotSrc(`now`, `desktop`, `light`, 1440))
    expect(hrefOf(linkNamed(hero, "Write to me"))).toBe(`/contact`)
  })

  it("describes the demo video in the home page's structured data, with its files, length and transcript", async () => {
    const { html } = await page("/")
    const video = jsonLdGraph(html).find((entity) => entity["@type"] === "VideoObject")

    expect(video).toMatchObject({
      "@id": `${site}/#video`,
      name: siteTranslator(`en`).t(`Home.h1`),
      thumbnailUrl: `${site}${DEMO_VIDEO.poster}`,
      contentUrl: `${site}${DEMO_VIDEO.mp4}`,
      uploadDate: DEMO_VIDEO.uploadDate,
      duration: `PT${DEMO_VIDEO.seconds}S`,
      transcript: DEMO_VIDEO.transcript.join(` `),
    })
  })

  it("lists the demo video on the home page in the video sitemap, with its poster, file and length", async () => {
    const response = await handler(new Request(`${site}/video-sitemap.xml`), info)
    const xml = await response.text()

    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
    expect(xml).toContain(`<url><loc>${site}/</loc><video:video>`)
    expect(xml).toContain(`<video:thumbnail_loc>${site}${DEMO_VIDEO.poster}</video:thumbnail_loc>`)
    expect(xml).toContain(`<video:content_loc>${site}${DEMO_VIDEO.mp4}</video:content_loc>`)
    expect(xml).toContain(
      `<video:title>AI agents build your software. I run them for you.</video:title>`,
    )
    expect(xml).toContain(`<video:duration>${DEMO_VIDEO.seconds}</video:duration>`)
    expect(xml).toContain(
      `<video:publication_date>${DEMO_VIDEO.uploadDate}</video:publication_date>`,
    )
  })

  it("lists the /how-it-works video in the video sitemap under the page's English headline and description", async () => {
    const response = await handler(new Request(`${site}/video-sitemap.xml`), info)
    const xml = await response.text()
    const t = siteTranslator(`en`)
    const entry = xml.slice(xml.indexOf(`<url><loc>${site}/how-it-works</loc>`))

    expect(xml.match(/<url>/g)).toHaveLength(8)
    expect(entry).toMatch(/^<url><loc>[^<]+<\/loc><video:video>/)
    expect(entry).toContain(
      `<video:thumbnail_loc>${site}${HOW_IT_WORKS_VIDEO.poster}</video:thumbnail_loc>`,
    )
    expect(entry).toContain(
      `<video:content_loc>${site}${HOW_IT_WORKS_VIDEO.mp4}</video:content_loc>`,
    )
    expect(entry).toContain(
      `<video:title>${t.t(`Hiw.h1`, { site: SITE_NAME })}</video:title>`,
    )
    expect(entry).toContain(
      `<video:description>${t.t(`Hiw.description`)}</video:description>`,
    )
    expect(entry).toContain(`<video:duration>${HOW_IT_WORKS_VIDEO.seconds}</video:duration>`)
    expect(entry).toContain(
      `<video:publication_date>${HOW_IT_WORKS_VIDEO.uploadDate}</video:publication_date>`,
    )
  })

  for (
    const [slug, VIDEO, keys] of [
      [`reviewer`, REVIEWER_VIDEO, `HiwReviewer`],
      [`needs-you`, NEEDS_YOU_VIDEO, `HiwNeedsYou`],
      [`limits`, LIMITS_VIDEO, `HiwLimits`],
      [`digest`, DIGEST_VIDEO, `HiwDigest`],
      [`queue`, QUEUE_VIDEO, `HiwQueue`],
    ] as const
  ) {
    it(`lists the ${slug} topic's video in the video sitemap under the topic's English headline and description`, async () => {
      const response = await handler(new Request(`${site}/video-sitemap.xml`), info)
      const xml = await response.text()
      const t = siteTranslator(`en`)
      const start = xml.indexOf(`<url><loc>${site}/how-it-works/${slug}</loc><video:video>`)
      expect(start).toBeGreaterThan(-1)
      const entry = xml.slice(start, xml.indexOf(`</url>`, start))

      expect(entry).toContain(`<video:thumbnail_loc>${site}${VIDEO.poster}</video:thumbnail_loc>`)
      expect(entry).toContain(`<video:content_loc>${site}${VIDEO.mp4}</video:content_loc>`)
      expect(entry).toContain(
        `<video:title>${t.t(`${keys}.h1`, { site: SITE_NAME })}</video:title>`,
      )
      // The sitemap writes the description's quotes and apostrophes as character references.
      const description = t.t(`${keys}.description`, { site: SITE_NAME })
        .replaceAll(`"`, `&#34;`).replaceAll(`'`, `&#39;`)
      expect(entry).toContain(`<video:description>${description}</video:description>`)
      expect(entry).toContain(`<video:duration>${VIDEO.seconds}</video:duration>`)
      expect(entry).toContain(
        `<video:publication_date>${VIDEO.uploadDate}</video:publication_date>`,
      )
    })
  }

  it("lists the /security video in the video sitemap under the page's English headline and description", async () => {
    const response = await handler(new Request(`${site}/video-sitemap.xml`), info)
    const xml = await response.text()
    const t = siteTranslator(`en`)
    const start = xml.indexOf(`<url><loc>${site}${SECURITY_PATH}</loc><video:video>`)
    expect(start).toBeGreaterThan(-1)
    const entry = xml.slice(start, xml.indexOf(`</url>`, start))

    expect(entry).toContain(
      `<video:thumbnail_loc>${site}${SECURITY_VIDEO.poster}</video:thumbnail_loc>`,
    )
    expect(entry).toContain(`<video:content_loc>${site}${SECURITY_VIDEO.mp4}</video:content_loc>`)
    expect(entry).toContain(`<video:title>${t.t(`Security.heading`)}</video:title>`)
    expect(entry).toContain(
      `<video:description>${t.t(`Security.description`)}</video:description>`,
    )
    expect(entry).toContain(`<video:duration>${SECURITY_VIDEO.seconds}</video:duration>`)
    expect(entry).toContain(
      `<video:publication_date>${SECURITY_VIDEO.uploadDate}</video:publication_date>`,
    )
  })

  it("serves each screen demo's files and posters from its media folder, the posters as WebP, and nothing else there", async () => {
    for (
      const video of [
        DEMO_VIDEO,
        HOW_IT_WORKS_VIDEO,
        REVIEWER_VIDEO,
        NEEDS_YOU_VIDEO,
        LIMITS_VIDEO,
        DIGEST_VIDEO,
        SECURITY_VIDEO,
        QUEUE_VIDEO,
      ]
    ) {
      const small = `posterSmall` in video ? [video.posterSmall] : []
      for (const path of [video.webm, video.mp4, video.poster, ...small]) {
        const response = await handler(new Request(`${site}${path}`), info)
        await response.body?.cancel()
        expect({ path, status: response.status }).toEqual({ path, status: 200 })
      }
      const poster = await handler(new Request(`${site}${video.poster}`), info)
      await poster.body?.cancel()
      expect(poster.headers.get("content-type")).toBe("image/webp")
    }
    for (
      const name of [
        `music.opus`,
        `captions.vtt`,
        `MUSIC.md`,
      ]
    ) {
      const response = await handler(new Request(`${site}/video/${name}`), info)
      await response.body?.cancel()
      expect({ name, status: response.status }).toEqual({ name, status: 404 })
    }
  })

  it("follows the four steps of How it works with the Now screen, described, captioned and in the page's theme", async () => {
    for (const language of [`en`, `ru`] as const) {
      const { html } = await page(localePath(language, "/"))
      const t = siteTranslator(language)
      // Without the cache-busting version the server adds to every static file's address.
      const band = html.slice(html.indexOf(`id="how"`), html.indexOf(`id="safe"`))
        .replaceAll(/\?__v=[^\s"]+/g, ``)
      const pictures = [...band.matchAll(/<picture>[\s\S]*?<\/picture>/g)].map((match) => match[0])
      const alt = t.t(`Home.shotAlt`, { site: SITE_NAME })

      expect(band.match(/<h3\b/g), language).toHaveLength(4)
      expect(pictures, language).toHaveLength(1)
      const img = pictures[0].match(/<img\b[^>]*>/)![0]
      expect(img).toContain(`alt="${alt.replaceAll(`"`, `&quot;`)}"`)
      expect(alt.length).toBeGreaterThan(60)
      expect(img).toContain(`srcset="${shotSrcset(`now`, `desktop`, `light`)}"`)
      expect(img).toContain(`width="1440" height="900"`)
      expect(img).toContain(`loading="lazy"`)
      expect(pictures[0]).toContain(
        `<source media="${DARK_MEDIA}" srcset="${shotSrcset(`now`, `desktop`, `dark`)}"`,
      )
      expect(band).toContain(t.t(`Home.shotCaption`))
    }
  })

  it("names the header's language menu in the page's language and links this page in every language", async () => {
    const { html } = await page("/ru/pricing")
    const header = element(html, "header")!

    expect(header).toContain(`aria-label="${siteTranslator(`ru`).t(`LanguagePicker.label`)}: `)
    for (const language of SITE_LANGUAGES) {
      expect(header).toMatch(
        new RegExp(`<a [^>]*href="${localePath(language, `/pricing`)}"[^>]*hreflang="${language}"`),
      )
    }
  })

  it("points every screenshot on every home page at a file in static/shots", async () => {
    const files = new Set<string>()
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, "/"))
      for (const match of html.matchAll(/\/shots\/[\w.-]+/g)) files.add(match[0])
    }

    // The Now screen on a desktop, in both themes at every width.
    expect(files.size).toBe(2 * SHOT_DEVICES.desktop.widths.length)
    for (const file of files) {
      const stat = await Deno.stat(new URL(`./static${file}`, import.meta.url)).catch(() => null)
      expect(stat?.isFile, file).toBe(true)
    }
  })

  it("sends each offer card's Ask about this to the contact page with its service chosen, in the page's language", async () => {
    for (const language of [`en`, `de`] as const) {
      const { html } = await page(localePath(language, "/"))
      const band = html.slice(html.indexOf(`id="offers"`), html.indexOf(`id="faq"`))
      const asks = linksNamed(band, siteTranslator(language).t(`Home.ask`))

      expect(asks.map(hrefOf), language).toEqual([
        localePath(language, `/contact?service=setup`),
        localePath(language, `/contact?service=managed`),
        localePath(language, `/contact?service=team-workflow`),
      ])
      expect(asks.map((tag) => tag.match(/data-umami-event-service="([^"]*)"/)?.[1])).toEqual([
        `setup`,
        `managed`,
        `team-workflow`,
      ])
    }
    expect((await page("/")).html).not.toContain("antonshubin.com/book")
  })

  it("describes the service with its offers priced as the cards show them, and the five questions, in the home page's structured data", async () => {
    const { html } = await page("/", pilotShut)
    const graph = jsonLdGraph(html)
    const service = graph.find((entity) => entity["@type"] === "ProfessionalService")!
    const catalog = service.hasOfferCatalog as {
      "@type": string
      itemListElement: { price: number; priceCurrency: string }[]
    }
    const band = html.slice(html.indexOf(`id="offers"`), html.indexOf(`id="faq"`))
    const t = siteTranslator(`en`)

    expect(service.name).toBe(SITE_NAME)
    expect(service.provider).toMatchObject({ "@type": "Person", name: "Anton Shubin" })
    expect(catalog["@type"]).toBe("OfferCatalog")
    expect(catalog.itemListElement).toHaveLength(HOME_OFFERS.length)
    for (const [index, offer] of catalog.itemListElement.entries()) {
      const shown = t.t(HOME_OFFERS[index].priceLine, {
        price: `$${offer.price.toLocaleString(`en`)}`,
      })
      expect(offer.priceCurrency).toBe("USD")
      expect(band, shown).toContain(`>${shown}<`)
    }
    const faq = graph.find((entity) => entity["@type"] === "FAQPage")!
    expect(faq.mainEntity).toHaveLength(5)
    expect(html.slice(html.indexOf(`id="faq"`)).match(/<details\b/g)).toHaveLength(5)
  })

  it("shows the setup's pilot price on the home page and offers it in the structured data only while the pilot is open", async () => {
    const pilot = `$${(PRICES.pilot / 100).toLocaleString(`en`)} for the first five customers`
    const band = (html: string) => html.slice(html.indexOf(`id="offers"`), html.indexOf(`id="faq"`))
    const prices = (html: string) => {
      const service = jsonLdGraph(html).find((entity) => entity["@type"] === "ProfessionalService")!
      const catalog = service.hasOfferCatalog as { itemListElement: { price: number }[] }
      return catalog.itemListElement.map((offer) => offer.price * 100)
    }
    const opened = (await page("/", pilotOpen)).html
    const shut = (await page("/", pilotShut)).html

    expect(band(opened)).toContain(pilot)
    expect(prices(opened)).toContain(PRICES.pilot)
    expect(band(shut)).not.toContain(pilot)
    expect(prices(shut)).not.toContain(PRICES.pilot)
  })

  it("keeps developer words and round-the-clock claims out of the English home page's content", async () => {
    const main = element((await page("/")).html, "main")!

    expect(main).not.toMatch(/around the clock|24\/7|repository/i)
  })

  it("shows my own numbers from numbers.json, dated by its period, and never the done or parked runs", async () => {
    const { html } = await page("/", withOtherNumbers)
    const block = html.slice(html.indexOf(`id="numbers"`), html.indexOf(`id="who"`))
    const text = block.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")

    expect(element(block, "h2")).toContain(`My own use, 2 March 2026 – 29 March 2026`)
    // Each tile is its label, then its value: the page draws the value above.
    expect(text).toContain(`runs across 7 of my projects 2,345`)
    expect(text).toContain(`pull requests merged 666`)
    expect(text).toContain(`passed review the first time 321 of 655`)
    expect(text).toContain(
      `median cost of a merged pull request, at API prices I paid subscriptions instead. $7.89`,
    )
    expect(text).toContain(
      `Stopped to ask me: 44. Blocked by something outside the run: 33. Failed: 55. Not a benchmark.`,
    )
    expect(html).not.toMatch(/1,?111|1,?222/)
  })

  it("packs each number tile to its top, so the four values share one line however long a label runs", async () => {
    const { html } = await page("/", withOtherNumbers)
    const tiles = [...html.matchAll(/<div\b[^>]*data-e2e="home-tile"[^>]*>/g)].map(([tag]) => tag)

    expect(tiles).toHaveLength(4)
    // In a reversed column `justify-end` is the top; without it a longer label pushes the value up.
    for (const tile of tiles) expect(tile).toMatch(/class="[^"]*\bflex-col-reverse justify-end\b/)
  })

  it("writes its prices as the other pages do, with no US$ in English", async () => {
    expect((await page("/")).html).not.toContain("US$")
    for (const language of ["es", "fr", "zh-CN"] as const) {
      const { html } = await page(`/${language}`, pilotOpen)
      const format = siteFormat(language)
      expect(html, language).not.toContain("US$")
      for (const cents of [PRICES.setup, PRICES.pilot, PRICES.managedFrom]) {
        expect(html, language).toContain(money(format, cents))
      }
      const median = websiteNumbers.costPerMergedPr?.medianCents ?? NaN
      expect(html, language).toContain(money(format, median))
    }
  })

  it("puts each Upwork quote, in English, inside the page language's own quotation marks", async () => {
    const marks = { "": [`“`, `”`], "/de": [`„`, `“`], "/ar": [`«`, `»`], "/ja": [`「`, `」`] }
    for (const [prefix, [open, close]] of Object.entries(marks)) {
      const { html } = await page(prefix || `/`)
      const quotes = [...html.matchAll(/<blockquote\b[^>]*>\s*<p>([\s\S]*?)<\/p>/g)].map(([, p]) =>
        p
      )

      expect(quotes, `${prefix || `/`} shows both reviews`).toHaveLength(2)
      for (const quote of quotes) {
        // On a right-to-left page the English sits in an isolate, so the marks keep their places.
        const text = prefix === `/ar` ? `⁨[^<⁨]+⁩` : `[^<⁨]+`
        expect(quote, `${prefix || `/`} marks the quote`).toMatch(
          new RegExp(`^${open}<span lang="en">${text}</span>${close}$`),
        )
      }
    }
  })

  it("puts the run count, the projects and the period in the hero, linking to the numbers block", async () => {
    const { html } = await page("/", withOtherNumbers)
    const proof = html.match(/<p\b[^>]*data-e2e="home-proof"[^>]*>([\s\S]*?)<\/p>/)?.[0]

    expect(proof?.replace(/<[^>]+>/g, "")).toContain(
      `2,345 runs on 7 projects, 2 Mar 2026 – 29 Mar 2026`,
    )
    expect(hrefOf(linkNamed(proof!, "How I counted"))).toBe(`#numbers`)
    expect(linkNamed(proof!, "How I counted"), `the link never breaks across two lines`).toMatch(
      /class="[^"]*\bwhitespace-nowrap\b/,
    )
    expect(html).toContain(`id="numbers"`)
  })

  it("ends the numbers caption, in every language, with a link to how I count them", async () => {
    const app = siteWith(config, false, true, homePage(DEMO_VIDEO, OTHER_NUMBERS))
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, `/`), app)
      const caption = html.match(/<p\b[^>]*data-e2e="home-outcomes"[^>]*>([\s\S]*?)<\/p>/)![1]
      const link = linkNamed(caption, siteTranslator(language).t(`Home.numbersLink`))

      expect(link, `${language} has the link`).toBeDefined()
      expect(caption.trim().endsWith(link!), `${language} ends with it`).toBe(true)
      expect(hrefOf(link), language).toBe(
        `/blog/claude-code-cost-per-merged-pull-request#how-do-i-count-the-numbers-on-the-home-page`,
      )
      expect(link, language).toContain(`hreflang="en"`)
    }
  })

  it("counts, in every language, asked, then blocked from outside, then failed runs", async () => {
    const { blocked, waiting, failed } = OTHER_NUMBERS.runs!
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, `/`), withOtherNumbers)
      const caption = html.match(/<p\b[^>]*data-e2e="home-outcomes"[^>]*>([\s\S]*?)<\/p>/)![1]
      const counts = caption.replace(/<[^>]+>/g, "").match(/\d+/g)?.map(Number)

      // `runs.blocked` stopped to ask me; `runs.waiting` waited on something outside the run.
      expect(counts, language).toEqual([blocked, waiting, failed])
    }
  })

  it("keeps the link to how I count while the outcome counts are missing", async () => {
    const { runs: _runs, ...partial } = OTHER_NUMBERS
    const app = siteWith(config, false, true, homePage(DEMO_VIDEO, partial))
    const { html } = await page("/", app)

    expect(html).toContain(`data-e2e="home-numbers"`)
    expect(hrefOf(linkNamed(html, `How I count these`))).toBe(COUNTING_POST)
  })

  it("draws no link to how I count without numbers or while the post is not live", async () => {
    const noNumbers = siteWith(config, false, true, homePage(DEMO_VIDEO, {}))
    for (const app of [noNumbers, withOtherNumbers]) {
      const { html } = await page("/", app)

      expect(html).not.toContain(`#how-do-i-count-the-numbers-on-the-home-page`)
    }
  })

  it("links the numbers to a heading that the English cost post really has", async () => {
    const [path, anchor] = COUNTING_POST.split(`#`)
    const posts = await readSeedPosts(denoFileSystem)
    const post = posts.find(({ fields }) => postAddress(fields) === path)

    expect(post?.fields.language).toBe(`en`)
    expect(renderBlogBody(post!.fields.bodyMd).headings.map(({ id }) => id)).toContain(anchor)
  })

  it("draws no numbers block and no proof line while numbers.json has no period or no figures", async () => {
    for (const app of [withoutNumbers, withoutPeriod]) {
      const { html } = await page("/", app)

      expect(html).not.toContain(`id="numbers"`)
      expect(html).not.toContain(`data-e2e="home-proof"`)
    }
  })

  it("names every section of the home page by its own heading", async () => {
    const { html } = await page("/")

    for (const id of [`hero`, `how`, `safe`, `numbers`, `who`, `offers`, `faq`, `close`]) {
      expect(html, id).toMatch(new RegExp(`id="${id}"[^>]*aria-labelledby="${id}-title"`))
      expect(html, id).toMatch(new RegExp(`<h[12] id="${id}-title"`))
    }
  })

  it("names no other product, and no newsletter or blog while both are off", async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, "/"))

      expect(html, language).not.toMatch(/\bSeed\b|seedsaas|newsletter|subscribe|\/blog/i)
    }
  })

  it("keeps the newsletter form out of the home page's footer, even while subscriptions are on", async () => {
    const { html } = await page("/", withNewsletter)
    const footer = html.slice(html.indexOf("<footer"))

    expect(footer).not.toContain(`action="/subscribe"`)
    expect(footer).not.toContain(`data-e2e="footer-subscribe-email"`)
  })

  it("shares each page's own Issuemill card, 1200×630 with alt text, and the home page's on a page with none", async () => {
    const cards: [string, OgImageKey, ReturnType<typeof siteWith>?][] = [
      ["/", "home"],
      ["/de", "home"],
      ["/how-it-works", "how-it-works"],
      ["/how-it-works/queue", "how-it-works"],
      ["/compare", "compare"],
      ["/compare/claude-code", "compare"],
      ["/pricing", "pricing"],
      ["/docs", "docs"],
      [`/docs/${DOC_SLUGS[0]}`, "docs"],
      ["/changelog", "changelog"],
      ["/subscribe", "subscribe", withNewsletter],
      ["/privacy", "legal"],
      ["/terms", "legal"],
      ["/no-such-page", "home"],
    ]
    for (const [path, key, app] of cards) {
      const { html } = await page(path, app)
      const image = {
        url: metaContent(html, "og:image"),
        alt: metaContent(html, "og:image:alt"),
        width: metaContent(html, "og:image:width"),
        height: metaContent(html, "og:image:height"),
      }
      expect({ path, image }).toEqual({
        path,
        image: { url: `${site}/og/${key}.png`, alt: ogImageAlt(key), width: "1200", height: "630" },
      })
    }
  })

  it("keeps every title within 60 characters, naming Issuemill once, and every description within 155", async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await page(localePath(language, "/"))
      const title = html.match(/<title>([^<]*)<\/title>/)![1].replaceAll("&#39;", "'")
      const description = metaContent(html, "description")!

      expect(title.length, `${language}: ${title}`).toBeLessThanOrEqual(60)
      expect(title.match(/Issuemill/g), `${language}: ${title}`).toHaveLength(1)
      expect(description.length, `${language}: ${description}`).toBeLessThanOrEqual(155)
    }
  })

  it("gives the page the Issuemill mark as its tab icon and the canvas of the page's palette as its theme colour", async () => {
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

  it("draws a sticky header with how it works, pricing, developers and blog both in the row and in the phone menu, no sign-in, a link to the source, and the contact page as its button", async () => {
    for (const app of [handler, withBlog]) {
      const { html } = await page("/", app)
      const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))
      const contact = header.match(/<a\b[^>]*data-e2e="site-contact"[^>]*>/)?.[0]
      const panel = header.slice(header.indexOf(`data-e2e="site-header-panel"`))

      expect(header).toMatch(/^<header class="[^"]*(?<!:)sticky top-0 z-20/)
      expect(header).toContain(`data-e2e="site-header-menu-button"`)
      expect(header).toContain(`aria-label="Menu"`)
      expect(hrefOf(header.match(/<a\b[^>]*data-e2e="site-github"[^>]*>/)?.[0])).toBe(
        REPOSITORY_URL,
      )
      const phoneGithub = panel.match(/<a\b[^>]*data-e2e="site-phone-github"[^>]*>/)?.[0]
      expect(hrefOf(phoneGithub)).toBe(REPOSITORY_URL)
      expect(phoneGithub).toContain("min-h-11")
      expect(panel).toContain("sm:hidden")
      expect(header).not.toContain(`data-e2e="site-sign-in"`)
      expect(header).not.toMatch(/href="[^"]*sign-in/)
      expect(hrefOf(contact)).toBe("/contact")
      expect(contact).toContain("max-sm:min-h-11")
      // Two named <nav>s: the row from lg up, and the phone menu's copy below it.
      expect(header.match(/<nav aria-label="Main navigation"/g)).toHaveLength(2)
      for (
        const [name, path] of [
          ["How it works", "/how-it-works"],
          ["Pricing", "/pricing"],
          ["Developers", "/developers"],
        ]
      ) {
        expect(hrefOf(linkNamed(header, name))).toBe(path)
        expect(hrefOf(linkNamed(panel, name))).toBe(path)
      }
      for (const nav of [header, panel]) {
        const blog = linkNamed(nav, "Blog")
        if (app === withBlog) expect(hrefOf(blog)).toBe("/blog")
        else expect(blog).toBeUndefined()
      }
    }
  })

  it("names the phone menu's button in the page's language", async () => {
    const { html } = await page("/de")
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))

    expect(header).toContain(`aria-label="Menü"`)
  })

  it("marks the header link of the page you are on as current, and only that one", async () => {
    const { html } = await page("/pricing")
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"))

    expect(linkNamed(header, "Pricing")).toContain(`aria-current="page"`)
    expect(linkNamed(header, "Developers")).not.toContain(`aria-current`)
  })

  it("describes the home page as the site about one software entity, with its source code on GitHub", async () => {
    const { html } = await page("/")
    const graph = jsonLdGraph(html)
    const software = graph.find((entity) => entity["@id"] === `${site}/#software`)

    expect(software?.name).toBe("Issuemill")
    expect(software?.["@type"]).toEqual(["SoftwareApplication", "SoftwareSourceCode"])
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

  it("names each AI search bot in robots.txt with the same rules as every other crawler, and both sitemaps", async () => {
    const response = await handler(new Request(`${site}/robots.txt`), info)
    const text = await response.text()

    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8")
    // The pages a mailed link opens are kept out; everything else is open.
    const rules = "Disallow: /subscribe/confirm\nDisallow: /unsubscribe\nAllow: /\n"
    for (const agent of ["*", "OAI-SearchBot", "PerplexityBot", "Claude-SearchBot", "Bingbot"]) {
      expect(text, agent).toContain(`User-agent: ${agent}\n${rules}`)
    }
    expect(text).not.toMatch(/Disallow: \/\n/)
    expect(text).toContain(`Sitemap: ${site}/sitemap.xml\nSitemap: ${site}/video-sitemap.xml\n`)
  })

  it("lists the home page, How it works and its topics in the sitemap once per language, and the newsletter page only while subscriptions are on", async () => {
    const locsOf = async (app: typeof handler) => {
      const response = await app(new Request(`${site}/sitemap.xml`), info)
      expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8")
      return [...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])
    }
    const addresses = (paths: string[]) =>
      paths.flatMap((path) =>
        SITE_LANGUAGES.map((language) => `${site}${localePath(language, path)}`)
      )

    // A translated page is listed in every language; an English-only one once.
    const english = (paths: string[]) => paths.map((path) => `${site}${path}`)
    const translated = [
      "/",
      "/how-it-works",
      "/how-it-works/queue",
      "/how-it-works/reviewer",
      "/how-it-works/limits",
      "/how-it-works/needs-you",
      "/how-it-works/digest",
      "/compare",
      ...COMPARE_SLUGS.map((slug) => `/compare/${slug}`),
      "/pricing",
      "/services/setup",
      "/services/managed",
      "/services/team-workflow",
    ]
    const docs = [`/docs`, ...DOC_SLUGS.map((slug) => `/docs/${slug}`), `/changelog`]

    expect(await locsOf(handler)).toEqual([
      ...addresses(translated),
      ...english(docs),
      ...addresses(["/glossary", "/developers", "/security", "/about", "/contact"]),
      ...english(["/privacy", "/terms"]),
    ])
    expect(await locsOf(withNewsletter)).toEqual([
      ...addresses(translated),
      ...english(docs),
      ...addresses(["/subscribe", "/glossary", "/developers", "/security", "/about", "/contact"]),
      ...english(["/privacy", "/terms"]),
    ])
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
  it("keeps the pricing page's links in its language, with no newsletter or blog follow-up", async () => {
    const { html } = await page("/de/pricing", withNewsletter)

    expect(html).toContain(`<link rel="canonical" href="${site}/de/pricing"`)
    expect(html).toContain(`href="/de/contact?service=setup"`)
    expect(element(html, "main")).not.toContain(`data-e2e="pricing-follow"`)
  })

  it("roots every page's breadcrumb trail at the home page's full address", async () => {
    // The home page is the root itself, and the newsletter page has no structured data.
    for (const { path } of SITE_PAGES.filter(({ path }) => path !== "/" && path !== "/subscribe")) {
      const crumbs = jsonLdGraph((await page(path)).html)
        .find((entity) => entity["@type"] === "BreadcrumbList")

      expect((crumbs?.itemListElement as unknown[] | undefined)?.[0], path).toEqual({
        "@type": "ListItem",
        position: 1,
        name: SITE_NAME,
        item: `${site}/`,
      })
    }
  })

  for (const [path, title] of [["/privacy", "Privacy"], ["/terms", "Terms"]]) {
    it(`answers ${path} in English at every address, with its canonical in English`, async () => {
      const { status, html } = await page(path)
      const graph = jsonLdGraph(html)

      expect(status).toBe(200)
      expect(headingOne(html)).toBe(title)
      expect(html).toContain(`<link rel="canonical" href="${site}${path}"`)
      expect(html).not.toMatch(/<link [^>]*hreflang=/)
      expect(graph.find((entity) => entity["@type"] === "WebPage")).toMatchObject({
        url: `${site}${path}`,
        isPartOf: { "@id": `${site}/#website` },
      })
    })
  }

  it("says on /terms that the code is under AGPL-3.0, and on /privacy that nobody but the owner signs in", async () => {
    expect(element((await page("/terms")).html, "main")).toContain("AGPL-3.0")
    expect(element((await page("/privacy")).html, "main")).toContain("only its owner signs in")
  })

  it("shows on each legal page the same day its sitemap entry carries", async () => {
    const day = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" })
    for (
      const [path, updated] of [["/privacy", PRIVACY_HEAD.updated], ["/terms", TERMS_HEAD.updated]]
    ) {
      const { html } = await page(path)

      expect(html, path).toContain(`Last updated ${day.format(new Date(`${updated}T00:00:00Z`))}`)
    }
  })

  it("says on the privacy page that visits are counted in a self-hosted Umami without cookies", async () => {
    const counted = (await page("/privacy", withAnalytics)).html
    const off = (await page("/privacy")).html

    expect(counted).toContain("counts visits with Umami, which I host myself")
    expect(counted).toContain("If your browser sends Do Not Track, nothing is counted.")
    expect(off).toContain("This website keeps no visitor statistics.")
    expect(off).not.toContain("Umami")
  })

  it("links the product's pages, the developers' reading, the three services and the other ways to work with Anton and both legal pages from every page's footer, with no sign-in and no API docs", async () => {
    const footer = element((await page("/")).html, "footer")!

    for (
      const [name, path] of [
        ["How it works", "/how-it-works"],
        ["Security", "/security"],
        ["Compare", "/compare"],
        ["Developers", "/developers"],
        ["Docs", "/docs"],
        ["Changelog", "/changelog"],
        ["Setup", "/services/setup"],
        ["Managed", "/services/managed"],
        ["Team workflow", "/services/team-workflow"],
        ["Write to me", "/contact"],
        ["About me", "/about"],
      ]
    ) expect(hrefOf(linkNamed(footer, name)), name).toBe(path)
    expect(linkNamed(footer, "API docs")).toBeUndefined()
    expect(linkNamed(footer, "Sign in")).toBeUndefined()
    expect(footer).not.toContain("antonshubin.com/book")
    expect(hrefOf(linkNamed(footer, "Pricing"))).toBe("/pricing")
    expect(hrefOf(linkNamed(footer, "Privacy"))).toBe("/privacy")
    expect(hrefOf(linkNamed(footer, "Terms"))).toBe("/terms")
  })

  it("links the repository and the install guide in the footer", async () => {
    const footer = element((await page("/")).html, "footer")!

    expect(footer).toContain(`href="${REPOSITORY_URL}"`)
    expect(footer).toContain(`href="/docs/install"`)
  })

  it("moves the notes API reference that came with Seed to the docs, in the page's language, keeping the query", async () => {
    for (const [from, to] of [["/docs/api", "/docs"], ["/de/docs/api?x=1", "/de/docs?x=1"]]) {
      const response = await handler(new Request(`${site}${from}`), info)

      expect(response.status, from).toBe(301)
      expect(response.headers.get("location"), from).toBe(to)
    }
  })

  it("sends Seed's features pages to How it works and its matching topics, in the page's language", async () => {
    for (
      const [from, to] of [
        ["/features", "/how-it-works"],
        ["/features/issue-queue", "/how-it-works/queue"],
        ["/de/features/reviewer-gate", "/de/how-it-works/reviewer"],
        ["/features/cost-tracking", "/how-it-works/limits"],
      ]
    ) {
      const response = await handler(new Request(`${site}${from}`), info)

      expect(response.status, from).toBe(301)
      expect(response.headers.get("location"), from).toBe(to)
    }
  })

  it("sends the services overview to the pricing page, in the page's language", async () => {
    for (const [from, to] of [["/services", "/pricing"], ["/de/services", "/de/pricing"]]) {
      const response = await handler(new Request(`${site}${from}`), info)

      expect(response.status, from).toBe(301)
      expect(response.headers.get("location"), from).toBe(to)
    }
  })

  it("sends the first doc's address under the old product name to its new one, in the page's language", async () => {
    for (
      const [from, to] of [
        ["/docs/start-with-ringmaster", "/docs/start-with-issuemill"],
        ["/de/docs/start-with-ringmaster", "/de/docs/start-with-issuemill"],
      ]
    ) {
      const response = await handler(new Request(`${site}${from}`), info)

      expect(response.status, from).toBe(301)
      expect(response.headers.get("location"), from).toBe(to)
    }
  })

  it("redirects no post to a moved page, so a form's body is never dropped on the way", async () => {
    const response = await handler(
      new Request(`${site}/docs/api`, {
        method: "POST",
        headers: { origin: site, "sec-fetch-site": "same-origin" },
      }),
      info,
    )

    expect(response.status).not.toBe(301)
    expect(response.headers.get("location")).toBeNull()
  })

  it("draws the start guide at every language's address, in English inside that language's frame", async () => {
    for (const language of SITE_LANGUAGES) {
      const path = localePath(language, "/docs/start-with-issuemill")
      const { status, html } = await page(path)
      const englishOnly = siteTranslator(language).t("LegalPage.englishOnly")

      expect(status, path).toBe(200)
      expect(html, path).toContain(`<html lang="${language}"`)
      expect(headingOne(html), path).toBe("Start with Issuemill")
      if (language === "en") expect(html, path).not.toContain(`data-e2e="english-only"`)
      else expect(html, path).toContain(englishOnly)
      expect(hrefOf(linkNamed(html, "The newsletter")), path).toBe(
        localePath(language, "/subscribe"),
      )
    }
  })

  it("leads /docs with the start guide, then lists every published guide", async () => {
    const { status, html } = await page("/docs")
    const groups = [...html.matchAll(/<h2 id="docs-[^"]*"[^>]*>([\s\S]*?)<\/h2>/g)]
      .map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())
    const first = /<section[^>]*data-e2e="docs-first"[\s\S]*?<\/section>/.exec(html)![0]

    expect(status).toBe(200)
    expect(headingOne(html)).toBe(`${SITE_NAME} docs`)
    expect(groups).toEqual([`New to ${SITE_NAME}?`, "Self-host", "Reference"])
    expect(hrefOf(linkNamed(first, "Start with Issuemill"))).toBe("/docs/start-with-issuemill")
    expect(element(html, "main")).not.toMatch(/\bSeed\b|seedsaas/i)
    for (const slug of DOC_SLUGS) expect(html, slug).toContain(`href="/docs/${slug}"`)
    expect(html).not.toContain(`href="/docs/api"`)
  })

  it("draws a guide in English at a translated address, with its canonical in English", async () => {
    const { status, html } = await page("/de/docs/deploy")

    expect(status).toBe(200)
    expect(headingOne(html)).toBe("Deploy to a server")
    expect(html).toContain(`data-e2e="english-only"`)
    expect(html).toContain(`<link rel="canonical" href="${site}/docs/deploy"`)
    expect(html).not.toContain("Also on the website")
  })

  it("answers 404 for an internal doc, as for an unknown one, with the way to the docs", async () => {
    for (const path of ["/docs/handoff", "/docs/aggregates", "/docs/no-such-doc"]) {
      const { status, html } = await page(path)

      expect(status, path).toBe(404)
      expect(headingOne(html), path).toBe("This doc isn't here")
      expect(html, path).toContain(`href="/docs"`)
    }
  })

  it("shows the changelog's empty state and feed, and links the source", async () => {
    const { status, html } = await page("/changelog")

    expect(status).toBe(200)
    expect(html).toContain(`data-e2e="changelog-empty"`)
    expect(element(html, "main")).toContain(`Its source is on <a href="${REPOSITORY_URL}"`)
    expect(html).toMatch(
      /<link rel="alternate" type="application\/rss\+xml"[^>]*href="https:\/\/www\.example\.com\/changelog\.xml"/,
    )
  })

  it("serves the changelog feed as RSS under the product's name, and names it in robots.txt", async () => {
    const response = await handler(new Request(`${site}/changelog.xml`), info)
    const xml = await response.text()
    const robots = await (await handler(new Request(`${site}/robots.txt`), info)).text()

    expect(response.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8")
    expect(xml).toContain(`<title>${SITE_NAME} changelog</title>`)
    expect(xml).toContain(`<link>${site}/changelog</link>`)
    expect(robots).toContain(`# Changelog feed: ${site}/changelog.xml`)
  })

  it("takes each page's title and description in the page list from the page's own head", async () => {
    for (const { path, title, description } of SITE_PAGES) {
      const { html } = await page(path, withNewsletter)

      expect(metaContent(html, "description"), path).toBe(description)
      const shown = html.match(/<title>([^<]*)<\/title>/)![1].replaceAll("&#39;", "'")
      expect(shown.startsWith(title), `${path}: ${shown}`).toBe(true)
    }
  })

  it("lists every public page in llms.txt, the source, and the newsletter only while it is on", async () => {
    const text = await (await withNewsletter(new Request(`${site}/llms.txt`), info)).text()
    const off = await (await handler(new Request(`${site}/llms.txt`), info)).text()

    expect(text).toMatch(new RegExp(`^# ${SITE_NAME}\n\n> `))
    for (const { path, title, description } of SITE_PAGES) {
      expect(text, path).toContain(`- [${title}](${site}${path}): ${description}\n`)
    }
    expect(text).toContain(REPOSITORY_URL)
    expect(text).not.toMatch(/\bSeed\b|MIT/)
    expect(off).not.toContain(`${site}/subscribe)`)
    expect(off).toContain(`${site}/terms)`)
  })

  it("names no Seed and no MIT licence, and links no sign-up, trial or admin page on any public page, the comparison included", async () => {
    for (const { path } of SITE_PAGES) {
      const { html } = await page(path, withNewsletter)

      expect(html, path).not.toMatch(/seedsaas|\bMIT\b|\/sign-up|\/try\b|\/admin\b/)
      // The developers page names its stack, Seed included; no other page names it.
      if (path !== `/developers`) expect(html, path).not.toMatch(/\bSeed\b/)
    }
  })

  it("names the other products on the comparison pages alone, which only How it works and the footer link", async () => {
    // Each other product's name, and the host of every page its facts were read on. Anthropic's
    // and GitHub's own names and hosts appear across the site, so they are left out.
    const own = (text: string) => /anthropic|claude|github/i.test(text)
    const facts = COMPARE_FACTS.filter(({ product }) => !own(product))
    const names = [...new Set(facts.map(({ product }) => product))]
    const hosts = [...new Set(facts.map(({ source }) => new URL(source).host))]
      .filter((host) => !own(host))
    const comparisons = SITE_PAGES.filter(({ path }) => path.startsWith(COMPARE_PATH))
    for (const { path } of SITE_PAGES.filter((sitePage) => !comparisons.includes(sitePage))) {
      const { html } = await page(path, withNewsletter)

      // The security page cites Anthropic's own terms, which share a host with an alternative's docs.
      const cited = path === SECURITY_PATH
        ? Object.values(ANTHROPIC_TERMS).map((href) => new URL(href).host)
        : []
      for (const other of [...names, ...hosts.filter((host) => !cited.includes(host))]) {
        expect(html, `${path}: ${other}`).not.toContain(other)
      }
      const main = element(html, "main") ?? ``
      if (path !== `/how-it-works`) expect(main, path).not.toContain(`/compare`)
    }
    const compared = (await Promise.all(
      comparisons.map(async ({ path }) => (await page(path, withNewsletter)).html),
    )).join(``)
    for (const name of names) expect(compared).toContain(name)
    expect((await page(`/how-it-works`, withNewsletter)).html).toContain(`href="/compare"`)
  })
})
