import { SITE_NAME } from "./brand.ts"
import { createFormatters } from "@spy4x/time/format"
import { money } from "./numbers.ts"
import { PRICES } from "./services.ts"

/** The cards are drawn in English only, written as the site writes English (`siteFormat`). */
const ENGLISH = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

/** US cents as whole dollars, such as `$1,500`. */
function usd(cents: number): string {
  return money(ENGLISH, cents)
}

/** The pages that have an Open Graph image of their own, at `/og/<key>.png`. */
export type OgImageKey =
  | `home`
  | `how-it-works`
  | `compare`
  | `pricing`
  | `docs`
  | `changelog`
  | `subscribe`
  | `legal`
  | `blog`

/** What one Open Graph image says: a small label, its big headline and the line under it. */
export interface OgImage {
  eyebrow: string
  headline: string
  line: string
}

/**
 * What each Open Graph image says, taken from its page's own headline. `deno task og` draws the
 * cards from these words and the alt text is made from them, so the card and its description
 * cannot drift apart.
 */
export const OG_IMAGES: Record<OgImageKey, OgImage> = {
  home: {
    eyebrow: `Software built by AI agents`,
    headline: `AI agents build your software. I run them for you.`,
    line: `You say what to build · agents write and check it · I answer for the result`,
  },
  "how-it-works": {
    eyebrow: `How it works`,
    headline: `How ${SITE_NAME} turns your task list into finished code`,
    line: `An agent does each task · a second one checks it · it goes in when tests pass`,
  },
  compare: {
    eyebrow: `Compare`,
    headline: `${SITE_NAME} compared: Claude Code, hosted agents, hiring`,
    line: `What each option costs, where it runs and when to choose it`,
  },
  pricing: {
    eyebrow: `Pricing`,
    headline: `What it costs to have AI agents build your software`,
    line: `Setup ${usd(PRICES.setup)} once · I run it from ${usd(PRICES.managedFrom)} a month`,
  },
  docs: {
    eyebrow: `Docs`,
    headline: `${SITE_NAME} docs`,
    line: `How to start today, and how to run your own copy`,
  },
  changelog: {
    eyebrow: `Changelog`,
    headline: `What changed in ${SITE_NAME}`,
    line: `Every feature and fix, newest first, linked to its pull request`,
  },
  subscribe: {
    eyebrow: `Newsletter`,
    headline: `Get a short email when ${SITE_NAME} has news`,
    line: `What shipped, what broke and what I learned building it`,
  },
  legal: {
    eyebrow: `Privacy and terms`,
    headline: `The ${SITE_NAME} website's privacy and terms`,
    line: `No tracking cookies, no ads, no data sold`,
  },
  blog: {
    eyebrow: `Blog`,
    headline: `The ${SITE_NAME} blog`,
    line: `What we are building, and what we learn on the way`,
  },
}

/** The size of every Open Graph image, in pixels. */
export const OG_IMAGE_SIZE = { width: 1200, height: 630 } as const

/** The address of a page's Open Graph image on the website at `origin`. */
export function ogImageUrl(origin: string, key: OgImageKey): string {
  return `${origin}/og/${key}.png`
}

/** The alt text of a page's Open Graph image: the card's words, as a reader hears them. */
export function ogImageAlt(key: OgImageKey): string {
  const { headline, line } = OG_IMAGES[key]
  // A headline that is a full sentence ends in its own period; add none after it.
  return `${SITE_NAME} card: ${headline.replace(/\.$/, ``)}. ${line}.`
}
