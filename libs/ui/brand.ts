import { REPO } from "../domain/engine/machine-names.ts"

/**
 * The product's name, as the apps show it: the SPA's brand mark and web app manifest, and the
 * admin app's brand mark and tab titles. The browser specs read it too, so a product that renames
 * itself here passes them unchanged. Its one import, the engine's machine names, has no imports,
 * so the Vite config and Playwright load it.
 */
export const PRODUCT_NAME = `Issuemill`

/** Where the source lives: the website's source link points here. */
export const REPOSITORY_URL = `https://github.com/${REPO}`
