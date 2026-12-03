import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { App } from "@spy4x/preact-server"
import { renderMarkdown } from "@spy4x/platform/universal/markdown"
import { h } from "preact"
import { renderToString } from "preact-render-to-string"
import AppWrapper from "./routes/_app.tsx"
import Layout from "./routes/_layout.tsx"
import Home from "./routes/index.tsx"
import Pricing from "./routes/[[lang]]/pricing.tsx"
import HowItWorks from "./routes/[[lang]]/how-it-works.tsx"
import { handler as topic } from "./routes/[[lang]]/how-it-works/[slug].tsx"
import Compare from "./routes/[[lang]]/compare.tsx"
import { handler as comparison } from "./routes/[[lang]]/compare/[slug].tsx"
import { handler as service } from "./routes/[[lang]]/services/[slug].tsx"
import Developers from "./routes/[[lang]]/developers.tsx"
import Security from "./routes/[[lang]]/security.tsx"
import About from "./routes/[[lang]]/about.tsx"
import Privacy from "./routes/[[lang]]/privacy.tsx"
import Terms from "./routes/[[lang]]/terms.tsx"
import DocsIndex from "./routes/[[lang]]/docs/index.tsx"
import { handler as doc } from "./routes/[[lang]]/docs/[slug].tsx"
import { Changelog, handler as changelog } from "./routes/[[lang]]/changelog.tsx"
import { feedItemLink, handler as changelogFeed } from "./routes/changelog.xml.ts"
import { handler as subscribe } from "./routes/[[lang]]/subscribe/index.ts"
import { handler as contact } from "./routes/[[lang]]/contact.tsx"
import Glossary from "./routes/[[lang]]/glossary.tsx"
import { REPOSITORY_URL } from "./brand.ts"
import { type ChangelogEntry, changelogHistoryUrl, changeMonth, groupByMonth } from "./changelog.ts"
import { SITE_STAGE, stageActions } from "./config.ts"
import { docEditUrl, DOCS_PATH, PUBLISHED_DOCS, rewriteDocLinks } from "./docs-site.ts"
import { pageMiddleware } from "./middleware.ts"
import { SITE_PAGES } from "./pages.ts"
import { newsletterOffAction } from "./subscribers.tsx"
import { SiteLanguage } from "./use-site.tsx"
import type { State } from "./utils.ts"

// Issue #702: while the source is private, no page links into it, since a visitor would land on
// GitHub's 404. At the `source` stage every one of those links comes back.

const site = `https://www.example.com`
const config = {
  apiUrl: `http://api:8000`,
  webAppOrigin: site,
  apiOrigin: `https://app.example.com`,
}
const info = {
  remoteAddr: { transport: `tcp`, hostname: `192.0.2.7`, port: 4000 },
  completed: Promise.resolve(),
} as Deno.ServeHandlerInfo<Deno.NetAddr>
const neverCalled = () => Promise.reject(new Error(`the website called the API`))
const view = (component: unknown) => component as Parameters<App<State>["appWrapper"]>[0]

/** The website's public pages behind its middleware, with the newsletter on or off. */
function siteWith(newsletter: boolean) {
  return new App<State>()
    .use(pageMiddleware(config, neverCalled, () => newsletter))
    .appWrapper(view(AppWrapper))
    .layout(`*`, view(Layout))
    .route(`/`, { component: view(Home) })
    .route(`/pricing`, { component: view(Pricing) })
    .route(`/how-it-works`, { component: view(HowItWorks) })
    .get(`/how-it-works/:slug`, topic.GET!)
    .route(`/compare`, { component: view(Compare) })
    .route(`/glossary`, { component: view(Glossary) })
    .get(`/compare/:slug`, comparison.GET!)
    .get(`/services/:slug`, service.GET!)
    .route(`/developers`, { component: view(Developers) })
    .route(`/security`, { component: view(Security) })
    .route(`/about`, { component: view(About) })
    .route(`/privacy`, { component: view(Privacy) })
    .route(`/terms`, { component: view(Terms) })
    .route(`/docs`, { component: view(DocsIndex) })
    .get(`/docs/:slug`, doc.GET!)
    .get(`/changelog`, changelog.GET!)
    .get(`/changelog.xml`, changelogFeed.GET!)
    .get(`/subscribe`, subscribe.GET!)
    .get(`/contact`, contact.GET!)
    .handler()
}

