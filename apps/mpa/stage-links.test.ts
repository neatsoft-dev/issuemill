import { expect } from "@std/expect"
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd"
import { renderMarkdown } from "@spy4x/platform/universal/markdown"
import { h } from "preact"
import { renderToString } from "preact-render-to-string"
import { Changelog } from "./routes/[[lang]]/changelog.tsx"
import { changelogFeed } from "./routes/changelog.xml.ts"
import { REPOSITORY_URL } from "./brand.ts"
import { type ChangelogEntry, changelogHistoryUrl } from "./changelog.ts"
import { SITE_STAGE, STAGE_ACTIONS, type StageActions, stageActions } from "./config.ts"
import { docEditUrl, DOCS_PATH, PUBLISHED_DOCS, rewriteDocLinks } from "./docs-site.ts"
import { SITE_PAGES } from "./pages.ts"
import { hrefs, siteApp, TEST_CONFIG } from "./page-test-kit.ts"
import { SiteLanguage } from "./use-site.tsx"

// Issue #702: at the `closed` stage no page links into the source, since a visitor would land on
// GitHub's 404. The website speaks for the `source` stage, where every one of those links is drawn.

const site = TEST_CONFIG.webAppOrigin

/** The page at `path`, which must answer 200, or 503 for `/subscribe` with the newsletter off. */
async function body(
  app: Awaited<ReturnType<typeof siteApp>>,
  path: string,
  status = 200,
): Promise<string> {
  const { status: actual, html } = await app(path)
  expect(actual, path).toBe(status)
  return html
}

const entry = (number?: number): ChangelogEntry => ({
  kind: `new`,
  text: `Thing.`,
  number,
  date: `2026-10-20T10:00:00.000Z`,
})

/** The changelog with one change from a pull request and one without, under `source`. */
function changelogHtml(source?: string): string {
  const props = {
    entries: [entry(612), entry()],
    posts: new Map(),
    newsletter: true,
    now: new Date(),
  }
  return renderToString(
    h(SiteLanguage, {
      language: `en`,
      children: h(Changelog, source === undefined ? props : { ...props, source }),
    }),
  )
}

/** The published guides whose Markdown links a repository file the website does not publish. */
const LINKING_GUIDES = PUBLISHED_DOCS.flatMap(({ docs }) => docs).filter(({ slug, text }) =>
  rewriteDocLinks(renderMarkdown(text).html, (path) => path, slug, PUBLISHED_DOCS, REPOSITORY_URL)
    .includes(REPOSITORY_URL)
)

