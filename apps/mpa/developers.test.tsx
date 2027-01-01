import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { MEMORY_MAX, runtimeMaxSec, TASKS_MAX } from "@server/engine-runs/+lib.ts"
import { LEAD_DEADLINE_SEC } from "@server/engine-queue/+lib.ts"
import Developers, { DEVELOPERS_PATH } from "./routes/[[lang]]/developers.tsx"
import { REPOSITORY_URL } from "./brand.ts"
import { contactPath } from "./contact-path.ts"
import { stageActions } from "./config.ts"
import { SITE_PAGES } from "./pages.ts"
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

const routes = [{ path: DEVELOPERS_PATH, component: Developers }]
const get = pageApp(routes, { newsletter: true })
const getWithoutNewsletter = pageApp(routes)

describe(`the developers page`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`asks its question as the heading in ${language}`, async () => {
      const { status, html } = await get(localePath(language, DEVELOPERS_PATH))
      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(siteTranslator(language).t(`Dev.heading`)))
    })
  }

  it(`states the systemd limits the run code actually sets`, async () => {
    const body = main((await get(DEVELOPERS_PATH)).html)
    for (
      const property of [
        `RuntimeMaxSec=${runtimeMaxSec(LEAD_DEADLINE_SEC)}`,
        `KillMode=control-group`,
        `MemoryMax=${MEMORY_MAX}`,
        `TasksMax=${TASKS_MAX}`,
      ]
    ) expect(body).toContain(`>${property}</code>`)
  })

  it(`is a TechArticle with its trail, and no FAQPage`, async () => {
    const graph = jsonLdGraph((await get(DEVELOPERS_PATH)).html)
    const url = `${TEST_CONFIG.webAppOrigin}${DEVELOPERS_PATH}`
    const article = graph.find((node) => node[`@type`] === `TechArticle`)
    expect(article?.[`@id`]).toBe(`${url}#article`)
    expect(article?.headline).toBe(siteTranslator(`en`).t(`Dev.heading`))
    expect(graph.some((node) => node[`@type`] === `BreadcrumbList`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `FAQPage`)).toBe(false)
  })

  it(`asks for contact only in the closing band, and reads on to How it works and Security`, async () => {
    const { html } = await get(localePath(`de`, DEVELOPERS_PATH))
    expect(html).not.toContain(`data-e2e="inner-contact"`)
    expect(html).toContain(`data-e2e="inner-contact-band"`)
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([
        localePath(`de`, contactPath()),
        localePath(`de`, `/how-it-works`),
        localePath(`de`, `/security`),
      ]),
    )
  })

  it(`links the source and the install guide, in the note under the title and the install section`, async () => {
    const { html } = await get(DEVELOPERS_PATH)
    const links = hrefs(main(html))
    expect(links).toContain(REPOSITORY_URL)
    expect(links.filter((href) => href === `/docs/install`)).toHaveLength(2)
  })

  it(`offers the email list in the install section, in place of the footer's form`, async () => {
    const { html } = await get(DEVELOPERS_PATH)
    expect(main(html)).toContain(`data-e2e="developers-subscribe-email"`)
    expect(html).not.toContain(`data-e2e="footer-subscribe-email"`)
  })

  it(`labels its newsletter button with the stage's promise, not new posts`, async () => {
    const { html } = await get(DEVELOPERS_PATH)
    expect(main(html)).toMatch(
      new RegExp(
        `data-e2e="developers-subscribe-submit"[^>]*>\\s*${
          siteTranslator(`en`).t(stageActions().subscribe)
        }\\s*<`,
      ),
    )
    expect(main(html)).not.toContain(siteTranslator(`en`).t(`NewsletterForm.submitPosts`))
  })

  it(`keeps the install guide's link, with no form, while the newsletter is off`, async () => {
    const { html } = await getWithoutNewsletter(DEVELOPERS_PATH)
    expect(html).not.toContain(`subscribe-email`)
    expect(hrefs(main(html))).toContain(`/docs/install`)
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(DEVELOPERS_PATH)
  })
})
