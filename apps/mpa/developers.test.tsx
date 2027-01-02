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

  it(`points the closing band to the install guide on the source stage, and reads on to How it works and Security`, async () => {
    const { html } = await get(localePath(`de`, DEVELOPERS_PATH))
    expect(html).not.toContain(`data-e2e="inner-contact"`)
    expect(html).toContain(`data-e2e="inner-contact-band"`)
    expect(hrefs(main(html))).toEqual(
      expect.arrayContaining([
        localePath(`de`, `/docs/install`),
        localePath(`de`, `/how-it-works`),
        localePath(`de`, `/security`),
      ]),
    )
    const closing = main(html).match(/<a\b[^>]*data-e2e="inner-contact-band"[^>]*>/)?.[0]
    expect(closing).toContain(`href="${localePath(`de`, `/docs/install`)}"`)
    expect(closing).not.toContain(`data-umami-event="contact"`)
  })

  it(`shows install, source, and copyable clone command in the hero on the source stage in all 9 languages`, async () => {
    for (const language of SITE_LANGUAGES) {
      const { html } = await get(localePath(language, DEVELOPERS_PATH))
      const body = main(html)
      const t = siteTranslator(language)
      expect(body, language).toContain(`data-e2e="developers-hero-actions"`)
      expect(body, language).toContain(`data-e2e="developers-install-cta"`)
      expect(body, language).toContain(`data-e2e="developers-source-cta"`)
      expect(body, language).toContain(`data-e2e="developers-clone"`)
      expect(body, language).toContain(`git clone ${REPOSITORY_URL}.git ~/issuemill`)
      expect(body, language).toContain(t.t(`Dev.installAction`))
      expect(body, language).toContain(t.t(`Dev.sourceAction`))
      expect(body, language).toContain(t.t(`Dev.closeTitle`))
      expect(body, language).toContain(t.t(`Dev.closeText`))
    }
  })

  it(`links the source and the install guide in the hero, the install section and the closing band`, async () => {
    const { html } = await get(DEVELOPERS_PATH)
    const links = hrefs(main(html))
    expect(links).toContain(REPOSITORY_URL)
    expect(links.filter((href) => href === `/docs/install`)).toHaveLength(3)
  })

  it(`omits hero actions, clone box and GitHub link in the closed stage, keeping Dev.note and contact band`, async () => {
    const { STAGE_ACTIONS, SITE_STAGE } = await import("./config.ts")
    const stages = STAGE_ACTIONS as Record<string, typeof STAGE_ACTIONS[typeof SITE_STAGE]>
    const published = stages[SITE_STAGE]
    stages[SITE_STAGE] = stageActions(`closed`)
    try {
      const { html } = await get(localePath(`de`, DEVELOPERS_PATH))
      const body = main(html)
      expect(body).not.toContain(`data-e2e="developers-hero-actions"`)
      expect(body).not.toContain(`data-e2e="developers-clone"`)
      expect(body).not.toContain(REPOSITORY_URL)
      const closing = body.match(/<a\b[^>]*data-e2e="inner-contact-band"[^>]*>/)?.[0]
      expect(closing).toContain(`href="${localePath(`de`, contactPath())}"`)
      expect(closing).toContain(`data-umami-event="contact"`)
    } finally {
      stages[SITE_STAGE] = published
    }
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

  it(`keeps the hero install, source, clone box and install section link, with no form, while the newsletter is off`, async () => {
    const { html } = await getWithoutNewsletter(DEVELOPERS_PATH)
    expect(html).not.toContain(`subscribe-email`)
    const body = main(html)
    expect(body).toContain(`data-e2e="developers-hero-actions"`)
    expect(body).toContain(`data-e2e="developers-clone"`)
    expect(hrefs(body)).toContain(`/docs/install`)
    expect(hrefs(body)).toContain(REPOSITORY_URL)
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(DEVELOPERS_PATH)
  })
})
