import { siteEnglishText } from "@ui/site-text.ts"
import { DEMO_VIDEO } from "../demo-video.ts"
import { define } from "../utils.ts"

/** Escapes the five characters XML gives a meaning to. */
function xml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/**
 * The demo video on the home page, so search engines index it, named by the home page's headline
 * and lead in English. It is a sitemap of its own because the page sitemap's builder writes plain
 * `loc` and `lastmod` entries only.
 */
export const handler = define.handlers({
  GET(ctx) {
    const origin = ctx.state.webAppOrigin
    const t = siteEnglishText()
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
      `xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n` +
      `  <url><loc>${origin}/</loc><video:video>` +
      `<video:thumbnail_loc>${origin}${DEMO_VIDEO.poster}</video:thumbnail_loc>` +
      `<video:title>${xml(t.t(`HomeHero.title`))}</video:title>` +
      `<video:description>${xml(t.t(`HomeHero.lead`))}</video:description>` +
      `<video:content_loc>${origin}${DEMO_VIDEO.mp4}</video:content_loc>` +
      `<video:duration>${DEMO_VIDEO.seconds}</video:duration>` +
      `<video:publication_date>${DEMO_VIDEO.uploadDate}</video:publication_date>` +
      `</video:video></url>\n</urlset>\n`
    return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } })
  },
})
