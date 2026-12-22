import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { PRICING_OFFERS, pricingPage } from "./routes/[[lang]]/pricing.tsx"
import { money } from "./numbers.ts"
import { PRICES, SERVICES_UPDATED, THIRD_PARTY } from "./services.ts"
import { siteFormat } from "./site.tsx"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { headingOne, hrefs, jsonLdGraph, main, pageApp, unescape } from "./page-test-kit.ts"

const open = pageApp([{ path: `/pricing`, component: pricingPage(true) }])
const closed = pageApp([{ path: `/pricing`, component: pricingPage(false) }])

/** The `href` of the link marked `data-e2e="<e2e>"`. */
function linkTo(html: string, e2e: string): string | undefined {
  const tag = html.match(new RegExp(`<a\\b[^>]*data-e2e="${e2e}"[^>]*>`))?.[0]
  return tag ? hrefs(tag)[0] : undefined
}

/** The page's `OfferCatalog` offers, each as its whole-cent price and its page. */
function catalogOffers(html: string): { cents: number; url: string }[] {
  const catalog = jsonLdGraph(html).find((node) => node[`@type`] === `OfferCatalog`)
  const offers = (catalog?.itemListElement ?? []) as {
    url: string
    price?: number
    priceSpecification?: { minPrice: number }
  }[]
  return offers.map((offer) => ({
    cents: Math.round((offer.price ?? offer.priceSpecification?.minPrice ?? NaN) * 100),
    url: offer.url,
  }))
}

