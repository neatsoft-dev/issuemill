import { localePath, pathLanguage } from "./languages.ts"

/**
 * Pages that moved or left the website, each with where it went, without the language segment:
 * `/de/docs/api` follows `/docs/api` to `/de/docs`. Add a line here when a page moves or goes, so
 * an old link or a search result never ends on a 404.
 */
export const REDIRECTS: Readonly<Record<string, string>> = {
  // The notes API reference came with Seed; this product has no notes.
  "/docs/api": `/docs`,
  // The first doc took the product's new name.
  "/docs/start-with-ringmaster": `/docs/start-with-issuemill`,
  // Seed's features pages became How it works and its topics.
  "/features": `/how-it-works`,
  "/features/issue-queue": `/how-it-works/queue`,
  "/features/reviewer-gate": `/how-it-works/reviewer`,
  "/features/cost-tracking": `/how-it-works/limits`,
  // The services have a page each; their overview is the pricing page.
  "/services": `/pricing`,
}

/**
 * Where a request for `pathname` moves permanently, in its own language, or `undefined` when the
 * page has not moved.
 */
export function redirectTarget(
  pathname: string,
  redirects: Readonly<Record<string, string>> = REDIRECTS,
): string | undefined {
  const { language, path } = pathLanguage(pathname)
  const target = Object.hasOwn(redirects, path) ? redirects[path] : undefined
  return target === undefined ? undefined : localePath(language, target)
}
