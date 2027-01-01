// The glossary's terms: the words the business pages use about AI agents and code, each defined
// in one plain sentence. A page links a term's first use to its anchor with `glossaryPath`.

/** Where the glossary lives, in the default language. */
export const GLOSSARY_PATH = `/glossary`

/** The day the glossary's terms last changed. */
export const GLOSSARY_UPDATED = `2026-12-27`

/** One term: its anchor, and its name and definition as catalog keys. */
export interface GlossaryTerm {
  id: string
  name: string
  text: string
}

/** One group of terms, under its own heading. */
export interface GlossaryGroup {
  id: string
  title: string
  terms: readonly GlossaryTerm[]
}

/** Every term, grouped by what a reader wants to know, in the order a reader meets them. */
export const GLOSSARY = [
  {
    id: `agents`,
    title: `Glossary.agentsTitle`,
    terms: [
      { id: `agent`, name: `Glossary.agentName`, text: `Glossary.agentText` },
      { id: `run`, name: `Glossary.runName`, text: `Glossary.runText` },
      { id: `parked-run`, name: `Glossary.parkedName`, text: `Glossary.parkedText` },
      { id: `reviewer-agent`, name: `Glossary.reviewerName`, text: `Glossary.reviewerText` },
    ],
  },
  {
    id: `code`,
    title: `Glossary.codeTitle`,
    terms: [
      { id: `repository`, name: `Glossary.repositoryName`, text: `Glossary.repositoryText` },
      { id: `github-issue`, name: `Glossary.issueName`, text: `Glossary.issueText` },
      { id: `pull-request`, name: `Glossary.pullRequestName`, text: `Glossary.pullRequestText` },
      { id: `code-review`, name: `Glossary.reviewName`, text: `Glossary.reviewText` },
      { id: `ci`, name: `Glossary.ciName`, text: `Glossary.ciText` },
      { id: `merge`, name: `Glossary.mergeName`, text: `Glossary.mergeText` },
    ],
  },
  {
    id: `costs`,
    title: `Glossary.costsTitle`,
    terms: [
      {
        id: `claude-subscription`,
        name: `Glossary.subscriptionName`,
        text: `Glossary.subscriptionText`,
      },
      { id: `daily-limit`, name: `Glossary.dailyLimitName`, text: `Glossary.dailyLimitText` },
      { id: `weekly-pace`, name: `Glossary.paceName`, text: `Glossary.paceText` },
    ],
  },
  {
    id: `hosting`,
    title: `Glossary.hostingTitle`,
    terms: [
      { id: `server`, name: `Glossary.serverName`, text: `Glossary.serverText` },
      { id: `self-hosted`, name: `Glossary.selfHostedName`, text: `Glossary.selfHostedText` },
      { id: `agpl`, name: `Glossary.agplName`, text: `Glossary.agplText` },
    ],
  },
] as const satisfies readonly GlossaryGroup[]

/** The anchor of one term. */
export type GlossaryTermId = (typeof GLOSSARY)[number][`terms`][number][`id`]

/** The path of one term on the glossary, in the default language: `/glossary#ci`. */
export function glossaryPath(id: GlossaryTermId): string {
  return `${GLOSSARY_PATH}#${id}`
}

/** Every term in page order, across the groups. */
export const GLOSSARY_TERMS: readonly GlossaryTerm[] = GLOSSARY.flatMap(
  ({ terms }): readonly GlossaryTerm[] => terms,
)
