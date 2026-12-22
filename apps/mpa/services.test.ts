import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { MEMORY_MAX } from "@server/engine-runs/systemd-runner.ts"
import { serviceHandlers } from "./routes/[[lang]]/services/[slug].tsx"
import {
  PRICES,
  RUN_MEMORY_GB,
  SERVICE_PAGES,
  SERVICE_SLUGS,
  serviceOffers,
  servicePath,
  serviceValues,
  THIRD_PARTY,
} from "./services.ts"
import { contactPath, type ContactService } from "./contact-path.ts"
import { SITE_PAGES } from "./pages.ts"
import { money, websiteNumbers } from "./numbers.ts"
import { SITE_NAME } from "./brand.ts"
import { PERSON_JSON_LD, siteFormat, withoutIsolates } from "./site.tsx"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { headingOne, hrefs, jsonLdGraph, main, pageApp, unescape } from "./page-test-kit.ts"

const open = pageApp([{ path: `/services/:slug`, get: serviceHandlers(true).GET }])
const closed = pageApp([{ path: `/services/:slug`, get: serviceHandlers(false).GET }])

/** The `href` of the link marked `data-e2e="<e2e>"`. */
function linkTo(html: string, e2e: string): string | undefined {
  const tag = html.match(new RegExp(`<a\\b[^>]*data-e2e="${e2e}"[^>]*>`))?.[0]
  return tag ? hrefs(tag)[0] : undefined
}

/** The prices the page's `Service` node offers, in the page's currency. */
function offeredPrices(html: string): { cents: number; currency: string }[] {
  const service = jsonLdGraph(html).find((node) => node[`@type`] === `Service`)
  const offers = (service?.offers ?? []) as {
    priceCurrency: string
    price?: number
    priceSpecification?: { minPrice: number }
  }[]
  return offers.map((offer) => ({
    cents: Math.round((offer.price ?? offer.priceSpecification?.minPrice ?? NaN) * 100),
    currency: offer.priceCurrency,
  }))
}

