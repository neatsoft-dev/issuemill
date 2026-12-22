import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import Compare from "./routes/[[lang]]/compare.tsx"
import { handler as comparison } from "./routes/[[lang]]/compare/[slug].tsx"
import {
  CHECKED_ON,
  COMPARE_PAGES,
  COMPARE_PATH,
  comparePath,
  isCompareSlug,
} from "./compare-data.ts"
import { contactPath } from "./contact-path.ts"
import { SITE_PAGES } from "./pages.ts"
import { money, websiteNumbers } from "./numbers.ts"
import { PRICES, THIRD_PARTY } from "./services.ts"
import { siteFormat } from "./site.tsx"
import { SITE_NAME } from "./brand.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import type { Language } from "@domain/identity"
import {
  headingOne,
  hrefs,
  jsonLdGraph,
  main,
  pageApp,
  TEST_CONFIG,
  unescape,
} from "./page-test-kit.ts"

const get = pageApp([
  { path: COMPARE_PATH, component: Compare },
  { path: `${COMPARE_PATH}/:slug`, get: comparison.GET },
])

/** The `@type` of every node of the page's structured data. */
const types = (html: string) => jsonLdGraph(html).map((node) => node[`@type`])

/** The page's "In short" box alone. */
const inShort = (html: string) => main(html).split(`data-e2e="tldr-box"`)[1].split(`</section>`)[0]

/** The stem of "hosted" in each language's `CmpHub.colHosted`. */
const HOSTED: Record<Language, string> = {
  en: `hosted`,
  ar: `مستضاف`,
  de: `gehostet`,
  es: `alojado`,
  fr: `hébergé`,
  ja: `ホスト型`,
  "pt-BR": `hospedado`,
  ru: `облачн`,
  "zh-CN": `托管`,
}

