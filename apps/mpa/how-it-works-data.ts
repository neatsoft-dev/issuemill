// The words of `/how-it-works` and its topic pages, as keys of the `site` catalog. Every key is
// written out in full, so the catalog check sees each one used. What each page claims is what the
// engine does: `docs/engine-queue.md`, `engine-runs.md`, `engine-budget.md`, `limits-page.md`,
// `engine-asks.md`, `engine-waiting.md`, `digest-pages.md`, `engine-report.md` and the code they
// name. The examples' numbers come from `numbers.json`, filled in by the topic page.
import {
  DIGEST_VIDEO,
  LIMITS_VIDEO,
  NEEDS_YOU_VIDEO,
  QUEUE_VIDEO,
  REVIEWER_VIDEO,
} from "./demo-video.ts"
import { localePath } from "./languages.ts"
import type { PageVideoFiles } from "./page-video.ts"
import type { Language } from "@domain/identity"

/** The page's path in the default language. */
export const HOW_IT_WORKS_PATH = `/how-it-works`

/** The day the words of these pages last changed: their byline and the sitemap's `lastmod`. */
export const HOW_IT_WORKS_UPDATED = `2026-12-23`

/** One step on `/how-it-works`: its anchor, heading, text and, when it has one, its topic page. */
export interface HowItWorksStep {
  id: string
  title: string
  text: string
  topic?: { slug: TopicSlug; link: string }
}

/** One section of a topic page: its anchor, heading and paragraphs. */
export interface TopicSection {
  id: string
  title: string
  paragraphs: readonly string[]
}

/** One topic page under `/how-it-works/`, as catalog keys. */
export interface Topic {
  slug: TopicSlug
  /** The `<title>`, written for the search a reader types. */
  title: string
  description: string
  /** The name of the page in the trail. */
  crumb: string
  /** The `h1`: the one question the page answers. */
  h1: string
  /** The first paragraph, which answers the question on its own. */
  lead: string
  sections: readonly TopicSection[]
  /** The topic's screen demo, drawn under the lead. */
  video: PageVideoFiles
}

/** The address of a topic page under `/how-it-works/`. */
export type TopicSlug = `queue` | `reviewer` | `limits` | `needs-you` | `digest`

/** The steps, in the order an issue meets them. */
export const HOW_IT_WORKS_STEPS: readonly HowItWorksStep[] = [
  {
    id: `queue`,
    title: `Hiw.queueTitle`,
    text: `Hiw.queueText`,
    topic: { slug: `queue`, link: `Hiw.queueLink` },
  },
  { id: `run`, title: `Hiw.runTitle`, text: `Hiw.runText` },
  {
    id: `reviewer`,
    title: `Hiw.reviewerTitle`,
    text: `Hiw.reviewerText`,
    topic: { slug: `reviewer`, link: `Hiw.reviewerLink` },
  },
  {
    id: `limits`,
    title: `Hiw.limitsTitle`,
    text: `Hiw.limitsText`,
    topic: { slug: `limits`, link: `Hiw.limitsLink` },
  },
  {
    id: `needs-you`,
    title: `Hiw.needsYouTitle`,
    text: `Hiw.needsYouText`,
    topic: { slug: `needs-you`, link: `Hiw.needsYouLink` },
  },
  {
    id: `digest`,
    title: `Hiw.digestTitle`,
    text: `Hiw.digestText`,
    topic: { slug: `digest`, link: `Hiw.digestLink` },
  },
]