describe(`the service pages`, () => {
  it(`shows the prices the owner set, written out in English`, async () => {
    const written = { setup: [`$1,500`, `$900`], managed: [`$2,000`], "team-workflow": [`$6,000`] }
    for (const [slug, amounts] of Object.entries(written)) {
      const body = unescape(main((await open(servicePath(slug as ContactService))).html))
      for (const amount of amounts) expect(body).toContain(amount)
    }
  })

  for (const slug of SERVICE_SLUGS) {
    const page = SERVICE_PAGES[slug]
    for (const language of SITE_LANGUAGES) {
      it(`shows the ${slug} heading and every offered price in ${language}`, async () => {
        const format = siteFormat(language)
        const t = siteTranslator(language)
        const { status, html } = await open(localePath(language, servicePath(slug)))
        expect(status).toBe(200)
        const values = { ...serviceValues(format), site: SITE_NAME }
        expect(headingOne(html)).toBe(unescape(t.t(page.heading, values)))
        const prices = offeredPrices(html)
        expect(prices.length).toBeGreaterThan(0)
        const body = unescape(main(html))
        for (const { cents, currency } of prices) {
          expect(currency).toBe(`USD`)
          expect(body).toContain(money(format, cents))
        }
      })
    }

    it(`offers in its structured data exactly the ${slug} prices the page names`, async () => {
      const { html } = await open(servicePath(slug))
      expect(offeredPrices(html).map(({ cents }) => cents)).toEqual(
        serviceOffers(page, true).map(({ cents }) => cents),
      )
    })

    it(`sends both contact buttons of ${slug} to the contact page naming the service`, async () => {
      for (const language of [`en`, `de`] as const) {
        const { html } = await open(localePath(language, servicePath(slug)))
        const expected = localePath(language, contactPath(slug))
        expect(expected).toContain(`?service=${slug}`)
        expect(linkTo(html, `inner-contact`)).toBe(expected)
        expect(linkTo(html, `inner-contact-band`)).toBe(expected)
      }
    })

    it(`marks ${slug} up as a page and a Service the author provides, never an FAQ`, async () => {
      const { html } = await open(servicePath(slug))
      const graph = jsonLdGraph(html)
      const types = graph.map((node) => node[`@type`])
      for (const type of [`WebPage`, `Person`, `BreadcrumbList`, `Service`]) {
        expect(types).toContain(type)
      }
      expect(types).not.toContain(`FAQPage`)
      const service = graph.find((node) => node[`@type`] === `Service`)
      expect((service?.provider as { "@id": string })[`@id`]).toBe(PERSON_JSON_LD[`@id`])
    })
  }

  it(`offers the pilot price on the setup page only while the pilot is open`, async () => {
    const opened = await open(servicePath(`setup`))
    const pilot = money(siteFormat(`en`), PRICES.pilot)
    expect(offeredPrices(opened.html).map(({ cents }) => cents)).toContain(PRICES.pilot)
    expect(opened.html).toContain(`data-e2e="service-pilot"`)
    expect(unescape(main(opened.html))).toContain(pilot)

    const shut = await closed(servicePath(`setup`))
    const t = siteTranslator(`en`)
    expect(offeredPrices(shut.html).map(({ cents }) => cents)).toEqual([PRICES.setup])
    expect(shut.html).not.toContain(`data-e2e="service-pilot"`)
    expect(unescape(shut.html)).not.toContain(pilot)
    expect(unescape(shut.html)).not.toContain(t.t(`Service.pilotQuestion`))
  })

  it(`quotes the run numbers from numbers.json, with dates in the page's language`, async () => {
    const { html } = await open(localePath(`ru`, servicePath(`setup`)))
    const body = main(html)
    expect(body).toContain(new Intl.NumberFormat(`ru`).format(websiteNumbers.runs?.total ?? -1))
    expect(body).not.toMatch(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d\d\b/)
  })

  it(`counts the runs that ended blocked as the ones that asked the owner`, async () => {
    const { html } = await open(servicePath(`setup`))
    const asked = new Intl.NumberFormat(`en`).format(websiteNumbers.runs?.blocked ?? -1)
    expect(main(html)).toContain(`${asked} stopped to ask me a question`)
  })

  it(`leaves out the lines that quote the run numbers, with no placeholder, while numbers.json lacks one`, async () => {
    const lacking = pageApp([{ path: `/services/:slug`, get: serviceHandlers(true).GET }], {
      numbers: { ...websiteNumbers, projects: undefined },
    })
    const quote = `stopped to ask me a question`
    expect(main((await open(servicePath(`setup`))).html)).toContain(quote)
    const body = main((await lacking(servicePath(`setup`))).html)
    expect(body).not.toMatch(/\{\w+\}/)
    expect(body).not.toContain(quote)
  })

  it(`says above the costs, on every service page, how many runs the owner has made`, async () => {
    const numbers = { ...websiteNumbers, projects: undefined }
    const lacking = pageApp([{ path: `/services/:slug`, get: serviceHandlers(true).GET }], {
      numbers,
    })
    const hero = (html: string) =>
      withoutIsolates(
        unescape(main(html).split(`id="costs"`)[0].replace(/<!--.*?-->|<[^>]+>/g, ``)),
      )
    for (const language of SITE_LANGUAGES) {
      const values: Record<string, string> = {
        ...serviceValues(siteFormat(language)),
        site: SITE_NAME,
      }
      const sentence = withoutIsolates(siteTranslator(language).t(`Service.setupProof`, values))
      for (const slug of SERVICE_SLUGS) {
        const path = localePath(language, servicePath(slug))
        expect(hero((await open(path)).html), path).toContain(sentence)
        const without = hero((await lacking(path)).html)
        expect(without, path).not.toContain(sentence.slice(0, sentence.indexOf(values.from)))
      }
    }
  })

  it(`writes no US$ on any English service page`, async () => {
    for (const slug of SERVICE_SLUGS) {
      const { html } = await open(servicePath(slug))
      expect(unescape(html), slug).not.toContain(`US$`)
    }
  })

  it(`fills every number on every service page in every language`, async () => {
    for (const language of SITE_LANGUAGES) {
      for (const slug of SERVICE_SLUGS) {
        const { html } = await open(localePath(language, servicePath(slug)))
        expect(main(html)).not.toMatch(/\{\w+\}/)
      }
    }
  })

  it(`answers 404 for a service that does not exist`, async () => {
    for (const slug of [`cloud`, `constructor`]) {
      expect((await open(servicePath(slug as `setup`))).status).toBe(404)
    }
  })

  it(`names where and when the third-party prices were read, and links back to pricing`, async () => {
    const { html } = await open(servicePath(`setup`))
    const links = hrefs(main(html))
    expect(links).toContain(THIRD_PARTY.claude.source)
    expect(links).toContain(THIRD_PARTY.claude.terms)
    expect(links).toContain(THIRD_PARTY.server.source)
    expect(linkTo(html, `service-pricing`)).toBe(`/pricing`)
    expect(main(html)).toContain(siteFormat(`en`).date(THIRD_PARTY.checkedOn))
  })

  it(`draws the costs as a table with a caption and header scopes`, async () => {
    const { html } = await open(servicePath(`managed`))
    const table = html.match(/<table\b[\s\S]*?<\/table>/)?.[0] ?? ``
    expect(table).toContain(`<caption`)
    expect(table).toContain(`scope="col"`)
    expect(table).toContain(`scope="row"`)
  })

  it(`keeps an Arabic price in reading order, and leaves other languages' prices alone`, () => {
    const arabic = siteFormat(`ar`)
    expect(money(arabic, PRICES.setup)).toBe(`\u20661,500\u00a0US$\u2069`)
    expect(money(arabic, PRICES.setup, `EUR`)).toBe(`\u20661,500\u00a0\u20ac\u2069`)
    expect(money(siteFormat(`en`), PRICES.setup)).toBe(`$1,500`)
    expect(money(siteFormat(`de`), PRICES.setup)).toBe(`1.500\u00a0$`)
  })

  it(`sizes the example server from the memory cap each run really has`, () => {
    expect(`${RUN_MEMORY_GB}G`).toBe(MEMORY_MAX)
    expect(THIRD_PARTY.server.memoryGb).toBeGreaterThanOrEqual(RUN_MEMORY_GB * 4)
  })

  it(`lists every service page in the sitemap's pages`, () => {
    const paths = SITE_PAGES.map(({ path }) => path)
    for (const slug of SERVICE_SLUGS) expect(paths).toContain(servicePath(slug))
  })
})
