import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  ideaExcerpt,
  type IdeaHistoryEntry,
  selectWeeklyIdeas,
  type WeeklyIdeaCandidate,
} from "./ideas.ts"

const NOW = new Date(`2027-01-04T09:00:00Z`)

function candidate(overrides: Partial<WeeklyIdeaCandidate> = {}): WeeklyIdeaCandidate {
  const number = overrides.number ?? 1
  const project = overrides.project ?? `alpha`
  const issue = overrides.issue ?? `acme/${project}#${number}`
  return {
    issue,
    project,
    number,
    title: overrides.title ?? `Idea ${number}`,
    body: overrides.body ?? `Add a useful improvement. It saves time each week.`,
    author: overrides.author ?? `acme`,
    labels: overrides.labels ?? [`enhancement`, `p4-low`],
    milestone: overrides.milestone ?? null,
    createdAt: overrides.createdAt ?? `2026-12-01T00:00:00Z`,
    url: overrides.url ?? `https://github.com/acme/${project}/issues/${number}`,
  }
}

describe(`ideaExcerpt`, () => {
  it(`keeps the first two sentences of a plain body`, () => {
    const body = `First sentence. Second sentence! Third sentence?`
    expect(ideaExcerpt(body)).toBe(`First sentence. Second sentence!`)
  })

  it(`strips leading agent and issue-origin HTML comments`, () => {
    const body = [
      `<!-- agent -->`,
      `<!-- issue-origin: audit -->`,
      `Add keyboard navigation for the list.`,
      `Users can move faster without a mouse.`,
    ].join(`\n`)
    expect(ideaExcerpt(body)).toBe(
      `Add keyboard navigation for the list. Users can move faster without a mouse.`,
    )
  })

  it(`strips markdown headings, details blocks, and fenced code blocks`, () => {
    const body = [
      `## In short`,
      `Add a CSV export button.`,
      `\`\`\`ts`,
      `export const x = 1`,
      `\`\`\``,
      `<details><summary>Evidence</summary>Long log line.</details>`,
      `It lets owners share snapshots.`,
      `Third sentence stays out.`,
    ].join(`\n`)
    expect(ideaExcerpt(body)).toBe(`Add a CSV export button. It lets owners share snapshots.`)
  })

  it(`truncates very long text cleanly with an ellipsis`, () => {
    const long = `word `.repeat(80).trim() + `.`
    const result = ideaExcerpt(long, 60)
    expect(result.length).toBeLessThanOrEqual(60)
    expect(result.endsWith(`…`)).toBe(true)
  })

  it(`returns an empty string for empty, whitespace, or comment-only bodies`, () => {
    expect(ideaExcerpt(``)).toBe(``)
    expect(ideaExcerpt(`   \n\t  `)).toBe(``)
    expect(ideaExcerpt(`<!-- agent -->\n<!-- only comment -->`)).toBe(``)
  })
})

