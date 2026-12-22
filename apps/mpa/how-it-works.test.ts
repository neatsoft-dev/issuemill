import { expect } from "@std/expect"
import { createFormatters } from "@spy4x/time/format"
import { describe, it } from "@std/testing/bdd"
import { h } from "preact"
import { renderToString } from "preact-render-to-string"
import { WindowFrame } from "@spy4x/preact-ui/window-frame"
import HowItWorks, { DEVELOPERS_PATH } from "./routes/[[lang]]/how-it-works.tsx"
import { handler as topic } from "./routes/[[lang]]/how-it-works/[slug].tsx"
import Pricing from "./routes/[[lang]]/pricing.tsx"
import { HOW_IT_WORKS_PATH, HOW_IT_WORKS_STEPS, topicPath, TOPICS } from "./how-it-works-data.ts"
import { GLOSSARY_PATH, glossaryPath } from "./glossary.ts"
import { SITE_PAGES } from "./pages.ts"
import {
  DIGEST_VIDEO,
  HOW_IT_WORKS_VIDEO,
  LIMITS_VIDEO,
  NEEDS_YOU_VIDEO,
  QUEUE_VIDEO,
  REVIEWER_VIDEO,
} from "./demo-video.ts"
import { innerVideo } from "./page-video.ts"
import { SITE_NAME } from "./brand.ts"
import { withoutIsolates } from "./site.tsx"
import { websiteNumbers } from "./numbers.ts"
import { localePath, SITE_LANGUAGES, siteTranslator } from "./languages.ts"
import { headingOne, hrefs, jsonLdGraph, main, pageApp, unescape } from "./page-test-kit.ts"

const get = pageApp([
  { path: HOW_IT_WORKS_PATH, component: HowItWorks },
  { path: `${HOW_IT_WORKS_PATH}/:slug`, get: topic.GET },
])

/** The `@type` of every node in the page's JSON-LD graph. */
async function types(path: string): Promise<unknown[]> {
  return jsonLdGraph((await get(path)).html).map((node) => node[`@type`])
}

/** The `href` of every link above `<main>` that is marked `aria-current="page"`. */
function currentLinks(html: string): string[] {
  const header = html.slice(0, html.indexOf(`<main`))
  return hrefs(
    [...header.matchAll(/<a\b[^>]*>/g)].map(([tag]) => tag)
      .filter((tag) => tag.includes(`aria-current="page"`)).join(``),
  )
}

