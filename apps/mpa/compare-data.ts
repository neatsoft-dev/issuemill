// The one data file of the comparison pages: `/compare` and its three pages, each the reader's
// other option. Every string is a key of the `site` catalog, written out in full so the catalog
// check sees each one used. Every fact about another product names the vendor's own page it was
// read on and the day it was read; a fact that page no longer confirms is removed, not kept.
// The facts about the software itself come from this repository's `docs/` (engine-queue.md,
// engine-runs.md, engine-budget.md) and the run numbers from `numbers.json`, with their dates.
import type { ComparisonValue } from "@spy4x/preact-ui/comparison-table"

/** The catalog keys that quote `numbers.json`: a page leaves them out when a number is missing. */
export const RUN_NUMBER_KEYS: ReadonlySet<string> = new Set([
  `CmpHire.short2`,
  `CmpHire.numbersText`,
])

/** The hub's path in the default language. */
export const COMPARE_PATH = `/compare`

/**
 * The day every fact about another product was read on its vendor's page, and the pages' date.
 * Recheck every 60 to 90 days, and move it only with a recheck.
 */
export const CHECKED_ON = `2026-12-02`

/** The three comparison pages, each named by its slug under `/compare`. */
export const COMPARE_SLUGS = [`claude-code`, `hosted-agents`, `hire-a-developer`] as const

/** The slug of one comparison page. */
export type CompareSlug = (typeof COMPARE_SLUGS)[number]

/** A comparison page's path in the default language, such as `/compare/claude-code`. */
export function comparePath(slug: CompareSlug): string {
  return `${COMPARE_PATH}/${slug}`
}

/** True for the slug of a comparison page; `constructor` and the like are not. */
export function isCompareSlug(slug: string): slug is CompareSlug {
  return (COMPARE_SLUGS as readonly string[]).includes(slug)
}

/**
 * One sourced fact: a line about another product, or a sourced figure such as a salary, as read
 * on `source` on `checkedOn`. The page shows the line, a link to the source and the date.
 */
export interface CompareFact {
  /** Whose product or figure it is, the same in every language, such as `GitHub Copilot`. */
  product: string
  /** The line, as a catalog key. */
  text: string
  /** The vendor's own page the line was read on. */
  source: string
  /** The day it was read there, `YYYY-MM-DD`. */
  checkedOn: string
}

/** One section of a comparison page: its anchor, its `h2` and its paragraphs, as catalog keys. */
export interface CompareSection {
  id: string
  title: string
  paragraphs: readonly string[]
  /** A list under the paragraphs, one catalog key per item. */
  list?: readonly string[]
  /** The sourced facts drawn under the paragraphs. */
  facts?: readonly CompareFact[]
}

/** One comparison page, as catalog keys. */
export interface ComparePage {
  slug: CompareSlug
  /** The `<title>`. */
  title: string
  description: string
  /** Its name in the trail and on its card on the hub. */
  crumb: string
  /** The `h1`, the reader's question. */
  heading: string
  lead: string
  /** The one line on its card on the hub. */
  card: string
  inShort: readonly string[]
  sections: readonly CompareSection[]
  /** The page sells an offer, so its contact button also sits in the hero. */
  heroContact?: boolean
  /** The closing band's own words, as catalog keys. */
  contact?: { title: string; text: string; action: string }
}

const CLAUDE_ACTIONS = `https://code.claude.com/docs/en/github-actions`
const CLAUDE_TASKS = `https://code.claude.com/docs/en/routines`
const CLAUDE_REVIEW = `https://code.claude.com/docs/en/code-review`
const CLAUDE_PRICING = `https://claude.com/pricing`

