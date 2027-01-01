import { rssXml } from "@spy4x/platform/universal/seo"
import { SITE_NAME } from "../brand.ts"
import {
  CHANGELOG,
  CHANGELOG_FEED_PATH,
  CHANGELOG_PATH,
  type ChangelogEntry,
} from "../changelog.ts"
import { define } from "../utils.ts"
import { CHANGELOG_HEAD } from "./[[lang]]/changelog.tsx"

/** How many of the newest changes the feed carries. */
export const FEED_ITEMS = 50

/**
 * The RSS 2.0 feed of `entries`: the newest {@link FEED_ITEMS}, or a valid feed with no items. Feed
 * readers tell items apart by their link, so each carries its own `change` on the changelog page.
 */
export function changelogFeed(entries: readonly ChangelogEntry[], origin: string): string {
  const page = `${origin}${CHANGELOG_PATH}`
  return rssXml(
    {
      title: `${SITE_NAME} changelog`,
      link: page,
      description: CHANGELOG_HEAD.description,
      feedUrl: `${origin}${CHANGELOG_FEED_PATH}`,
      language: `en`,
    },
    entries.slice(0, FEED_ITEMS).map((entry) => ({
      title: `${entry.kind === `new` ? `New` : `Fixed`}: ${entry.text}`,
      link: `${page}?change=${encodeURIComponent(entry.number ?? `${entry.date} ${entry.text}`)}`,
      description: entry.text,
      pubDate: new Date(entry.date),
    })),
  )
}

export const handler = define.handlers({
  GET(ctx) {
    const body = changelogFeed(CHANGELOG.entries, ctx.state.webAppOrigin)
    return new Response(body, { headers: { "content-type": "application/rss+xml; charset=utf-8" } })
  },
})
