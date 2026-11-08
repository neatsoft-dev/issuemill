import { HOME_HEAD, HOME_UPDATED } from "./routes/index.tsx"

/** One public page, as `sitemap.xml` describes it. */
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
}

/**
 * The website's public pages. It lives apart from `site.tsx` because it reads every page's head,
 * and every page imports `site.tsx`.
 */
export const SITE_PAGES: readonly SitePage[] = [
  { path: `/`, title: HOME_HEAD.title, description: HOME_HEAD.description, updated: HOME_UPDATED },
]
