/** The scheduler and the header use the same selections. Read runs only run on Claude. */
export const REVIEW_AGENT = { model: `opus`, effort: `medium` } as const
export const RETRO_AGENT = { model: `opus`, effort: `high` } as const
export const DOCS_AGENT = { model: `sonnet`, effort: `medium` } as const

/** Only fixed public reasons enter the hidden header. Issue text and repository names never do. */
const origins = {
  note: [`owner-request`, `The owner left a note on the dashboard.`],
  sync: [`other`, `The project fell behind its template.`],
  upgrade: [`other`, `A dependency needs an upgrade.`],
  checks: [`other`, `Checks failed on the default branch.`],
  docs: [`daily`, `The nightly check found a mismatch between code and docs.`, DOCS_AGENT],
  retro: [`daily`, `The daily retrospective found a problem.`, RETRO_AGENT],
  website: [`weekly`, `The website needs fresh weekly figures.`],
  product: [`daily`, `The daily product review found a problem.`, REVIEW_AGENT],
  direction: [`weekly`, `The weekly review found a gap.`, REVIEW_AGENT],
} as const

/** The first two lines of a new issue, before any job-specific marker or visible attribution. */
export function issueHeader(source: keyof typeof origins): string {
  const [trigger, why, agent] = origins[source]
  const origin = {
    v: 1,
    provider: agent ? `anthropic` : `unknown`,
    model: agent?.model ?? `unknown`,
    effort: agent?.effort ?? `unknown`,
    actor: `issuemill`,
    trigger,
    why,
  }
  return `<!-- agent -->\n<!-- issue-origin ${JSON.stringify(origin)} -->`
}