describe(`at the closed stage`, () => {
  // The pages read the website's own stage, so this block swaps the `closed` actions in for it.
  const stages: Record<string, StageActions> = STAGE_ACTIONS
  const published = stages[SITE_STAGE]
  beforeAll(() => {
    stages[SITE_STAGE] = stageActions(`closed`)
  })
  afterAll(() => {
    stages[SITE_STAGE] = published
  })

  it(`names neither the repository nor the install guide`, () => {
    expect(stageActions(`closed`).source).toBeUndefined()
    expect(stageActions(`closed`).install).toBeUndefined()
  })

  it(`links no page of the website, the newsletter-off page and the feed included, into the repository`, async () => {
    for (const newsletter of [true, false]) {
      const app = await siteApp({ newsletter })
      for (const path of [...SITE_PAGES.map(({ path }) => path), `/changelog.xml`]) {
        const status = !newsletter && path === `/subscribe` ? 503 : 200
        const html = await body(app, path, status)
        // The install guide's `git clone` names the repository in a command, which links nothing.
        expect(html.replace(/<pre\b[\s\S]*?<\/pre>/g, ``), `${path}, newsletter ${newsletter}`)
          .not.toContain(REPOSITORY_URL)
        expect(html, `${path}, newsletter ${newsletter}`).not.toContain(
          `data-e2e="site-phone-github"`,
        )
        expect(html, `${path}, newsletter ${newsletter}`).not.toContain(
          `data-e2e="developers-hero-actions"`,
        )
      }
    }
  })

  it(`names a page of the sitemap that no route file in the test's website serves`, async () => {
    const app = await siteApp({ skip: [`[[lang]]/about.tsx`] })

    await expect(app(`/about`)).rejects.toThrow(
      `/about is in SITE_PAGES but answers 404`,
    )
  })

  it(`keeps the words of a guide's link to a repository file, without the link`, async () => {
    expect(LINKING_GUIDES.length).toBeGreaterThan(0)
    const html = rewriteDocLinks(`<p><a href="handoff.md#traps">the traps</a></p>`, (path) => path)

    expect(html).toBe(`<p>the traps</p>`)
    const app = await siteApp()
    for (const { slug } of LINKING_GUIDES) {
      expect(await body(app, `${DOCS_PATH}/${slug}`), slug)
        .not.toContain(`data-doc-external`)
    }
  })

  it(`draws no edit link under a guide`, async () => {
    const [guide] = LINKING_GUIDES
    expect(await body(await siteApp(), `${DOCS_PATH}/${guide.slug}`)).not.toContain(
      `data-e2e="doc-edit"`,
    )
    expect(docEditUrl(guide.file)).toBeUndefined()
  })

  it(`lists a change without its pull request's link, and links no older history`, () => {
    const html = changelogHtml()

    expect(html).toContain(`Thing.`)
    expect(html).not.toContain(REPOSITORY_URL)
    expect(html).not.toContain(`data-e2e="changelog-history"`)
    expect(changelogHistoryUrl()).toBeUndefined()
  })

  it(`gives every feed item its own address on the changelog page`, () => {
    const unnumbered: ChangelogEntry = { kind: `new`, text: `Other.`, date: `2026-10-03T00:00:00Z` }
    const xml = changelogFeed([entry(612), entry(613), unnumbered], site)

    expect([...xml.matchAll(/<guid[^>]*>([^<]*)<\/guid>/g)].map((match) => match[1])).toEqual([
      `${site}/changelog?change=612`,
      `${site}/changelog?change=613`,
      `${site}/changelog?change=2026-10-03T00%3A00%3A00Z%20Other.`,
    ])
  })

  it(`sends the newsletter-off page's reader to the contact page, in the page's language`, async () => {
    const html = await body(await siteApp(), `/subscribe`, 503)
    const button = html.match(/<a [^>]*data-e2e="newsletter-off-contact"[^>]*>/)?.[0]

    expect(button).toContain(`href="/contact"`)
    expect(html).toContain(`To hear when`)
    expect(html).toContain(`write to me.`)
  })
})

describe(`at the source stage`, () => {
  const source = stageActions(`source`).source

  it(`is the repository, and the stage the website speaks for`, () => {
    expect(source).toBe(REPOSITORY_URL)
    expect(SITE_STAGE).toBe(`source`)
  })

  it(`answers every page with the repository in its header and the repository and the install guide in its footer`, async () => {
    const app = await siteApp({ newsletter: true })
    for (const { path } of SITE_PAGES) {
      const html = await body(app, path)
      const header = html.slice(html.indexOf(`<header`), html.indexOf(`</header>`))
      const footer = html.slice(html.lastIndexOf(`<footer`), html.lastIndexOf(`</footer>`))

      expect(hrefs(header), path).toContain(REPOSITORY_URL)
      expect(hrefs(footer), path).toEqual(
        expect.arrayContaining([REPOSITORY_URL, `${DOCS_PATH}/install`]),
      )
    }
    expect(await body(app, `${DOCS_PATH}/install`)).toContain(`Install Issuemill`)
  })

  it(`links a guide's repository file on GitHub, marked as leaving the site`, () => {
    const html = rewriteDocLinks(
      `<p><a href="handoff.md#traps">the traps</a></p>`,
      (path) => path,
      undefined,
      PUBLISHED_DOCS,
      source,
    )

    expect(html).toContain(`href="${REPOSITORY_URL}/blob/main/docs/handoff.md#traps"`)
    expect(html).toContain(`<span class="sr-only"> (on GitHub)</span>`)
  })

  it(`links each guide's file to its edit page`, () => {
    expect(docEditUrl(`docs/deploy.md`, source)).toBe(`${REPOSITORY_URL}/edit/main/docs/deploy.md`)
  })

  it(`links the older history on the changelog, and no pull request`, () => {
    const html = changelogHtml(source)

    expect(html).not.toContain(`/pull/`)
    expect(html).toContain(`href="${REPOSITORY_URL}/commits/main"`)
    expect(html).toContain(`data-e2e="changelog-history"`)
  })
})
