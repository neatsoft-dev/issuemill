import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import About, { MANAGED_PATH, SETUP_PATH } from "./routes/[[lang]]/about.tsx"
import Glossary from "./routes/[[lang]]/glossary.tsx"
import { ABOUT_PATH } from "./components/inner-page.tsx"
import { AUTHOR_URL, SITE_NAME } from "./brand.ts"
import { contactPath } from "./contact-path.ts"
import { GLOSSARY_PATH } from "./glossary.ts"
import { SITE_PAGES } from "./pages.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { headingOne, hrefs, jsonLdGraph, main, pageApp, unescape } from "./page-test-kit.ts"

const get = pageApp([
  { path: ABOUT_PATH, component: About },
  { path: GLOSSARY_PATH, component: Glossary },
])

describe(`the about page`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`asks who builds it as its heading in ${language}`, async () => {
      const { status, html } = await get(localePath(language, ABOUT_PATH))
      expect(status).toBe(200)
      expect(headingOne(html)).toBe(
        unescape(siteTranslator(language).t(`About.heading`, { site: SITE_NAME })),
      )
    })
  }

  it(`fills the product's name into its description in every language`, async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await get(localePath(language, ABOUT_PATH))
      expect(html).not.toContain(`{site}`)
    }
  })

  it(`writes the project count's dates in the page's language`, async () => {
    const { html } = await get(localePath(`ru`, ABOUT_PATH))
    expect(main(html)).toMatch(/2026/)
    expect(main(html)).not.toMatch(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d\d\b/)
  })

  it(`names the author without linking the page to itself`, async () => {
    const { html } = await get(localePath(`de`, ABOUT_PATH))
    expect(hrefs(main(html))).not.toContain(localePath(`de`, ABOUT_PATH))
  })

  it(`links every other inner page's byline to the about page`, async () => {
    const { html } = await get(localePath(`de`, GLOSSARY_PATH))
    expect(hrefs(main(html))).toContain(localePath(`de`, ABOUT_PATH))
  })

  it(`links the author's own site once, and sends the primary action to the contact page`, async () => {
    const { html } = await get(localePath(`de`, ABOUT_PATH))
    const links = hrefs(main(html))
    expect(links.filter((href) => href === AUTHOR_URL).length).toBe(1)
    expect(html).not.toContain(`data-e2e="inner-contact"`)
    expect(html).toContain(`data-e2e="inner-contact-band"`)
    expect(links).toContain(localePath(`de`, contactPath()))
  })

  it(`links each paid service to its own page`, async () => {
    const { html } = await get(localePath(`de`, ABOUT_PATH))
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([localePath(`de`, SETUP_PATH), localePath(`de`, MANAGED_PATH)]),
    )
  })

  it(`ends with "Read next" to how it works and the security page`, async () => {
    const { html } = await get(localePath(`de`, ABOUT_PATH))
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([localePath(`de`, `/how-it-works`), localePath(`de`, `/security`)]),
    )
  })

  it(`marks the page up as an AboutPage by its author, with its trail`, async () => {
    const { html } = await get(ABOUT_PATH)
    const graph = jsonLdGraph(html)
    const page = graph.find((node) => node[`@type`] === `AboutPage`)
    expect(page?.name).toBe(siteTranslator(`en`).t(`About.title`, { site: SITE_NAME }))
    expect(graph.some((node) => node[`@type`] === `Person`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `BreadcrumbList`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `FAQPage`)).toBe(false)
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(ABOUT_PATH)
  })
})