describe(`the comparison pages`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`asks each page's question as its heading in ${language}`, async () => {
      const t = siteTranslator(language)
      const hub = await get(localePath(language, COMPARE_PATH))
      expect(hub.status).toBe(200)
      expect(headingOne(hub.html)).toBe(unescape(t.t(`CmpHub.heading`, { site: SITE_NAME })))
      for (const page of COMPARE_PAGES) {
        const { status, html } = await get(localePath(language, comparePath(page.slug)))
        expect(status).toBe(200)
        expect(headingOne(html)).toBe(unescape(t.t(page.heading, { site: SITE_NAME })))
      }
    })
  }

  for (const language of SITE_LANGUAGES) {
    it(`puts every price the service costs in the hiring page's "In short" in ${language}`, async () => {
      const { html } = await get(localePath(language, comparePath(`hire-a-developer`)))
      const format = siteFormat(language)
      expect(inShort(html)).toContain(money(format, PRICES.setup))
      expect(inShort(html)).toContain(money(format, PRICES.managedFrom))
      expect(inShort(html)).toContain(money(format, THIRD_PARTY.claude.maxFrom))
      expect(inShort(html)).toContain(money(format, THIRD_PARTY.server.monthly, `EUR`))
    })

    it(`names Claude Code and hosted agents in the limit row's note in ${language}`, async () => {
      const note = siteTranslator(language).t(`CmpHub.rowLimitNote`)
      expect(note).toContain(`Claude Code`)
      expect(note.toLowerCase()).toContain(HOSTED[language])
      const { html } = await get(localePath(language, COMPARE_PATH))
      expect(unescape(main(html))).toContain(note)
    })
  }

  it(`gives a freelance rate on the hiring page, read on the day it was checked`, async () => {
    const { html } = await get(comparePath(`hire-a-developer`))
    const card =
      main(html).split(`data-e2e="compare-fact"`).find((part) =>
        part.includes(`platform YunoJuno`)
      ) ?? ``
    expect(hrefs(card)).toContain(
      `https://www.yunojuno.com/freelancer-rates-report/software-engineering-contractor-rates`,
    )
    expect(card).toContain(`$88 an hour in 2025`)
    expect(card).toContain(`<time datetime="2026-12-22"`)
  })

  it(`links every fact about another product to the page it was read on, with the day`, async () => {
    for (const page of COMPARE_PAGES) {
      const { html } = await get(comparePath(page.slug))
      const facts = page.sections.flatMap(({ facts }) => facts ?? [])
      const cards = main(html).split(`data-e2e="compare-fact"`).slice(1)
      expect(cards.length, page.slug).toBe(facts.length)
      facts.forEach((fact, i) => {
        expect(hrefs(cards[i]), fact.text).toContain(fact.source)
        expect(cards[i], fact.text).toContain(`<time datetime="${fact.checkedOn}"`)
      })
    }
  })

  it(`ends each other option's page by saying when that option is the better pick`, async () => {
    for (const page of COMPARE_PAGES) {
      const { html } = await get(comparePath(page.slug))
      expect(main(html), page.slug).toContain(`id="better-pick"`)
    }
  })

  it(`links the hub's cards to each comparison in the reader's language`, async () => {
    const { html } = await get(localePath(`de`, COMPARE_PATH))
    const links = hrefs(main(html))
    for (const { slug } of COMPARE_PAGES) {
      expect(links).toContain(localePath(`de`, comparePath(slug)))
    }
  })

  it(`marks the hub up as a WebPage and each comparison as an Article, with no FAQ`, async () => {
    const hub = types((await get(COMPARE_PATH)).html)
    expect(hub).toContain(`WebPage`)
    expect(hub).toContain(`BreadcrumbList`)
    expect(hub).not.toContain(`FAQPage`)
    for (const { slug } of COMPARE_PAGES) {
      const graph = jsonLdGraph((await get(comparePath(slug))).html)
      const article = graph.find((node) => node[`@type`] === `Article`)
      expect(article?.dateModified, slug).toBe(CHECKED_ON)
      expect(graph.map((node) => node[`@type`]), slug).not.toContain(`FAQPage`)
    }
  })

  it(`puts the contact button in the hero of the hiring page alone`, async () => {
    for (const { slug, heroContact } of COMPARE_PAGES) {
      const { html } = await get(localePath(`es`, comparePath(slug)))
      expect(html.includes(`data-e2e="inner-contact"`), slug).toBe(heroContact === true)
      expect(hrefs(main(html)), slug).toContain(localePath(`es`, contactPath()))
    }
  })

  // The site's header is the site spine's; this checks what these pages draw themselves.
  it(`offers no sign-in in its content, since sign-ups are closed`, async () => {
    for (const path of [COMPARE_PATH, ...COMPARE_PAGES.map(({ slug }) => comparePath(slug))]) {
      const { html } = await get(path)
      for (const link of hrefs(main(html))) {
        expect(link, path).not.toContain(new URL(TEST_CONFIG.apiOrigin).host)
        expect(link, path).not.toMatch(/sign-?in|log-?in/i)
      }
    }
  })

  it(`quotes the hiring page's run numbers from numbers.json, with dates in the page's language`, async () => {
    const { html } = await get(localePath(`ru`, comparePath(`hire-a-developer`)))
    const body = main(html)
    expect(body).toContain(new Intl.NumberFormat(`ru`).format(websiteNumbers.runs?.total ?? -1))
    expect(body).not.toMatch(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d\d\b/)
  })

  it(`counts the runs that ended blocked as the ones that asked the owner`, async () => {
    const { html } = await get(comparePath(`hire-a-developer`))
    const asked = new Intl.NumberFormat(`en`).format(websiteNumbers.runs?.blocked ?? -1)
    expect(main(html)).toContain(`${asked} stopped to ask me a question`)
  })

  it(`leaves out the lines that quote the run numbers, with no placeholder, while numbers.json lacks one`, async () => {
    const lacking = pageApp([{ path: `${COMPARE_PATH}/:slug`, get: comparison.GET }], {
      numbers: { ...websiteNumbers, projects: undefined },
    })
    const quote = `stopped to ask me a question`
    expect(main((await get(comparePath(`hire-a-developer`))).html)).toContain(quote)
    const body = main((await lacking(comparePath(`hire-a-developer`))).html)
    expect(body).not.toMatch(/\{\w+\}/)
    expect(body).not.toContain(quote)
    // The price line quotes no run number, so it stays.
    const short = inShort((await lacking(comparePath(`hire-a-developer`))).html)
    expect(short).toContain(money(siteFormat(`en`), PRICES.setup))
  })

  it(`writes no US$ on the English hiring page, which quotes what a change costs`, async () => {
    expect(unescape((await get(comparePath(`hire-a-developer`))).html)).not.toContain(`US$`)
  })

  it(`fills every number on every comparison in every language`, async () => {
    for (const language of SITE_LANGUAGES) {
      for (const { slug } of COMPARE_PAGES) {
        expect(main((await get(localePath(language, comparePath(slug)))).html)).not.toMatch(
          /\{\w+\}/,
        )
      }
    }
  })

  it(`answers the site's 404 for an unknown comparison, constructor too`, async () => {
    for (const slug of [`nope`, `constructor`, `__proto__`]) {
      expect(isCompareSlug(slug)).toBe(false)
      const { status, html } = await get(localePath(`fr`, `${COMPARE_PATH}/${slug}`))
      expect(status, slug).toBe(404)
      expect(html, slug).toContain(`noindex`)
    }
  })

  it(`lists the hub and every comparison in the sitemap and llms.txt's page list`, () => {
    const paths = SITE_PAGES.map(({ path }) => path)
    expect(paths).toContain(COMPARE_PATH)
    for (const { slug } of COMPARE_PAGES) expect(paths).toContain(comparePath(slug))
  })

  it(`links How it works from the hub in the page's language`, async () => {
    for (const language of [`en`, `de`, `ar`] as const) {
      const { html } = await get(localePath(language, COMPARE_PATH))

      expect(hrefs(main(html)), language).toContain(localePath(language, `/how-it-works`))
    }
  })
})
