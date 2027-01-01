/**
 * The product's name. `libs/ui/shell/brand.ts` re-exports it for the apps, and the server's
 * newsletter and seed posts import it. It has no imports, so the SPA's `vite.config.ts` and the
 * Playwright e2e files load it. A product sets its name here and in `SITE_NAME` of
 * `apps/mpa/brand.ts`, which the website shows.
 */
export const PRODUCT_NAME = `Issuemill`