/** The five topic pages, in the order of the steps. */
export const TOPICS: readonly Topic[] = [
  {
    slug: `queue`,
    title: `HiwQueue.title`,
    description: `HiwQueue.description`,
    crumb: `HiwQueue.crumb`,
    h1: `HiwQueue.h1`,
    lead: `HiwQueue.lead`,
    sections: [
      { id: `see`, title: `HiwQueue.seeTitle`, paragraphs: [`HiwQueue.see1`, `HiwQueue.see2`] },
      {
        id: `decides`,
        title: `HiwQueue.decidesTitle`,
        paragraphs: [`HiwQueue.decides1`, `HiwQueue.decides2`, `HiwQueue.decides3`],
      },
      {
        id: `not`,
        title: `HiwQueue.notTitle`,
        paragraphs: [`HiwQueue.not1`, `HiwQueue.not2`],
      },
      { id: `example`, title: `HiwQueue.exampleTitle`, paragraphs: [`HiwQueue.example1`] },
    ],
    video: QUEUE_VIDEO,
  },
  {
    slug: `reviewer`,
    title: `HiwReviewer.title`,
    description: `HiwReviewer.description`,
    crumb: `HiwReviewer.crumb`,
    h1: `HiwReviewer.h1`,
    lead: `HiwReviewer.lead`,
    video: REVIEWER_VIDEO,
    sections: [
      { id: `see`, title: `HiwReviewer.seeTitle`, paragraphs: [`HiwReviewer.see1`] },
      {
        id: `decides`,
        title: `HiwReviewer.decidesTitle`,
        paragraphs: [`HiwReviewer.decides1`, `HiwReviewer.decides2`, `HiwReviewer.decides3`],
      },
      {
        id: `not`,
        title: `HiwReviewer.notTitle`,
        paragraphs: [`HiwReviewer.not1`, `HiwReviewer.not2`],
      },
    ],
  },
  {
    slug: `limits`,
    title: `HiwLimits.title`,
    description: `HiwLimits.description`,
    crumb: `HiwLimits.crumb`,
    h1: `HiwLimits.h1`,
    lead: `HiwLimits.lead`,
    sections: [
      { id: `see`, title: `HiwLimits.seeTitle`, paragraphs: [`HiwLimits.see1`, `HiwLimits.see2`] },
      {
        id: `decides`,
        title: `HiwLimits.decidesTitle`,
        paragraphs: [`HiwLimits.decides1`, `HiwLimits.decides2`, `HiwLimits.decides3`],
      },
      { id: `not`, title: `HiwLimits.notTitle`, paragraphs: [`HiwLimits.not1`] },
      { id: `example`, title: `HiwLimits.exampleTitle`, paragraphs: [`HiwLimits.example1`] },
    ],
    video: LIMITS_VIDEO,
  },
  {
    slug: `needs-you`,
    title: `HiwNeedsYou.title`,
    description: `HiwNeedsYou.description`,
    crumb: `HiwNeedsYou.crumb`,
    h1: `HiwNeedsYou.h1`,
    lead: `HiwNeedsYou.lead`,
    sections: [
      {
        id: `see`,
        title: `HiwNeedsYou.seeTitle`,
        paragraphs: [`HiwNeedsYou.see1`, `HiwNeedsYou.see2`],
      },
      {
        id: `decides`,
        title: `HiwNeedsYou.decidesTitle`,
        paragraphs: [`HiwNeedsYou.decides1`, `HiwNeedsYou.decides2`],
      },
      { id: `not`, title: `HiwNeedsYou.notTitle`, paragraphs: [`HiwNeedsYou.not1`] },
      { id: `example`, title: `HiwNeedsYou.exampleTitle`, paragraphs: [`HiwNeedsYou.example1`] },
    ],
    video: NEEDS_YOU_VIDEO,
  },
  {
    slug: `digest`,
    title: `HiwDigest.title`,
    description: `HiwDigest.description`,
    crumb: `HiwDigest.crumb`,
    h1: `HiwDigest.h1`,
    lead: `HiwDigest.lead`,
    sections: [
      { id: `see`, title: `HiwDigest.seeTitle`, paragraphs: [`HiwDigest.see1`] },
      { id: `retro`, title: `HiwDigest.retroTitle`, paragraphs: [`HiwDigest.retro1`] },
      {
        id: `digest`,
        title: `HiwDigest.digestTitle`,
        paragraphs: [`HiwDigest.digest1`, `HiwDigest.digest2`],
      },
      { id: `not`, title: `HiwDigest.notTitle`, paragraphs: [`HiwDigest.not1`] },
    ],
    video: DIGEST_VIDEO,
  },
]

/** The topic page at `slug`, or `undefined`; never one inherited from `Object`. */
export function topicOf(slug: string): Topic | undefined {
  return TOPICS.find((topic) => topic.slug === slug)
}

/** A topic page's address, in `language` when given: `/how-it-works/queue`, `/de/how-it-works/queue`. */
export function topicPath(slug: TopicSlug, language?: Language): string {
  const path = `${HOW_IT_WORKS_PATH}/${slug}`
  return language ? localePath(language, path) : path
}
