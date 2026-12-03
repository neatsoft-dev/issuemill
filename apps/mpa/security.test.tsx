import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import Security, { ANTHROPIC_TERMS, SECURITY_PATH } from "./routes/[[lang]]/security.tsx"
import { contactPath } from "./contact-path.ts"
import { glossaryPath } from "./glossary.ts"
import { SITE_PAGES } from "./pages.ts"
import { SITE_NAME } from "./brand.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { headingOne, hrefs, jsonLdGraph, main, pageApp, unescape } from "./page-test-kit.ts"

const get = pageApp([{ path: SECURITY_PATH, component: Security }])

describe(`the security page`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`asks what a run can touch as its heading in ${language}`, async () => {
      const { status, html } = await get(localePath(language, SECURITY_PATH))
      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(siteTranslator(language).t(`Security.heading`)))
    })
  }

  it(`links Anthropic's legal page and both terms, with the day they were read`, async () => {
    const { html } = await get(SECURITY_PATH)
    const body = main(html)
    expect(hrefs(body)).toEqual(expect.arrayContaining(Object.values(ANTHROPIC_TERMS)))
    expect(body).toContain(`<q cite="${ANTHROPIC_TERMS.legal}" lang="en">`)
    expect(body).toMatch(
      /data-e2e="security-terms-source"[^>]*>Read on (2 Dec(ember)? 2026|Dec(ember)? 2, 2026)/,
    )
  })

  it(`marks Anthropic's English words as English on a translated page`, async () => {
    const { html } = await get(localePath(`de`, SECURITY_PATH))
    expect(main(html)).toContain(`<q cite="${ANTHROPIC_TERMS.legal}" lang="en">`)
  })

  it(`links each jargon term it uses to the glossary`, async () => {
    const { html } = await get(SECURITY_PATH)
    const links = hrefs(main(html))
    for (
      const id of [
        `run`,
        `server`,
        `agent`,
        `github-issue`,
        `repository`,
        `claude-subscription`,
        `daily-limit`,
        `reviewer-agent`,
        `merge`,
        `pull-request`,
        `ci`,
      ] as const
    ) expect(links).toContain(glossaryPath(id))
  })

  it(`sends a security report and the one primary action to the contact page`, async () => {
    const { html } = await get(localePath(`de`, SECURITY_PATH))
    expect(html).not.toContain(`data-e2e="inner-contact"`)
    expect(html).toContain(`data-e2e="inner-contact-band"`)
    const contact = localePath(`de`, contactPath())
    expect(hrefs(main(html)).filter((href) => href === contact).length).toBe(2)
  })

  it(`ends with "Read next" to how it works and the developers' page`, async () => {
    const { html } = await get(localePath(`de`, SECURITY_PATH))
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([localePath(`de`, `/how-it-works`), localePath(`de`, `/developers`)]),
    )
  })

  it(`marks the page up as a TechArticle with its trail and no FAQ`, async () => {
    const { html } = await get(SECURITY_PATH)
    const graph = jsonLdGraph(html)
    const article = graph.find((node) => node[`@type`] === `TechArticle`)
    expect(article?.headline).toBe(siteTranslator(`en`).t(`Security.title`, { site: SITE_NAME }))
    expect(article?.dateModified).toBe(`2026-12-02`)
    expect(graph.some((node) => node[`@type`] === `BreadcrumbList`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `FAQPage`)).toBe(false)
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(SECURITY_PATH)
  })
})
