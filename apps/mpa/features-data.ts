// The words of `/features` and `/features/<slug>`, as keys of the `site` catalog. Every key is
// written out in full, so the catalog check sees each one used. What each feature claims is what
// the running background lead does: spy4x/ringmaster-prototype's `docs/headless-runs.md` and `src/`.
import { localePath } from "./languages.ts"
import type { Language } from "@domain/identity"

/** The features page's path in the default language. */
export const FEATURES_PATH = `/features`

/**
 * The day the features' list or wording last changed: the hero's "Updated" line, each feature
 * page's date and the sitemap's `lastmod`. Change it with them.
 */
export const FEATURES_UPDATED = `2026-11-11`

/** A feature's own page, as catalog keys. */
export interface FeaturePage {
  /** The page's address under `/features/`. */
  slug: string
  /** The `<title>`, written for the search a reader types. */
  title: string
  description: string
  h1: string
  /** The first paragraph, which answers the page's question on its own. */
  answer: string
  /** How it works, one paragraph each. */
  how: readonly string[]
  /** What it does not do, in one paragraph. */
  limits: string
  questions: readonly { question: string; answer: string }[]
}

/** One section of `/features`, as catalog keys. */
export interface Feature {
  /** The section's anchor: `/features#queue`. */
  id: string
  title: string
  /** What a person running agents notices. */
  lead: string
  /** One concrete fact each. */
  facts: readonly string[]
  page?: FeaturePage
}

/** Every feature, in the order an issue meets them. */
export const FEATURES: readonly Feature[] = [
  {
    id: `queue`,
    title: `Feature.queue.title`,
    lead: `Feature.queue.lead`,
    facts: [`Feature.queue.fact1`, `Feature.queue.fact2`, `Feature.queue.fact3`],
    page: {
      slug: `issue-queue`,
      title: `FeaturePage.queue.title`,
      description: `FeaturePage.queue.description`,
      h1: `FeaturePage.queue.h1`,
      answer: `FeaturePage.queue.answer`,
      how: [`FeaturePage.queue.how1`, `FeaturePage.queue.how2`, `FeaturePage.queue.how3`],
      limits: `FeaturePage.queue.limits`,
      questions: [
        { question: `FeaturePage.queue.q1`, answer: `FeaturePage.queue.a1` },
        { question: `FeaturePage.queue.q2`, answer: `FeaturePage.queue.a2` },
      ],
    },
  },
  {
    id: `leads`,
    title: `Feature.leads.title`,
    lead: `Feature.leads.lead`,
    facts: [`Feature.leads.fact1`, `Feature.leads.fact2`, `Feature.leads.fact3`],
    page: {
      slug: `reviewer-gate`,
      title: `FeaturePage.leads.title`,
      description: `FeaturePage.leads.description`,
      h1: `FeaturePage.leads.h1`,
      answer: `FeaturePage.leads.answer`,
      how: [`FeaturePage.leads.how1`, `FeaturePage.leads.how2`, `FeaturePage.leads.how3`],
      limits: `FeaturePage.leads.limits`,
      questions: [
        { question: `FeaturePage.leads.q1`, answer: `FeaturePage.leads.a1` },
        { question: `FeaturePage.leads.q2`, answer: `FeaturePage.leads.a2` },
      ],
    },
  },
  {
    id: `limits`,
    title: `Feature.limits.title`,
    lead: `Feature.limits.lead`,
    facts: [`Feature.limits.fact1`, `Feature.limits.fact2`, `Feature.limits.fact3`],
  },
  {
    id: `budget`,
    title: `Feature.budget.title`,
    lead: `Feature.budget.lead`,
    facts: [`Feature.budget.fact1`, `Feature.budget.fact2`, `Feature.budget.fact3`],
    page: {
      slug: `cost-tracking`,
      title: `FeaturePage.budget.title`,
      description: `FeaturePage.budget.description`,
      h1: `FeaturePage.budget.h1`,
      answer: `FeaturePage.budget.answer`,
      how: [`FeaturePage.budget.how1`, `FeaturePage.budget.how2`, `FeaturePage.budget.how3`],
      limits: `FeaturePage.budget.limits`,
      questions: [
        { question: `FeaturePage.budget.q1`, answer: `FeaturePage.budget.a1` },
        { question: `FeaturePage.budget.q2`, answer: `FeaturePage.budget.a2` },
      ],
    },
  },
  {
    id: `handoffs`,
    title: `Feature.handoffs.title`,
    lead: `Feature.handoffs.lead`,
    facts: [`Feature.handoffs.fact1`, `Feature.handoffs.fact2`, `Feature.handoffs.fact3`],
  },
  {
    id: `waiting`,
    title: `Feature.waiting.title`,
    lead: `Feature.waiting.lead`,
    facts: [`Feature.waiting.fact1`, `Feature.waiting.fact2`, `Feature.waiting.fact3`],
  },
  {
    id: `retro`,
    title: `Feature.retro.title`,
    lead: `Feature.retro.lead`,
    facts: [`Feature.retro.fact1`, `Feature.retro.fact2`, `Feature.retro.fact3`],
  },
]

/** The features that have a page of their own, in the order of {@link FEATURES}. */
export const FEATURE_PAGES: readonly (Feature & { page: FeaturePage })[] = FEATURES.filter(
  (feature): feature is Feature & { page: FeaturePage } => feature.page !== undefined,
)

/** The feature whose page is at `slug`, or `undefined`; never one inherited from `Object`. */
export function featureOfPage(slug: string): (Feature & { page: FeaturePage }) | undefined {
  return FEATURE_PAGES.find(({ page }) => page.slug === slug)
}

/** A feature page's address in `language`: `/features/issue-queue`, `/de/features/issue-queue`. */
export function featurePath(slug: string, language?: Language): string {
  const path = `${FEATURES_PATH}/${slug}`
  return language ? localePath(language, path) : path
}