/** The comparison pages, in the order the hub lists them. */
export const COMPARE_PAGES: readonly ComparePage[] = [
  {
    slug: `claude-code`,
    title: `CmpClaude.title`,
    description: `CmpClaude.description`,
    crumb: `CmpClaude.crumb`,
    heading: `CmpClaude.heading`,
    lead: `CmpClaude.lead`,
    card: `CmpClaude.card`,
    inShort: [`CmpClaude.short1`, `CmpClaude.short2`, `CmpClaude.short3`],
    sections: [
      {
        id: `facts`,
        title: `CmpClaude.factsTitle`,
        paragraphs: [`CmpClaude.factsText`],
        facts: [
          { product: `Claude Code`, text: `CmpClaude.factAction`, source: CLAUDE_ACTIONS },
          { product: `Claude Code`, text: `CmpClaude.factActionRunner`, source: CLAUDE_ACTIONS },
          { product: `Claude Code`, text: `CmpClaude.factActionLogin`, source: CLAUDE_ACTIONS },
          { product: `Claude Code`, text: `CmpClaude.factTasks`, source: CLAUDE_TASKS },
          { product: `Claude Code`, text: `CmpClaude.factTasksPlans`, source: CLAUDE_TASKS },
          { product: `Claude Code`, text: `CmpClaude.factTasksLimit`, source: CLAUDE_TASKS },
          { product: `Claude Code`, text: `CmpClaude.factReview`, source: CLAUDE_REVIEW },
          { product: `Claude Code`, text: `CmpClaude.factReviewRead`, source: CLAUDE_REVIEW },
        ].map((fact) => ({ ...fact, checkedOn: CHECKED_ON })),
      },
      {
        id: `adds`,
        title: `CmpClaude.addsTitle`,
        paragraphs: [`CmpClaude.addsText`],
        list: [`CmpClaude.adds1`, `CmpClaude.adds2`, `CmpClaude.adds3`, `CmpClaude.adds4`],
      },
      {
        id: `better-pick`,
        title: `CmpClaude.pickTitle`,
        paragraphs: [`CmpClaude.pick1`, `CmpClaude.pick2`],
      },
    ],
  },
  {
    slug: `hosted-agents`,
    title: `CmpHosted.title`,
    description: `CmpHosted.description`,
    crumb: `CmpHosted.crumb`,
    heading: `CmpHosted.heading`,
    lead: `CmpHosted.lead`,
    card: `CmpHosted.card`,
    inShort: [`CmpHosted.short1`, `CmpHosted.short2`, `CmpHosted.short3`],
    sections: [
      {
        id: `facts`,
        title: `CmpHosted.factsTitle`,
        paragraphs: [`CmpHosted.factsText`],
        facts: [
          {
            product: `OpenAI Codex`,
            text: `CmpHosted.codexWhere`,
            source: `https://learn.chatgpt.com/docs/cloud`,
          },
          {
            product: `OpenAI Codex`,
            text: `CmpHosted.codexPrice`,
            source: `https://learn.chatgpt.com/docs/pricing`,
          },
          {
            product: `OpenAI Codex`,
            text: `CmpHosted.codexReview`,
            source: `https://learn.chatgpt.com/docs/third-party/github`,
          },
          {
            product: `GitHub Copilot`,
            text: `CmpHosted.copilotStart`,
            source:
              `https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github`,
          },
          {
            product: `GitHub Copilot`,
            text: `CmpHosted.copilotCi`,
            source:
              `https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github`,
          },
          {
            product: `GitHub Copilot`,
            text: `CmpHosted.copilotWhere`,
            source:
              `https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent`,
          },
          {
            product: `GitHub Copilot`,
            text: `CmpHosted.copilotPrice`,
            source: `https://github.com/features/copilot/plans`,
          },
          {
            product: `Google Jules`,
            text: `CmpHosted.julesWhere`,
            source: `https://jules.google/docs/`,
          },
          {
            product: `Google Jules`,
            text: `CmpHosted.julesPublish`,
            source: `https://jules.google/docs/code/`,
          },
          {
            product: `Google Jules`,
            text: `CmpHosted.julesLimit`,
            source: `https://jules.google/docs/usage-limits/`,
          },
          {
            product: `Devin`,
            text: `CmpHosted.devinStart`,
            source: `https://docs.devin.ai/`,
          },
          {
            product: `Devin`,
            text: `CmpHosted.devinPrice`,
            source: `https://devin.ai/pricing`,
          },
          {
            product: `Devin`,
            text: `CmpHosted.devinVpc`,
            source: `https://devin.ai/pricing`,
          },
        ].map((fact) => ({ ...fact, checkedOn: CHECKED_ON })),
      },
      {
        id: `own-server`,
        title: `CmpHosted.ownTitle`,
        paragraphs: [`CmpHosted.own1`, `CmpHosted.own2`],
      },
      {
        id: `better-pick`,
        title: `CmpHosted.pickTitle`,
        paragraphs: [`CmpHosted.pick1`, `CmpHosted.pick2`],
      },
    ],
  },
  {
    slug: `hire-a-developer`,
    title: `CmpHire.title`,
    description: `CmpHire.description`,
    crumb: `CmpHire.crumb`,
    heading: `CmpHire.heading`,
    lead: `CmpHire.lead`,
    card: `CmpHire.card`,
    inShort: [
      `CmpHire.short1`,
      `CmpHire.short2`,
      `CmpHire.short3`,
      `CmpHire.shortPrice`,
      `CmpHire.short4`,
    ],
    heroContact: true,
    contact: {
      title: `CmpHire.contactTitle`,
      text: `CmpHire.contactText`,
      action: `CmpHire.contactAction`,
    },
    sections: [
      {
        id: `numbers`,
        title: `CmpHire.numbersTitle`,
        paragraphs: [`CmpHire.numbersText`],
        list: [
          `CmpHire.numbersDone`,
          `CmpHire.numbersParked`,
          `CmpHire.numbersBlocked`,
          `CmpHire.numbersCost`,
        ],
      },
      {
        id: `needs-a-person`,
        title: `CmpHire.personTitle`,
        paragraphs: [`CmpHire.personText`],
        list: [`CmpHire.person1`, `CmpHire.person2`, `CmpHire.person3`, `CmpHire.person4`],
      },
      {
        id: `costs`,
        title: `CmpHire.costsTitle`,
        paragraphs: [`CmpHire.costsText`, `CmpHire.costsMine`],
        facts: [
          {
            product: `US Bureau of Labor Statistics`,
            text: `CmpHire.costDeveloper`,
            source:
              `https://www.bls.gov/ooh/computer-and-information-technology/software-developers.htm`,
          },
          {
            product: `YunoJuno`,
            text: `CmpHire.costFreelance`,
            source:
              `https://www.yunojuno.com/freelancer-rates-report/software-engineering-contractor-rates`,
            checkedOn: `2026-12-22`,
          },
          { product: `Anthropic`, text: `CmpHire.costMax`, source: CLAUDE_PRICING },
          { product: `Anthropic`, text: `CmpHire.costTeam`, source: CLAUDE_PRICING },
        ].map((fact) => ({ checkedOn: CHECKED_ON, ...fact })),
      },
      {
        id: `better-pick`,
        title: `CmpHire.pickTitle`,
        paragraphs: [`CmpHire.pick1`, `CmpHire.pick2`],
      },
    ],
  },
]

