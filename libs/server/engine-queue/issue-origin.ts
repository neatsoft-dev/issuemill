/** The scheduler and the header use the same selections. Read runs only run on Claude. */
export const REVIEW_AGENT = { model: `opus`, effort: `medium` } as const
export const RETRO_AGENT = { model: `opus`, effort: `high` } as const
export const DOCS_AGENT = { model: `sonnet`, effort: `medium` } as const

/** Origin labels carried by every issue Issuemill files. */
export const ORIGIN_LABELS = [`origin-owner`, `origin-review`, `origin-agent`] as const
export type OriginLabel = (typeof ORIGIN_LABELS)[number]

/** The `gh label create` flags for each origin label. */
export const ORIGIN_LABEL_LOOKS: Record<OriginLabel, readonly string[]> = {
  "origin-owner": [`--color`, `0E8A16`, `--description`, `The owner asked for it or wrote it`],
  "origin-review": [
    `--color`,
    `BFD4F2`,
    `--description`,
    `Filed by a daily or weekly review`,
  ],
  "origin-agent": [
    `--color`,
    `D4C5F9`,
    `--description`,
    `An agent filed it while doing other work`,
  ],
}

/** Only fixed public reasons enter the hidden header. Issue text and repository names never do. */
const origins = {
  note: [`owner-request`, `The owner left a note on the dashboard.`],
  sync: [`other`, `The project fell behind its template.`],
  upgrade: [`other`, `A dependency needs an upgrade.`],
  checks: [`other`, `Checks failed on the default branch.`],
  flaky: [`other`, `The hourly suite found flaky tests.`],
  docs: [`daily`, `The nightly check found a mismatch between code and docs.`, DOCS_AGENT],
  retro: [`daily`, `The daily retrospective found a problem.`, RETRO_AGENT],
  website: [`weekly`, `The website needs fresh weekly figures.`],
  product: [`daily`, `The daily product review found a problem.`, REVIEW_AGENT],
  direction: [`weekly`, `The weekly review found a gap.`, REVIEW_AGENT],
} as const

/** Maps an issue source to its origin label from the trigger in `origins`. */
export function originLabel(source: keyof typeof origins): OriginLabel {
  const trigger = origins[source][0]
  if (trigger === `owner-request`) return `origin-owner`
  if (trigger === `daily` || trigger === `weekly`) return `origin-review`
  return `origin-agent`
}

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