/** The page at `path`, which must answer 200, or 503 for `/subscribe` with the newsletter off. */
async function body(app: ReturnType<typeof siteWith>, path: string, status = 200): Promise<string> {
  const response = await app(new Request(`${site}${path}`), info)
  expect(response.status, path).toBe(status)
  return await response.text()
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

describe(`while the source is private`, () => {
  it(`is the stage the website speaks for`, () => {
    expect(SITE_STAGE).toBe(`closed`)
    expect(stageActions().source).toBeUndefined()
  })

  it(`links no page of the website, the newsletter-off page and the feed included, into the repository`, async () => {
    for (const newsletter of [true, false]) {
      const app = siteWith(newsletter)
      for (const path of [...SITE_PAGES.map(({ path }) => path), `/changelog.xml`]) {
        const status = !newsletter && path === `/subscribe` ? 503 : 200
        expect(await body(app, path, status), `${path}, newsletter ${newsletter}`)
          .not.toContain(REPOSITORY_URL)
      }
    }
  })

  it(`keeps the words of a guide's link to a repository file, without the link`, async () => {
    expect(LINKING_GUIDES.length).toBeGreaterThan(0)
    const html = rewriteDocLinks(`<p><a href="handoff.md#traps">the traps</a></p>`, (path) => path)

    expect(html).toBe(`<p>the traps</p>`)
    for (const { slug } of LINKING_GUIDES) {
      expect(await body(siteWith(false), `${DOCS_PATH}/${slug}`), slug)
        .not.toContain(`data-doc-external`)
    }
  })

  it(`draws no edit link under a guide`, async () => {
    const [guide] = LINKING_GUIDES
    expect(await body(siteWith(false), `${DOCS_PATH}/${guide.slug}`)).not.toContain(
      `data-e2e="doc-edit"`,
    )
    expect(docEditUrl(guide.file)).toBeUndefined()
  })

  it(`lists a change without its pull request's link, and links no older history`, () => {
    const html = changelogHtml()

    expect(html).toContain(`Thing.`)
    expect(html).not.toContain(REPOSITORY_URL)
    expect(html).not.toContain(`data-e2e="changelog-history"`)
    expect(changeMonth(groupByMonth([entry(612)])[0]).added[0].href).toBeUndefined()
    expect(changelogHistoryUrl()).toBeUndefined()
  })

  it(`links every feed item to its month on the changelog`, () => {
    expect(feedItemLink(entry(612), `${site}/changelog`)).toBe(`${site}/changelog#2026-10`)
  })

  it(`sends the newsletter-off page's reader to the contact page, in the page's language`, async () => {
    expect(newsletterOffAction()).toMatchObject({ href: `/contact`, github: false })
    const html = await body(siteWith(false), `/subscribe`, 503)
    const button = html.match(/<a [^>]*data-e2e="newsletter-off-contact"[^>]*>/)?.[0]

    expect(button).toContain(`href="/contact"`)
    expect(html).toContain(`To hear when`)
    expect(html).toContain(`write to me.`)
  })
})

describe(`once the source is public`, () => {
  const source = stageActions(`source`).source

  it(`is the repository`, () => {
    expect(source).toBe(REPOSITORY_URL)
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

  it(`links each pull request and the older history on the changelog`, () => {
    const html = changelogHtml(source)

    expect(html).toContain(`href="${REPOSITORY_URL}/pull/612"`)
    expect(html).toContain(`href="${REPOSITORY_URL}/commits/main"`)
    expect(html).toContain(`data-e2e="changelog-history"`)
    expect(html).toContain(`each linked to its pull request`)
  })

  it(`links a feed item to its pull request, and one without a number to its month`, () => {
    expect(feedItemLink(entry(612), `${site}/changelog`, source))
      .toBe(`${REPOSITORY_URL}/pull/612`)
    expect(feedItemLink(entry(), `${site}/changelog`, source)).toBe(`${site}/changelog#2026-10`)
  })

  it(`sends the newsletter-off page's reader to the releases on GitHub`, () => {
    expect(newsletterOffAction(source)).toEqual({
      href: `${REPOSITORY_URL}/releases`,
      github: true,
      lead: `NewsletterOff.lead`,
      label: `NewsletterOff.releases`,
    })
  })
})