describe(`the pricing page`, () => {
  it(`shows the four offers in order, cheapest first, each with its price`, async () => {
    const { html } = await open(`/pricing`)
    const t = siteTranslator(`en`)
    const offers = html.slice(html.indexOf(`data-e2e="pricing-offers"`), html.indexOf(`id="costs"`))
    const names = [...offers.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/g)].map(([, name]) =>
      unescape(name.replace(/<[^>]+>/g, ``)).trim()
    )

    expect(headingOne(html)).toBe(t.t(`Pricing.h1`))
    expect(names).toEqual(PRICING_OFFERS.map(({ name }) => t.t(name)))
    expect(names[0]).toBe(`Run it yourself`)
    for (const amount of [`Free`, `$1,500`, `$2,000`, `$6,000`]) {
      expect(unescape(offers)).toContain(amount)
    }
  })

  for (const language of [`en`, `de`] as const) {
    it(`asks about each paid offer on the contact page and sends the free one to the developers' page, in ${language}`, async () => {
      const { html } = await open(localePath(language, `/pricing`))
      expect(linkTo(html, `pricing-offer-free`)).toBe(localePath(language, `/developers`))
      for (const service of [`setup`, `managed`, `team-workflow`]) {
        expect(linkTo(html, `pricing-offer-${service}`)).toBe(
          `${localePath(language, `/contact`)}?service=${service}`,
        )
        expect(linkTo(html, `pricing-included-${service}`)).toBe(
          localePath(language, `/services/${service}`),
        )
      }
    })
  }

  it(`shows the pilot price and offers it in the structured data only while the pilot is open`, async () => {
    const pilot = `$${(PRICES.pilot / 100).toLocaleString(`en`)} for the first five`

    const opened = await open(`/pricing`)
    expect(opened.html).toContain(`data-e2e="pricing-pilot"`)
    expect(unescape(main(opened.html))).toContain(pilot)
    expect(catalogOffers(opened.html).map(({ cents }) => cents)).toContain(PRICES.pilot)

    const shut = await closed(`/pricing`)
    expect(shut.html).not.toContain(`data-e2e="pricing-pilot"`)
    expect(unescape(shut.html)).not.toContain(pilot)
    expect(catalogOffers(shut.html).map(({ cents }) => cents)).toEqual([
      0,
      PRICES.setup,
      PRICES.managedFrom,
      PRICES.teamFrom,
    ])
  })

  it(`reads the costs table from the third-party prices, with their sources and the day they were checked`, async () => {
    const { html } = await open(`/pricing`)
    const say = siteTranslator(`en`)
    const costs = html.slice(html.indexOf(`id="costs"`), html.indexOf(`id="yours"`))
    const table = costs.match(/<table\b[\s\S]*?<\/table>/)?.[0] ?? ``
    const format = siteFormat(`en`)

    expect(table).toContain(`<caption`)
    expect(table).toContain(`scope="row"`)
    expect(unescape(table)).toContain(money(format, THIRD_PARTY.claude.teamPremiumMonthly))
    expect(unescape(table)).toContain(money(format, THIRD_PARTY.server.monthly, `EUR`))
    expect(hrefs(costs)).toEqual(expect.arrayContaining([
      THIRD_PARTY.claude.source,
      THIRD_PARTY.claude.terms,
      THIRD_PARTY.server.source,
    ]))
    expect(costs).toContain(format.date(THIRD_PARTY.checkedOn))
    expect(unescape(costs)).toContain(say.t(`Service.costsNothingOnTop`))
  })

  for (const language of [`en`, `ar`] as const) {
    it(`draws the trail home above the heading and leaves the contact link to the closing band, in ${language}`, async () => {
      const t = siteTranslator(language)
      const body = main((await open(localePath(language, `/pricing`))).html)
      const hero = body.slice(0, body.indexOf(`id="offers"`))
      const trail = hero.match(/<nav\b[\s\S]*?<\/nav>/)?.[0] ?? ``

      expect(hrefs(trail)).toEqual([localePath(language, `/`)])
      expect(unescape(trail.replace(/<[^>]+>/g, ``))).toContain(t.t(`Pricing.crumb`))
      expect(hrefs(hero)).not.toContain(localePath(language, `/contact`))
      expect(hrefs(body).filter((href) => href === localePath(language, `/contact`))).toHaveLength(
        1,
      )
    })
  }

  it(`keeps every direction isolate out of the Arabic page's title, meta and structured data`, async () => {
    const { html } = await open(localePath(`ar`, `/pricing`))
    const head = [
      ...html.matchAll(/<title\b[^>]*>[\s\S]*?<\/title>/g),
      ...html.matchAll(/<meta\b[^>]*>/g),
      ...html.matchAll(/<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g),
    ].map(([tag]) => tag).join(`\n`)

    expect(head).toContain(`US$`)
    expect(head).not.toMatch(/[\u2066-\u2069]|\\u206[6-9]/)
  })

  it(`says in every language that running it yourself is free once the source opens`, async () => {
    for (const language of SITE_LANGUAGES) {
      const t = siteTranslator(language)
      const { html } = await open(localePath(language, `/pricing`))
      const costs = html.slice(html.indexOf(`id="costs"`), html.indexOf(`id="yours"`))
      const row = [...costs.matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map(([tr]) => tr)
        .find((tr) => tr.includes(`AGPL-3.0`)) ?? ``
      // The words `Pricing.freeFits` uses for the source opening: Japanese and Chinese put them
      // before the features, the other languages end with them.
      const clauses = t.t(`Pricing.freeFits`).split(/[.,。、，،]/).filter(Boolean)
      const opening = clauses.at(language === `ja` || language === `zh-CN` ? -2 : -1)!.trim()

      if (language === `en`) expect(opening).toBe(`once the source opens`)
      expect(unescape(row.replace(/<[^>]+>/g, ``))).toContain(opening)
    }
  })

  it(`writes no US$ on the English page`, async () => {
    expect(unescape((await open(`/pricing`)).html)).not.toContain(`US$`)
  })

  it(`offers no sign-up, trial, live demo or cloud to join`, async () => {
    const body = unescape(main((await open(`/pricing`)).html))
    expect(body).not.toMatch(/sign[ -]?up|free trial|\btry it\b|live demo|<form\b/i)
  })

  it(`describes the page, its offers and its five questions in the structured data, dated by the services`, async () => {
    const { html } = await open(`/pricing`)
    const graph = jsonLdGraph(html)
    const page = graph.find((node) => node[`@type`] === `WebPage`)
    const faq = graph.find((node) => node[`@type`] === `FAQPage`)
    const questions = (faq?.mainEntity ?? []) as { acceptedAnswer: { text: string } }[]

    expect(page?.dateModified).toBe(SERVICES_UPDATED)
    expect(catalogOffers(html).map(({ url }) => new URL(url).pathname)).toEqual([
      `/developers`,
      `/services/setup`,
      `/services/setup`,
      `/services/managed`,
      `/services/team-workflow`,
    ])
    expect(questions).toHaveLength(5)
    const body = unescape(main(html))
    for (const { acceptedAnswer } of questions) expect(body).toContain(acceptedAnswer.text)
    expect(html.slice(html.indexOf(`id="questions"`)).match(/<details\b/g)).toHaveLength(5)
  })

  it(`fills every value in every language`, async () => {
    for (const language of SITE_LANGUAGES) {
      const { status, html } = await open(localePath(language, `/pricing`))
      expect(status).toBe(200)
      expect(main(html)).not.toMatch(/\{\w+\}/)
    }
  })
})
