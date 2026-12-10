import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import Security, { ANTHROPIC_TERMS, SECURITY_PATH } from "./routes/[[lang]]/security.tsx"
import { contactPath } from "./contact-path.ts"
import { glossaryPath } from "./glossary.ts"
import { SITE_PAGES } from "./pages.ts"
import { SITE_NAME } from "./brand.ts"
import { withoutIsolates } from "./site.tsx"
import { SECURITY_VIDEO } from "./demo-video.ts"
import { innerVideo } from "./page-video.ts"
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

  it(`says nothing about settings in its visible English text`, async () => {
    const { html } = await get(SECURITY_PATH)
    const body = html.slice(html.indexOf(`</head>`)).replace(/<script\b[\s\S]*?<\/script>/g, ``)
    expect(body.replace(/<[^>]+>/g, ` `)).not.toMatch(/setting/i)
  })

  it(`ends with its own question about running it safely, not the shared one`, async () => {
    const t = siteTranslator(`en`)
    const { html } = await get(SECURITY_PATH)
    expect(main(html)).toMatch(
      new RegExp(`id="contact-title"[^>]*>${t.t(`Security.contactTitle`).replace(`?`, `\\?`)}<`),
    )
    expect(main(html)).not.toContain(t.t(`InnerPage.contactTitle`))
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
    expect(article?.dateModified).toBe(`2026-12-10`)
    expect(graph.some((node) => node[`@type`] === `BreadcrumbList`)).toBe(true)
    expect(graph.some((node) => node[`@type`] === `FAQPage`)).toBe(false)
  })

  it(`draws its video with the poster, both files and the transcript in ar`, async () => {
    const t = siteTranslator(`ar`)
    const body = main((await get(localePath(`ar`, SECURITY_PATH))).html)
    expect(body).toContain(`data-e2e="inner-video"`)
    const figure = body.slice(body.indexOf(`data-e2e="inner-video"`))
    expect(figure).toContain(`src="${SECURITY_VIDEO.poster}`)
    // Each file may carry the build's `?__v=` stamp.
    const srcset = figure.match(/srcset="([^"]+)"/)?.[1].replace(/\?__v=[^ ]+/g, ``)
    expect(srcset).toBe(`${SECURITY_VIDEO.posterSmall} 640w, ${SECURITY_VIDEO.poster} 1280w`)
    // The server draws a link to the first file only; the player loads both once it plays.
    expect(figure).toContain(`href="${SECURITY_VIDEO.webm}"`)
    expect(innerVideo(SECURITY_VIDEO, t).sources.map(({ src }) => src)).toEqual([
      SECURITY_VIDEO.webm,
      SECURITY_VIDEO.mp4,
    ])
    for (const key of SECURITY_VIDEO.transcript) {
      expect(unescape(figure)).toContain(t.t(key, { site: SITE_NAME }))
    }
  })

  it(`describes its video as a VideoObject in the page's language`, async () => {
    const t = siteTranslator(`ar`)
    const graph = jsonLdGraph((await get(localePath(`ar`, SECURITY_PATH))).html)
    const video = graph.find((node) => node[`@type`] === `VideoObject`)
    expect(video).toMatchObject({
      name: t.t(`Security.heading`),
      inLanguage: `ar`,
      thumbnailUrl: expect.stringMatching(new RegExp(`${SECURITY_VIDEO.poster}$`)),
      contentUrl: expect.stringMatching(new RegExp(`${SECURITY_VIDEO.mp4}$`)),
      uploadDate: SECURITY_VIDEO.uploadDate,
      duration: `PT${SECURITY_VIDEO.seconds}S`,
      transcript: withoutIsolates(
        SECURITY_VIDEO.transcript.map((key) => t.t(key, { site: SITE_NAME })).join(` `),
      ),
    })
  })

  it(`is in the sitemap and llms.txt's page list`, () => {
    expect(SITE_PAGES.map(({ path }) => path)).toContain(SECURITY_PATH)
  })
})
