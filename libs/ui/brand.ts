/**
 * The product's name, as the apps show it: the SPA's brand mark and web app manifest, and the
 * admin app's brand mark and tab titles. The browser specs read it too, so a product that renames
 * itself here passes them unchanged. It has no imports, so the Vite config and Playwright load it.
 */
export const PRODUCT_NAME = `Ringmaster`

/** Where the source lives: the website's source link points here. */
export const REPOSITORY_URL = `https://github.com/spy4x/ringmaster-next`

/** The API reference, `docs/token-api.md` on the repository: the website has no docs pages. */
export const API_DOCS_URL = `${REPOSITORY_URL}/blob/main/docs/token-api.md`
