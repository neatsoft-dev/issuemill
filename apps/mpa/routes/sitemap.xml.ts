import { FORM_ACTIONS } from "@ui/progressive.tsx"
import { sitemapXml } from "@spy4x/platform/universal/seo"
import { blogPages } from "../blog.ts"
import { SITE_PAGES } from "../pages.ts"
import { languageAlternates } from "../site.tsx"
import { define } from "../utils.ts"
import { localePath, SITE_LANGUAGES } from "../languages.ts"

/**
 * Lists the website's public pages, each once per language (`/`, `/de`, …) at its address on this
 * website's own origin, with the day it last changed and its language versions (`hreflang`), as
 * its own head names them. The newsletter page is left out while subscriptions are off. The blog's
 * index in each language with a live post follows, then each post at its own language's address,
 * with the day it was published or last significantly updated; with no live post, or while the
 * API cannot answer, the blog is left out.
 */
export const handler = define.handlers({
  async GET(ctx) {
    const origin = ctx.state.webAppOrigin
    const body = sitemapXml([
      ...SITE_PAGES
        .filter(({ path }) => ctx.state.newsletter || path !== FORM_ACTIONS.subscribe)
        .flatMap(({ path, updated }) => {
          const alternates = languageAlternates(origin, path, {})
            .map(({ hreflang, href }) => ({ lang: hreflang, url: href }))
          return SITE_LANGUAGES.map((language) => ({
            url: `${origin}${localePath(language, path)}`,
            lastmod: new Date(`${updated}T00:00:00Z`),
            ...(alternates.length > 0 ? { alternates } : {}),
          }))
        }),
      ...(await blogPages(ctx.state.api)).map(({ path, lastmod }) => ({
        url: `${origin}${path}`,
        lastmod: new Date(lastmod),
      })),
    ])
    return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } })
  },
})
