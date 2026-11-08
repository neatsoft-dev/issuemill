import { sitemapXml } from "@spy4x/platform/universal/seo"
import { SITE_PAGES } from "../pages.ts"
import { languageAlternates } from "../site.tsx"
import { define } from "../utils.ts"
import { localePath, SITE_LANGUAGES } from "../languages.ts"

/**
 * Lists the website's public pages, each once per language (`/`, `/de`, …) at its address on this
 * website's own origin, with the day it last changed and its language versions (`hreflang`), as
 * its own head names them.
 */
export const handler = define.handlers({
  GET(ctx) {
    const origin = ctx.state.webAppOrigin
    const body = sitemapXml(SITE_PAGES.flatMap(({ path, updated }) => {
      const alternates = languageAlternates(origin, path, {})
        .map(({ hreflang, href }) => ({ lang: hreflang, url: href }))
      return SITE_LANGUAGES.map((language) => ({
        url: `${origin}${localePath(language, path)}`,
        lastmod: new Date(`${updated}T00:00:00Z`),
        ...(alternates.length > 0 ? { alternates } : {}),
      }))
    }))
    return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } })
  },
})