/**
 * The pages "Read next" offers on the hub, as catalog keys; a comparison page offers the first
 * after the other comparisons.
 */
export const COMPARE_READ_NEXT = [
  { label: `CmpHub.readDevelopers`, path: `/developers` },
  { label: `CmpHub.readPricing`, path: `/pricing` },
] as const

/** The comparison page of `slug`. */
export function comparePage(slug: CompareSlug): ComparePage {
  return COMPARE_PAGES.find((page) => page.slug === slug)!
}

/**
 * The hub table's columns after {site}'s own, which comes first and is highlighted as ours: the
 * reader's three other options, as catalog keys.
 */
export const HUB_OPTIONS: readonly string[] = [
  `CmpHub.colClaude`,
  `CmpHub.colHosted`,
  `CmpHub.colHire`,
]

/** One row of the hub's table: a capability, the note that explains its "Partial", the values. */
export interface HubRow {
  capability: string
  note?: string
  /** {site}'s value, then one per option in the order of {@link HUB_OPTIONS}. */
  values: readonly ComparisonValue[]
}

/**
 * The hub's rows. Every value about another option sums up facts the matching comparison page
 * shows with their sources: "Partial" is explained in the row's note.
 */
export const HUB_ROWS: readonly HubRow[] = [
  {
    capability: `CmpHub.rowQueue`,
    note: `CmpHub.rowQueueNote`,
    values: [`yes`, `partial`, `no`, `yes`],
  },
  {
    capability: `CmpHub.rowReview`,
    note: `CmpHub.rowReviewNote`,
    values: [`yes`, `partial`, `partial`, `partial`],
  },
  {
    capability: `CmpHub.rowLimit`,
    note: `CmpHub.rowLimitNote`,
    values: [`yes`, `partial`, `partial`, `no`],
  },
  { capability: `CmpHub.rowInstall`, values: [`no`, `yes`, `yes`, `yes`] },
  { capability: `CmpHub.rowDecide`, values: [`no`, `no`, `no`, `yes`] },
]

/** Every sourced fact on the comparison pages. */
export const COMPARE_FACTS: readonly CompareFact[] = COMPARE_PAGES.flatMap(({ sections }) =>
  sections.flatMap(({ facts }) => facts ?? [])
)