describe(`selectWeeklyIdeas`, () => {
  it(`returns an empty list when given no candidates`, () => {
    expect(selectWeeklyIdeas([], new Map(), { ownerLogin: `acme`, now: NOW })).toEqual([])
  })

  it(`excludes outside authors and matches the owner login case-insensitively`, () => {
    const items = [
      candidate({ number: 1, author: `outsider` }),
      candidate({ number: 2, author: `AcMe` }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([`acme/alpha#2`])
  })

  it(`requires the enhancement label and p4-low or p5-someday priority`, () => {
    const items = [
      candidate({ number: 1, labels: [`p4-low`] }),
      candidate({ number: 2, labels: [`enhancement`, `p3-medium`] }),
      candidate({ number: 3, labels: [`enhancement`] }),
      candidate({ number: 4, labels: [`enhancement`, `p4-low`, `p5-someday`] }),
      candidate({ number: 5, labels: [`enhancement`, `p5-someday`] }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => ({ issue: i.issue, priority: i.priority }))).toEqual([
      { issue: `acme/alpha#4`, priority: `p4-low` },
      { issue: `acme/alpha#5`, priority: `p5-someday` },
    ])
  })

  it(`excludes open milestones and keeps closed or null milestones`, () => {
    const items = [
      candidate({ number: 1, milestone: { title: `v1` } }),
      candidate({ number: 2, milestone: { title: `v2`, state: `OPEN` } }),
      candidate({ number: 3, milestone: { title: `v0`, state: `CLOSED` } }),
      candidate({ number: 4, milestone: null }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([`acme/alpha#4`, `acme/alpha#3`])
  })

  it(`excludes manual, needs-decision, and in-progress labels case-insensitively`, () => {
    const items = [
      candidate({ number: 1, labels: [`enhancement`, `p4-low`, `Manual`] }),
      candidate({ number: 2, labels: [`enhancement`, `p4-low`, `NEEDS-DECISION`] }),
      candidate({ number: 3, labels: [`enhancement`, `p4-low`, `in-progress`] }),
      candidate({ number: 4, labels: [`enhancement`, `p4-low`] }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([`acme/alpha#4`])
  })

  it(`excludes actively skipped ideas and re-includes expired skips`, () => {
    const history = new Map<string, IdeaHistoryEntry>([
      [
        `acme/alpha#1`,
        {
          lastOfferedAt: new Date(`2026-12-01T00:00:00Z`),
          skipUntil: new Date(`2027-02-01T00:00:00Z`),
          approved: false,
        },
      ],
      [
        `acme/alpha#2`,
        {
          lastOfferedAt: new Date(`2026-10-01T00:00:00Z`),
          skipUntil: new Date(`2027-01-04T09:00:00Z`),
          approved: false,
        },
      ],
    ])
    const items = [candidate({ number: 1 }), candidate({ number: 2 })]
    const selected = selectWeeklyIdeas(items, history, { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([`acme/alpha#2`])
  })

  it(`excludes approved ideas while keeping failed-sync ones eligible`, () => {
    const history = new Map<string, IdeaHistoryEntry>([
      [
        `acme/alpha#1`,
        { lastOfferedAt: new Date(`2026-12-01T00:00:00Z`), skipUntil: null, approved: true },
      ],
      [
        `acme/alpha#2`,
        { lastOfferedAt: new Date(`2026-12-01T00:00:00Z`), skipUntil: null, approved: false },
      ],
    ])
    const items = [candidate({ number: 1 }), candidate({ number: 2 })]
    const selected = selectWeeklyIdeas(items, history, { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([`acme/alpha#2`])
  })

  it(`prioritizes never-offered ideas across projects, then oldest-offered`, () => {
    const history = new Map<string, IdeaHistoryEntry>([
      [
        `acme/alpha#1`,
        { lastOfferedAt: new Date(`2026-12-20T00:00:00Z`), skipUntil: null, approved: false },
      ],
      [
        `acme/alpha#2`,
        { lastOfferedAt: new Date(`2026-12-01T00:00:00Z`), skipUntil: null, approved: false },
      ],
    ])
    const items = [
      candidate({ project: `alpha`, number: 1 }),
      candidate({ project: `alpha`, number: 2 }),
      candidate({ project: `beta`, number: 3 }),
    ]
    const selected = selectWeeklyIdeas(items, history, { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([
      `acme/beta#3`,
      `acme/alpha#2`,
      `acme/alpha#1`,
    ])
  })

  it(`orders p4-low before p5-someday, newest createdAt first, and deduplicates issues`, () => {
    const items = [
      candidate({
        number: 1,
        labels: [`enhancement`, `p5-someday`],
        createdAt: `2026-12-25T00:00:00Z`,
      }),
      candidate({
        number: 2,
        labels: [`enhancement`, `p4-low`],
        createdAt: `2026-12-10T00:00:00Z`,
      }),
      candidate({
        number: 3,
        labels: [`enhancement`, `p4-low`],
        createdAt: `2026-12-20T00:00:00Z`,
      }),
      candidate({
        issue: `ACME/ALPHA#3`,
        number: 3,
        labels: [`enhancement`, `p4-low`],
        createdAt: `2026-12-20T00:00:00Z`,
      }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected.map((i) => i.issue)).toEqual([
      `acme/alpha#3`,
      `acme/alpha#2`,
      `acme/alpha#1`,
    ])
  })

  it(`round-robins across projects so one large project cannot fill all 10 slots`, () => {
    const items = [
      ...Array.from(
        { length: 12 },
        (_, i) =>
          candidate({
            project: `alpha`,
            number: i + 1,
            createdAt: `2026-12-${String(i + 1).padStart(2, `0`)}T00:00:00Z`,
          }),
      ),
      candidate({ project: `beta`, number: 101 }),
      candidate({ project: `gamma`, number: 201 }),
    ]
    const selected = selectWeeklyIdeas(items, new Map(), { ownerLogin: `acme`, now: NOW })
    expect(selected).toHaveLength(10)
    expect(selected.slice(0, 3).map((i) => i.project)).toEqual([`alpha`, `beta`, `gamma`])
    expect(selected.filter((i) => i.project === `beta`)).toHaveLength(1)
    expect(selected.filter((i) => i.project === `gamma`)).toHaveLength(1)
    expect(selected.map((i) => i.position)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })
})