describe(`How it works`, () => {
  for (const language of SITE_LANGUAGES) {
    it(`answers with its heading in ${language}`, async () => {
      const t = siteTranslator(language)
      const { status, html } = await get(localePath(language, HOW_IT_WORKS_PATH))
      expect(status).toBe(200)
      expect(headingOne(html)).toBe(unescape(t.t(`Hiw.h1`, { site: SITE_NAME })))
    })
  }

  it(`gives every step its own heading and links each topic, in the page's language`, async () => {
    const { html } = await get(localePath(`de`, HOW_IT_WORKS_PATH))
    const body = main(html)
    for (const { id } of HOW_IT_WORKS_STEPS) expect(body).toContain(`id="${id}"`)
    const links = hrefs(body)
    for (const { slug } of TOPICS) expect(links).toContain(topicPath(slug, `de`))
  })

  it(`ends with the technical details for a developer`, async () => {
    const { html } = await get(HOW_IT_WORKS_PATH)
    expect(hrefs(main(html))).toContain(DEVELOPERS_PATH)
  })

  it(`links its terms to the glossary, in the page's language`, async () => {
    const links = hrefs(main((await get(localePath(`fr`, HOW_IT_WORKS_PATH))).html))
    for (
      const id of [`github-issue`, `agent`, `server`, `reviewer-agent`, `daily-limit`] as const
    ) {
      expect(links).toContain(localePath(`fr`, glossaryPath(id)))
    }
  })

  for (const language of SITE_LANGUAGES) {
    it(`links each glossary term once per page, on the page and every topic, in ${language}`, async () => {
      const glossary = `${localePath(language, GLOSSARY_PATH)}#`
      for (const path of [HOW_IT_WORKS_PATH, ...TOPICS.map(({ slug }) => topicPath(slug))]) {
        const links = hrefs(main((await get(localePath(language, path))).html))
          .filter((link) => link.startsWith(glossary))
        expect(links.filter((link, i) => links.indexOf(link) !== i), path).toEqual([])
      }
    })
  }

  it(`is marked up as a WebPage with its breadcrumbs and no FAQ`, async () => {
    const found = await types(HOW_IT_WORKS_PATH)
    expect(found).toContain(`WebPage`)
    expect(found).toContain(`BreadcrumbList`)
    expect(found).not.toContain(`FAQPage`)
  })

  for (const language of SITE_LANGUAGES) {
    it(`draws its video with the poster, both files and the transcript in ${language}`, async () => {
      const t = siteTranslator(language)
      const body = main((await get(localePath(language, HOW_IT_WORKS_PATH))).html)
      const figure = body.slice(body.indexOf(`data-e2e="inner-video"`))
      expect(figure).toContain(`src="${HOW_IT_WORKS_VIDEO.poster}`)
      // The server draws a link to the first file only; the player loads both once it plays.
      expect(figure).toContain(`href="${HOW_IT_WORKS_VIDEO.webm}"`)
      expect(innerVideo(HOW_IT_WORKS_VIDEO, t).sources.map(({ src }) => src)).toEqual([
        HOW_IT_WORKS_VIDEO.webm,
        HOW_IT_WORKS_VIDEO.mp4,
      ])
      for (const key of HOW_IT_WORKS_VIDEO.transcript) {
        expect(unescape(figure)).toContain(t.t(key, { site: SITE_NAME }))
      }
    })
  }

  it(`draws its video in the plain window frame, as the home page does`, async () => {
    // The frame's own markup around a marker: what comes before the marker opens the frame.
    const [frameOpens] = renderToString(h(WindowFrame, { variant: `plain` }, h(`i`, null))).split(
      `<i></i>`,
    )
    const body = main((await get(HOW_IT_WORKS_PATH)).html)
    const figure = body.slice(body.indexOf(`data-e2e="inner-video"`))
    expect(figure).toContain(`${frameOpens}<a`)
  })

  it(`offers the 640 px poster to narrow screens`, async () => {
    const body = main((await get(HOW_IT_WORKS_PATH)).html)
    const figure = body.slice(body.indexOf(`data-e2e="inner-video"`))
    // Each file may carry the build's `?__v=` stamp.
    const srcset = figure.match(/srcset="([^"]+)"/)?.[1].replace(/\?__v=[^ ]+/g, ``)
    expect(srcset).toBe(
      `${HOW_IT_WORKS_VIDEO.posterSmall} 640w, ${HOW_IT_WORKS_VIDEO.poster} 1280w`,
    )
  })

  it(`describes its video as a VideoObject in the page's language, with its files and length`, async () => {
    const t = siteTranslator(`es`)
    const graph = jsonLdGraph((await get(localePath(`es`, HOW_IT_WORKS_PATH))).html)
    const video = graph.find((node) => node[`@type`] === `VideoObject`)
    expect(video).toMatchObject({
      name: t.t(`Hiw.h1`, { site: SITE_NAME }),
      description: t.t(`Hiw.description`),
      inLanguage: `es`,
      thumbnailUrl: expect.stringMatching(new RegExp(`${HOW_IT_WORKS_VIDEO.poster}$`)),
      contentUrl: expect.stringMatching(new RegExp(`${HOW_IT_WORKS_VIDEO.mp4}$`)),
      uploadDate: HOW_IT_WORKS_VIDEO.uploadDate,
      duration: `PT${HOW_IT_WORKS_VIDEO.seconds}S`,
      transcript: HOW_IT_WORKS_VIDEO.transcript.map((key) => t.t(key, { site: SITE_NAME }))
        .join(` `),
    })
  })

  it(`is listed among the site's pages with each of its topics`, () => {
    const paths = SITE_PAGES.map(({ path }) => path)
    expect(paths).toContain(HOW_IT_WORKS_PATH)
    for (const { slug } of TOPICS) expect(paths).toContain(topicPath(slug))
  })
})

