import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import Glossary from "./routes/[[lang]]/glossary.tsx"
import { GLOSSARY, GLOSSARY_PATH, GLOSSARY_TERMS, glossaryPath } from "./glossary.ts"
import { contactPath } from "./contact-path.ts"
import { InnerPage } from "./components/inner-page.tsx"
import { SITE_PAGES } from "./pages.ts"
import { SITE_NAME } from "./brand.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import {
  headingOne,
  hrefs,
  jsonLdGraph,
  main,
  pageApp,
  TEST_CONFIG,
  unescape,
} from "./page-test-kit.ts"

/** A page of three sections, too short for "On this page". */
function ShortPage() {
  const section = (id: string) => ({ id, title: id, children: <p>{id}</p> })
  const name = `Short`
  return (
    <InnerPage
      crumb={name}
      title={name}
      updated="2026-12-02"
      lead={`A short page.`}
      from="glossary"
      sections={[section(`one`), section(`two`), section(`three`)]}
    />
  )
}

const get = pageApp([
  { path: GLOSSARY_PATH, component: Glossary },
  { path: `/short`, component: ShortPage },
])
const TERMS = GLOSSARY_TERMS

describe(`the glossary`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`defines every term under its own anchor in ${language}`, async () => {
      const t = siteTranslator(language)
      const { status, html } = await get(localePath(language, GLOSSARY_PATH))
      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(t.t(`Glossary.heading`)))
      const body = unescape(main(html))
      for (const { id, name, text } of TERMS) {
        expect(body).toContain(`<dt id="${id}"`)
        expect(body).toContain(t.t(name))
        expect(body).toContain(t.t(text, { site: SITE_NAME }))
      }
    })
  }

  it(`marks every term up as a DefinedTerm of one set, each at its own anchor`, async () => {
    const { html } = await get(GLOSSARY_PATH)
    const graph = jsonLdGraph(html)
    const set = graph.find((node) => node[`@type`] === `DefinedTermSet`)
    const url = `${TEST_CONFIG.webAppOrigin}${GLOSSARY_PATH}`
    expect(set?.[`@id`]).toBe(`${url}#terms`)
    const terms = set?.hasDefinedTerm as { url: string; inDefinedTermSet: { "@id": string } }[]
    expect(terms.map((term) => term.url)).toEqual(TERMS.map(({ id }) => `${url}#${id}`))
    expect(terms.every((term) => term.inDefinedTermSet[`@id`] === `${url}#terms`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `BreadcrumbList`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `FAQPage`)).toBe(false)
  })

  it(`asks for contact only in the closing band, in the page's language`, async () => {
    const { html } = await get(localePath(`de`, GLOSSARY_PATH))
    expect(html).not.toContain(`data-e2e="inner-contact"`)
    expect(html).toContain(`data-e2e="inner-contact-band"`)
    expect(hrefs(main(html))).toContain(localePath(`de`, contactPath()))
  })

  it(`ends with "Read next", linking pricing and the docs in the page's language`, async () => {
    const { html } = await get(localePath(`de`, GLOSSARY_PATH))
    expect(html).toContain(`data-e2e="inner-read-next"`)
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([localePath(`de`, `/pricing`), localePath(`de`, `/docs`)]),
    )
  })

  it(`turns the "Read next" arrows once in Arabic, by the icon's own mirroring`, async () => {
    const { html } = await get(localePath(`ar`, GLOSSARY_PATH))
    expect(html).toContain(`data-e2e="inner-read-next"`)
    expect(main(html)).not.toContain(`rtl:rotate-180`)
  })

  it(`leaves "On this page" out of a page with fewer than four sections`, async () => {
    const { html } = await get(`/short`)
    expect(html).toContain(`<h2 id="one"`)
    expect(hrefs(html)).not.toContain(`#one`)
  })

  it(`lists the four groups under "On this page", since it has four or more`, async () => {
    const { html } = await get(GLOSSARY_PATH)
    for (const { id } of GLOSSARY) expect(hrefs(main(html))).toContain(`#${id}`)
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(GLOSSARY_PATH)
  })

  it(`gives a term's address on the glossary`, () => {
    expect(glossaryPath(`ci`)).toBe(`/glossary#ci`)
  })
})

describe(`the contact path`, () => {
  it(`names the service a page sells, and nothing for any other page`, () => {
    expect(contactPath()).toBe(`/contact`)
    expect(contactPath(`setup`)).toBe(`/contact?service=setup`)
    expect(localePath(`ar`, contactPath(`managed`))).toBe(`/ar/contact?service=managed`)
  })
})
