// The facts of `/compare`, as keys of the `site` catalog. Every key is written out in full, so the
// catalog check sees each one used. Ringmaster's column is what the running background lead does
// (spy4x/ringmaster-prototype's `docs/headless-runs.md`, as `features-data.ts` says); every other value was
// read off the pages in that product's `sources` on CHECKED_ON.
import type { ComparisonValue } from "@spy4x/preact-ui/comparison-table"
import { SITE_NAME } from "./brand.ts"

/** The compare page's path in the default language. */
export const COMPARE_PATH = `/compare`

/**
 * The day every value was read off the products' own pages: the hero's "Checked" line, the
 * table's method, the JSON-LD `dateModified` and the sitemap's `lastmod`. Re-check at least every
 * three months, and move it only with a re-check.
 */
export const CHECKED_ON = `2026-11-11`

/** A page of another product's site that its facts were read on. */
export interface CompareSource {
  /** The link's text, as a catalog key. */
  label: string
  href: string
}

/** One alternative to Ringmaster: the facts that are not a yes or a no, as catalog keys. */
export interface Alternative {
  /** The anchor of its card, such as `copilot`. */
  id: string
  /** The product's own name, the same in every language. */
  name: string
  price: string
  runsOn: string
  startsFrom: string
  /** When this product is the better pick than Ringmaster, as a whole sentence. */
  pickWhen: string
  /** The pages the facts in its card and its column come from. */
  sources: readonly CompareSource[]
}

/** The alternatives, in the order of the table's columns after Ringmaster's. */
export const ALTERNATIVES: readonly Alternative[] = [
  {
    id: `copilot`,
    name: `Copilot cloud agent`,
    price: `CompareAlt.copilotPrice`,
    runsOn: `CompareAlt.copilotRunsOn`,
    startsFrom: `CompareAlt.copilotStarts`,
    pickWhen: `CompareAlt.copilotPick`,
    sources: [
      { label: `CompareSource.plans`, href: `https://github.com/features/copilot/plans` },
      {
        label: `CompareSource.docs`,
        href: `https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-cloud-agent`,
      },
      {
        label: `CompareSource.issues`,
        href:
          `https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-github`,
      },
      {
        label: `CompareSource.merge`,
        href:
          `https://github.blog/changelog/2026-10-28-agent-merge-watches-and-fixes-pull-requests-in-the-cloud`,
      },
    ],
  },
  {
    id: `claude-code-action`,
    name: `Claude Code GitHub Actions`,
    price: `CompareAlt.actionPrice`,
    runsOn: `CompareAlt.actionRunsOn`,
    startsFrom: `CompareAlt.actionStarts`,
    pickWhen: `CompareAlt.actionPick`,
    sources: [
      { label: `CompareSource.docs`, href: `https://code.claude.com/docs/en/github-actions` },
      {
        label: `CompareSource.repository`,
        href: `https://github.com/anthropics/claude-code-action`,
      },
    ],
  },
  {
    id: `codex`,
    name: `Codex cloud`,
    price: `CompareAlt.codexPrice`,
    runsOn: `CompareAlt.codexRunsOn`,
    startsFrom: `CompareAlt.codexStarts`,
    pickWhen: `CompareAlt.codexPick`,
    sources: [
      { label: `CompareSource.plans`, href: `https://learn.chatgpt.com/docs/pricing` },
      { label: `CompareSource.docs`, href: `https://learn.chatgpt.com/docs/cloud` },
      { label: `CompareSource.github`, href: `https://learn.chatgpt.com/docs/third-party/github` },
    ],
  },
  {
    id: `jules`,
    name: `Jules`,
    price: `CompareAlt.julesPrice`,
    runsOn: `CompareAlt.julesRunsOn`,
    startsFrom: `CompareAlt.julesStarts`,
    pickWhen: `CompareAlt.julesPick`,
    sources: [
      { label: `CompareSource.home`, href: `https://jules.google/` },
      { label: `CompareSource.limits`, href: `https://jules.google/docs/usage-limits/` },
    ],
  },
  {
    id: `openhands`,
    name: `OpenHands`,
    price: `CompareAlt.openhandsPrice`,
    runsOn: `CompareAlt.openhandsRunsOn`,
    startsFrom: `CompareAlt.openhandsStarts`,
    pickWhen: `CompareAlt.openhandsPick`,
    sources: [
      { label: `CompareSource.plans`, href: `https://openhands.dev/pricing` },
      { label: `CompareSource.repository`, href: `https://github.com/OpenHands/OpenHands` },
      { label: `CompareSource.docs`, href: `https://docs.openhands.dev/overview/introduction` },
      {
        label: `CompareSource.github`,
        href: `https://docs.openhands.dev/openhands/usage/cloud/github-installation`,
      },
      {
        label: `CompareSource.gitlab`,
        href: `https://docs.openhands.dev/openhands/usage/cloud/gitlab-installation`,
      },
    ],
  },
]

/** The table's columns: Ringmaster first, which the table highlights as ours, then each alternative. */
export const PRODUCTS: readonly string[] = [SITE_NAME, ...ALTERNATIVES.map(({ name }) => name)]

/** One capability: its label, the note that explains its "Partial" values, one value per product. */
export interface CompareRow {
  capability: string
  note?: string
  /** In the order of {@link PRODUCTS}. */
  values: readonly ComparisonValue[]
}

/**
 * One row per capability, in the order of {@link PRODUCTS}: Ringmaster, Copilot cloud agent, Claude
 * Code GitHub Actions, Codex cloud, Jules, OpenHands. "No" means the product's pages that were read
 * do not describe it; every "Partial" is explained in the row's note.
 */
export const COMPARE_ROWS: readonly CompareRow[] = [
  { capability: `CompareRow.issue`, values: [`yes`, `yes`, `yes`, `no`, `yes`, `yes`] },
  {
    capability: `CompareRow.queue`,
    note: `CompareRow.queueNote`,
    values: [`yes`, `partial`, `partial`, `no`, `no`, `no`],
  },
  {
    capability: `CompareRow.review`,
    note: `CompareRow.reviewNote`,
    values: [`yes`, `partial`, `partial`, `partial`, `no`, `no`],
  },
  {
    capability: `CompareRow.merge`,
    note: `CompareRow.mergeNote`,
    values: [`yes`, `partial`, `no`, `no`, `no`, `no`],
  },
  {
    capability: `CompareRow.budget`,
    note: `CompareRow.budgetNote`,
    values: [`yes`, `partial`, `partial`, `no`, `no`, `partial`],
  },
  { capability: `CompareRow.open`, values: [`no`, `yes`, `yes`, `yes`, `yes`, `yes`] },
  {
    capability: `CompareRow.source`,
    note: `CompareRow.sourceNote`,
    values: [`no`, `no`, `partial`, `no`, `no`, `yes`],
  },
  {
    capability: `CompareRow.hosts`,
    note: `CompareRow.hostsNote`,
    values: [`no`, `no`, `partial`, `no`, `no`, `yes`],
  },
]
