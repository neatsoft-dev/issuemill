import { HOME_HEAD, HOME_UPDATED } from "./routes/index.tsx"
import { PRICING_HEAD, PRICING_UPDATED } from "./routes/[[lang]]/pricing.tsx"
import { HOW_IT_WORKS_HEAD } from "./routes/[[lang]]/how-it-works.tsx"
import { topicHead } from "./routes/[[lang]]/how-it-works/[slug].tsx"
import { HOW_IT_WORKS_PATH, HOW_IT_WORKS_UPDATED, topicPath, TOPICS } from "./how-it-works-data.ts"
import { siteEnglishText } from "@ui/site-text.ts"
import { COMPARE_HEAD } from "./routes/[[lang]]/compare.tsx"
import { comparePageHead } from "./routes/[[lang]]/compare/[slug].tsx"
import { CHECKED_ON, COMPARE_PAGES, COMPARE_PATH, comparePath } from "./compare-data.ts"
import { PRIVACY_HEAD } from "./routes/[[lang]]/privacy.tsx"
import { TERMS_HEAD } from "./routes/[[lang]]/terms.tsx"
import { SUBSCRIBE_HEAD, SUBSCRIBE_UPDATED } from "./subscribers.tsx"
import { CONTACT_HEAD, CONTACT_UPDATED } from "./contact-page.tsx"
import { CONTACT_PATH } from "./contact-path.ts"
import { CHANGELOG, CHANGELOG_PATH } from "./changelog.ts"
import { DOC_SLUGS, DOCS_PATH, readDoc } from "./docs-site.ts"
import { CHANGELOG_HEAD } from "./routes/[[lang]]/changelog.tsx"
import { DOCS_HEAD } from "./routes/[[lang]]/docs/index.tsx"
import { docTitle } from "./routes/[[lang]]/docs/[slug].tsx"
import { GLOSSARY_HEAD } from "./routes/[[lang]]/glossary.tsx"
import { GLOSSARY_PATH, GLOSSARY_UPDATED } from "./glossary.ts"
import { serviceHead } from "./routes/[[lang]]/services/[slug].tsx"
import { SERVICE_PAGES, SERVICE_SLUGS, servicePath, SERVICES_UPDATED } from "./services.ts"
import { siteFormat } from "./site.tsx"
import {
  DEVELOPERS_HEAD,
  DEVELOPERS_PATH,
  DEVELOPERS_UPDATED,
} from "./routes/[[lang]]/developers.tsx"
import { SECURITY_HEAD, SECURITY_PATH, SECURITY_UPDATED } from "./routes/[[lang]]/security.tsx"
import { ABOUT_HEAD, ABOUT_UPDATED } from "./routes/[[lang]]/about.tsx"
import { ABOUT_PATH } from "./components/inner-page.tsx"

/** One public page, as `sitemap.xml` and `llms.txt` describe it. */
export interface SitePage {
  path: string
  /** The page's `<title>`, taken from its head. */
  title: string
  /** The page's meta description, taken from its head. */
  description: string
  /**
   * The day the page's content last changed, `YYYY-MM-DD`: the sitemap's `lastmod`. Set by hand
   * when the content changes, never the build date: a date that changes on every deploy tells a
   * crawler nothing.
   */
  updated: string
  /**
   * The page is English at every language's address, such as a legal page, so only its English
   * address is listed. Every other page is listed once per language.
   */
  oneLanguage?: boolean
}

/** A page entry from its head, so the title and description are written once, on the page. */
function sitePage(
  path: string,
  head: { title: string; description: string },
  updated: string,
  oneLanguage?: boolean,
): SitePage {
  return { path, title: head.title, description: head.description, updated, oneLanguage }
}

/**
 * The day the changelog and the docs were first published: their date when the build had no
 * history to read (`deno task changelog` did not run), so the sitemap still dates them.
 */
export const DOCS_PUBLISHED = `2026-11-10`

/** The day `iso` falls on, `YYYY-MM-DD`, or {@link DOCS_PUBLISHED} without one. */
function day(iso: string | undefined): string {
  return iso?.slice(0, 10) ?? DOCS_PUBLISHED
}

/** Every published guide, each English at every language's address. */
const DOC_PAGES: readonly SitePage[] = DOC_SLUGS.map((slug) => {
  const doc = readDoc(slug, (path) => path)!
  return sitePage(
    `${DOCS_PATH}/${slug}`,
    { title: docTitle(doc.title), description: doc.description },
    day(doc.updated),
    true,
  )
})

/**
 * The website's public pages, in the order a visitor meets them. It lives apart from `site.tsx`
 * because it reads every page's head, and every page imports `site.tsx`.
 */
export const SITE_PAGES: readonly SitePage[] = [
  sitePage(`/`, HOME_HEAD, HOME_UPDATED),
  sitePage(HOW_IT_WORKS_PATH, HOW_IT_WORKS_HEAD, HOW_IT_WORKS_UPDATED),
  ...TOPICS.map((topic) =>
    sitePage(topicPath(topic.slug), topicHead(siteEnglishText(), topic), HOW_IT_WORKS_UPDATED)
  ),
  sitePage(COMPARE_PATH, COMPARE_HEAD, CHECKED_ON),
  ...COMPARE_PAGES.map((page) =>
    sitePage(comparePath(page.slug), comparePageHead(siteEnglishText(), page), CHECKED_ON)
  ),
  sitePage(`/pricing`, PRICING_HEAD, PRICING_UPDATED),
  ...SERVICE_SLUGS.map((slug) =>
    sitePage(
      servicePath(slug),
      serviceHead(siteEnglishText(), SERVICE_PAGES[slug], siteFormat(`en`)),
      SERVICES_UPDATED,
    )
  ),
  sitePage(DOCS_PATH, DOCS_HEAD, day(DOC_PAGES.map(({ updated }) => updated).sort().at(-1)), true),
  ...DOC_PAGES,
  sitePage(CHANGELOG_PATH, CHANGELOG_HEAD, day(CHANGELOG.entries[0]?.date), true),
  sitePage(`/subscribe`, SUBSCRIBE_HEAD, SUBSCRIBE_UPDATED),
  sitePage(GLOSSARY_PATH, GLOSSARY_HEAD, GLOSSARY_UPDATED),
  sitePage(DEVELOPERS_PATH, DEVELOPERS_HEAD, DEVELOPERS_UPDATED),
  sitePage(SECURITY_PATH, SECURITY_HEAD, SECURITY_UPDATED),
  sitePage(ABOUT_PATH, ABOUT_HEAD, ABOUT_UPDATED),
  sitePage(CONTACT_PATH, CONTACT_HEAD, CONTACT_UPDATED),
  sitePage(`/privacy`, PRIVACY_HEAD, PRIVACY_HEAD.updated, true),
  sitePage(`/terms`, TERMS_HEAD, TERMS_HEAD.updated, true),
]
