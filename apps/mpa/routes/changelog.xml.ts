import { rssXml } from "@spy4x/platform/universal/seo"
import { SITE_NAME } from "../brand.ts"
import {
  CHANGELOG,
  CHANGELOG_FEED_PATH,
  CHANGELOG_PATH,
  type ChangelogEntry,
  pullRequestUrl,
} from "../changelog.ts"
import { stageActions } from "../config.ts"
import { define } from "../utils.ts"
import { CHANGELOG_HEAD } from "./[[lang]]/changelog.tsx"

/** How many of the newest changes the feed carries. */
export const FEED_ITEMS = 50

/**
 * A feed item's link: the change's pull request in the public `source`, or its month on the
 * changelog `page` when it has no number or the source is private.
 */
export function feedItemLink(
  entry: ChangelogEntry,
  page: string,
  source: string | undefined = stageActions().source,
): string {
  return pullRequestUrl(entry, source) ?? `${page}#${entry.date.slice(0, 7)}`
}

/**
 * The changelog's RSS 2.0 feed: its newest {@link FEED_ITEMS} changes, each linked as
 * {@link feedItemLink} says. With no history it is a valid feed with no items.
 */
export const handler = define.handlers({
  GET(ctx) {
    const origin = ctx.state.webAppOrigin
    const page = `${origin}${CHANGELOG_PATH}`
    const body = rssXml(
      {
        title: `${SITE_NAME} changelog`,
        link: page,
        description: CHANGELOG_HEAD.description,
        feedUrl: `${origin}${CHANGELOG_FEED_PATH}`,
        language: `en`,
      },
      CHANGELOG.entries.slice(0, FEED_ITEMS).map((entry) => ({
        title: `${entry.kind === `new` ? `New` : `Fixed`}: ${entry.text}`,
        link: feedItemLink(entry, page),
        description: entry.text,
        pubDate: new Date(entry.date),
      })),
    )
    return new Response(body, { headers: { "content-type": "application/rss+xml; charset=utf-8" } })
  },
})
