import { siteEnglishText } from "@ui/site-text.ts"
import { SITE_NAME } from "../brand.ts"
import { DEMO_VIDEO, HOW_IT_WORKS_VIDEO, SECURITY_VIDEO } from "../demo-video.ts"
import { HOW_IT_WORKS_PATH, topicPath, TOPICS } from "../how-it-works-data.ts"
import { SECURITY_PATH } from "./[[lang]]/security.tsx"
import { define } from "../utils.ts"

/** Escapes the five characters XML gives a meaning to. */
function xml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/**
 * Each page's video, with the catalog keys of the title and description it is listed under: the
 * page's headline and its lead or description, in English. A topic page of How it works is listed
 * once its `Topic` has a video.
 */
const VIDEOS = [
  { path: `/`, video: DEMO_VIDEO, title: `Home.h1`, description: `Home.lead` },
  {
    path: HOW_IT_WORKS_PATH,
    video: HOW_IT_WORKS_VIDEO,
    title: `Hiw.h1`,
    description: `Hiw.description`,
  },
  ...TOPICS.flatMap(({ slug, video, h1, description }) =>
    video ? [{ path: topicPath(slug), video, title: h1, description }] : []
  ),
  {
    path: SECURITY_PATH,
    video: SECURITY_VIDEO,
    title: `Security.heading`,
    description: `Security.description`,
  },
]

/**
 * The website's videos, so search engines index them, each on its page. It is a sitemap of its own
 * because the page sitemap's builder writes plain `loc` and `lastmod` entries only.
 */
export const handler = define.handlers({
  GET(ctx) {
    const origin = ctx.state.webAppOrigin
    const t = siteEnglishText()
    const text = (key: string) => xml(t.t(key, { site: SITE_NAME }))
    const urls = VIDEOS.map(({ path, video, title, description }) =>
      `  <url><loc>${origin}${path}</loc><video:video>` +
      `<video:thumbnail_loc>${origin}${video.poster}</video:thumbnail_loc>` +
      `<video:title>${text(title)}</video:title>` +
      `<video:description>${text(description)}</video:description>` +
      `<video:content_loc>${origin}${video.mp4}</video:content_loc>` +
      `<video:duration>${video.seconds}</video:duration>` +
      `<video:publication_date>${video.uploadDate}</video:publication_date>` +
      `</video:video></url>\n`
    )
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
      `xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">\n` +
      `${urls.join(``)}</urlset>\n`
    return new Response(body, { headers: { "content-type": "application/xml; charset=utf-8" } })
  },
})