describe(`a topic page of How it works`, () => {
  for (const { slug, h1 } of TOPICS) {
    for (const language of SITE_LANGUAGES) {
      it(`answers /how-it-works/${slug} with its heading in ${language}`, async () => {
        const t = siteTranslator(language)
        const { status, html } = await get(topicPath(slug, language))
        expect(status).toBe(200)
        expect(headingOne(html)).toBe(unescape(t.t(h1, { site: SITE_NAME })))
      })
    }
  }

  it(`links back to How it works and on to the developer details, in the page's language`, async () => {
    for (const { slug } of TOPICS) {
      const links = hrefs(main((await get(topicPath(slug, `ja`))).html))
      expect(links, slug).toContain(localePath(`ja`, HOW_IT_WORKS_PATH))
      expect(links, slug).toContain(localePath(`ja`, DEVELOPERS_PATH))
    }
  })

  for (const language of [`en`, `de`] as const) {
    it(`marks How it works as the current page in the header, in ${language}`, async () => {
      const { html } = await get(topicPath(`queue`, language))
      expect(currentLinks(html)).toContain(localePath(language, HOW_IT_WORKS_PATH))
    })
  }

  it(`leaves How it works unmarked in the header of another page`, async () => {
    const pricing = pageApp([{ path: `/pricing`, component: Pricing }])
    const links = currentLinks((await pricing(`/pricing`)).html)
    expect(links).toContain(`/pricing`)
    expect(links).not.toContain(HOW_IT_WORKS_PATH)
  })

  it(`says what share mode and strict mode are on the queue page`, async () => {
    const t = siteTranslator(`en`)
    expect(unescape(main((await get(topicPath(`queue`))).html))).toContain(t.t(`HiwQueue.see2`))
  })

  it(`is marked up as a TechArticle under How it works in its breadcrumbs, with no FAQ`, async () => {
    for (const { slug } of TOPICS) {
      const graph = jsonLdGraph((await get(topicPath(slug))).html)
      const found = graph.map((node) => node[`@type`])
      expect(found, slug).toContain(`TechArticle`)
      expect(found, slug).not.toContain(`FAQPage`)
      const trail = graph.find((node) => node[`@type`] === `BreadcrumbList`)
        ?.itemListElement as { item?: string }[]
      expect(trail.some(({ item }) => item?.endsWith(HOW_IT_WORKS_PATH)), slug).toBe(true)
    }
  })

  // Each topic with a video, its files and its headline's key; the VideoObject is checked in a
  // left-to-right and a right-to-left language.
  for (
    const [slug, VIDEO, h1, jsonLdLanguage] of [
      [`reviewer`, REVIEWER_VIDEO, `HiwReviewer.h1`, `de`],
      [`needs-you`, NEEDS_YOU_VIDEO, `HiwNeedsYou.h1`, `ar`],
      [`limits`, LIMITS_VIDEO, `HiwLimits.h1`, `ja`],
      [`digest`, DIGEST_VIDEO, `HiwDigest.h1`, `ja`],
      [`queue`, QUEUE_VIDEO, `HiwQueue.h1`, `ar`],
    ] as const
  ) {
    for (const language of SITE_LANGUAGES) {
      it(`draws the ${slug} video with the poster, both files and the transcript in ${language}`, async () => {
        const t = siteTranslator(language)
        const body = main((await get(topicPath(slug, language))).html)
        expect(body).toContain(`data-e2e="inner-video"`)
        const figure = body.slice(body.indexOf(`data-e2e="inner-video"`))
        expect(figure).toContain(`src="${VIDEO.poster}`)
        // The server draws a link to the first file only; the player loads both once it plays.
        expect(figure).toContain(`href="${VIDEO.webm}"`)
        expect(innerVideo(VIDEO, t).sources.map(({ src }) => src)).toEqual([
          VIDEO.webm,
          VIDEO.mp4,
        ])
        for (const key of VIDEO.transcript) {
          expect(unescape(figure)).toContain(t.t(key, { site: SITE_NAME }))
        }
      })
    }

    it(`describes the ${slug} video as a VideoObject in the page's language`, async () => {
      const t = siteTranslator(jsonLdLanguage)
      const graph = jsonLdGraph((await get(topicPath(slug, jsonLdLanguage))).html)
      const video = graph.find((node) => node[`@type`] === `VideoObject`)
      expect(video).toMatchObject({
        name: withoutIsolates(t.t(h1, { site: SITE_NAME })),
        inLanguage: jsonLdLanguage,
        thumbnailUrl: expect.stringMatching(new RegExp(`${VIDEO.poster}$`)),
        contentUrl: expect.stringMatching(new RegExp(`${VIDEO.mp4}$`)),
        uploadDate: VIDEO.uploadDate,
        duration: `PT${VIDEO.seconds}S`,
        transcript: withoutIsolates(
          VIDEO.transcript.map((key) => t.t(key, { site: SITE_NAME })).join(` `),
        ),
      })
    })
  }

  it(`quotes its example's numbers from numbers.json, with dates in the page's language`, async () => {
    const { html } = await get(topicPath(`queue`, `ru`))
    const body = main(html)
    const runs = new Intl.NumberFormat(`ru`).format(websiteNumbers.runs?.total ?? -1)
    expect(body).toContain(runs)
    expect(body).toMatch(/2026/)
    expect(body).not.toMatch(/\{\w+\}/)
    expect(body).not.toMatch(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) 20\d\d\b/)
    const russian = createFormatters({ locale: `ru`, timeZone: `UTC` }).utc()
    expect(body).toContain(russian.date(websiteNumbers.period?.from ?? ``))
  })

  it(`counts the runs that ended blocked as the ones that asked the owner`, async () => {
    const { html } = await get(topicPath(`needs-you`))
    const english = new Intl.NumberFormat(`en`)
    const asked = english.format(websiteNumbers.runs?.blocked ?? -1)
    const runs = english.format(websiteNumbers.runs?.total ?? -1)
    expect(main(html)).toContain(`${asked} of ${runs} runs stopped to ask me`)
  })

  it(`writes no US$ on the English limits page, which quotes what a change costs`, async () => {
    expect(unescape((await get(topicPath(`limits`))).html)).not.toContain(`US$`)
  })

  it(`fills every example's numbers in every language`, async () => {
    for (const language of SITE_LANGUAGES) {
      for (const { slug } of TOPICS) {
        expect(main((await get(topicPath(slug, language))).html)).not.toMatch(/\{\w+\}/)
      }
    }
  })

  it(`leaves the example out, with no placeholder, while numbers.json lacks a number`, async () => {
    const lacking = pageApp([{ path: `${HOW_IT_WORKS_PATH}/:slug`, get: topic.GET }], {
      numbers: { ...websiteNumbers, projects: undefined },
    })
    expect(main((await get(topicPath(`queue`))).html)).toContain(`id="example"`)
    const body = main((await lacking(topicPath(`queue`))).html)
    expect(body).not.toMatch(/\{\w+\}/)
    expect(body).not.toContain(`id="example"`)
  })

  it(`answers 404 with the way back for a slug that has no page, one inherited from Object too`, async () => {
    for (const slug of [`no-such-topic`, `constructor`, `issue-queue`]) {
      const { status, html } = await get(localePath(`de`, `${HOW_IT_WORKS_PATH}/${slug}`))
      expect(status, slug).toBe(404)
      expect(html).toContain(`data-e2e="topic-missing"`)
      expect(hrefs(html)).toContain(localePath(`de`, HOW_IT_WORKS_PATH))
    }
  })
})
