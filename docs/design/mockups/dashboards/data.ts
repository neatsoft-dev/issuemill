/** Hard-coded fixtures for the mockups. Nothing here is real data. */

export interface Decision {
  id: string
  title: string
  project: string
  waiting: string
  context: string
  options: { id: string; label: string; description?: string; recommended?: boolean }[]
}

export const DECISIONS: Decision[] = [
  {
    id: `d1`,
    title: `Which payment provider should the checkout use for the new annual plan?`,
    project: `ledger #412`,
    waiting: `waiting 2 h`,
    context:
      `The annual plan needs a provider that supports invoices in EUR and USD. Stripe is already ` +
      `wired for monthly plans. Paddle would take over VAT filing but needs a second webhook ` +
      `handler and a migration of existing subscribers.`,
    options: [
      {
        id: `stripe`,
        label: `Use Stripe for both plans`,
        description: `No migration, VAT stays with you`,
        recommended: true,
      },
      { id: `paddle`, label: `Switch to Paddle`, description: `Takes over VAT, needs a migration` },
      { id: `split`, label: `Stripe for monthly, Paddle for annual` },
    ],
  },
  {
    id: `d2`,
    title: `Should the importer skip files over 5 MB or split them into chunks?`,
    project: `seed #118`,
    waiting: `waiting 45 min`,
    context: `Large files make the import run past its time limit.`,
    options: [],
  },
]

export interface Stalled {
  id: string
  cause: `limit` | `ci` | `waiting`
  title: string
  text: string
  link: string
}

export const STALLED: Stalled[] = [
  {
    id: `s1`,
    cause: `limit`,
    title: `ledger group`,
    text:
      `ledger group reached its $40 daily limit. Its runs already going finish; new ones start ` +
      `at midnight.`,
    link: `Open Limits`,
  },
  {
    id: `s2`,
    cause: `ci`,
    title: `#415 Rework the onboarding checklist so that new accounts see their first task`,
    text: `CI fails on its pull request #415.`,
    link: `Open on GitHub`,
  },
  {
    id: `s3`,
    cause: `waiting`,
    title: `#401 Show the invoice history on the billing page`,
    text: `Waits on #398. Back in the queue once that closes.`,
    link: `Open #398`,
  },
]

export const RUNNING = [
  {
    id: `r1`,
    title: `#421 Add retry with backoff to webhook delivery`,
    project: `seed`,
    time: `12 min`,
  },
  {
    id: `r2`,
    title:
      `#417 Replace the hand-written date picker with the shared component and keep the keyboard shortcuts`,
    project: `ledger`,
    time: `31 min`,
  },
  { id: `r3`, title: `#96 Document the release steps`, project: `issuemill`, time: `4 min` },
]

const DAY = 24 * 60 * 60 * 1000
/** The 30 days up to and including Wed 17 Dec 2025. */
export const DAYS = Array.from(
  { length: 30 },
  (_, i) => new Date(Date.UTC(2025, 11, 17) - (29 - i) * DAY),
)

export const CLOSED = [
  2,
  1,
  2,
  1,
  2,
  2,
  0,
  2,
  1,
  1,
  2,
  0,
  1,
  2,
  2,
  1,
  0,
  1,
  1,
  1,
  1,
  0,
  1,
  1,
  1,
  1,
  1,
  1,
  9,
  0,
]
export const OPENED = [
  1,
  1,
  2,
  1,
  2,
  1,
  1,
  1,
  2,
  1,
  1,
  1,
  1,
  1,
  2,
  1,
  1,
  1,
  2,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
  1,
]
export const CLAUDE = [
  9,
  11,
  12,
  10,
  13,
  8,
  2,
  11,
  12,
  14,
  6,
  7,
  7,
  9,
  3,
  8,
  9,
  7,
  8,
  12,
  13,
  11,
  8,
  4,
  10,
  13,
  10,
  12,
  43,
  5,
]
export const CODEX = [
  3,
  4,
  2,
  5,
  4,
  3,
  1,
  0,
  4,
  5,
  6,
  4,
  3,
  2,
  0,
  4,
  5,
  4,
  3,
  5,
  6,
  4,
  2,
  1,
  9,
  5,
  3,
  4,
  0,
  4,
]
export const HOURS_LIMIT = [
  0,
  0,
  0,
  2,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  2,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  4,
  0,
]
export const HOURS_CI = [
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
]
export const HOURS_WAITING = [
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  0,
  0,
  0,
]

export type RunStatus = `done` | `parked` | `blocked` | `failed`
export const STATUS_LABEL: Record<RunStatus, string> = {
  done: `Merged`,
  parked: `Parked`,
  blocked: `Blocked`,
  failed: `Failed`,
}

const TITLES = [
  `Add retry with backoff to webhook delivery`,
  `Fix the off-by-one in the monthly report`,
  `Show the invoice history on the billing page`,
  `Replace the hand-written date picker with the shared component and keep the keyboard shortcuts`,
  `Stop the sync worker from crashing on empty batches`,
  `Rename the export button`,
  `Cache the group list for a minute`,
  `Handle expired invite links`,
]

export interface DayRun {
  title: string
  status: RunStatus
  cost: string
  minutes: number
}
export interface DayProject {
  name: string
  open: number
  runs: DayRun[]
}

const CYCLE: RunStatus[] = [`done`, `done`, `parked`, `done`, `blocked`, `done`, `failed`]

function runs(first: number, statuses: RunStatus[]): DayRun[] {
  return statuses.map((status, i) => ({
    title: `#${400 + first + i} ${TITLES[(first + i) % TITLES.length]}`,
    status,
    cost: `$${((((first + i) * 37) % 50 + 10) / 10).toFixed(2)}`,
    minutes: 6 + ((first + i) * 13) % 70,
  }))
}

/** The main state of the day page: 5 projects, 14 runs, 9 of them merged. */
export const DAY_PROJECTS: DayProject[] = [
  {
    name: `ledger`,
    open: 2,
    runs: runs(0, [`done`, `done`, `parked`, `done`, `failed`, `done`]),
  },
  { name: `seed`, open: 1, runs: runs(6, [`done`, `done`, `blocked`, `done`]) },
  { name: `issuemill`, open: 3, runs: runs(10, [`done`, `parked`]) },
  { name: `ts-libs`, open: 0, runs: runs(12, [`done`]) },
  { name: `preact-components`, open: 1, runs: runs(13, [`blocked`]) },
]

const BUSY_NAMES = [
  `ledger`,
  `seed`,
  `issuemill`,
  `preact-components`,
  `ts-libs`,
  `infra-ops`,
  `gatus-config`,
  `blog`,
  `dotfiles`,
  `ringmaster`,
  `age-env`,
  `mpa-kit`,
  `lighthouse-bot`,
  `docs-site`,
  `status-page`,
]
const BUSY_RUNS = [8, 6, 5, 4, 3, 3, 2, 2, 1, 1, 1, 1, 1, 1, 1]

/** The busy day: 15 projects and 40 runs. */
export const BUSY_PROJECTS: DayProject[] = (() => {
  let first = 0
  return BUSY_NAMES.map((name, p) => {
    const statuses = Array.from(
      { length: BUSY_RUNS[p] },
      (_, i) => CYCLE[(first + i) % CYCLE.length],
    )
    const project = { name, open: 1 + (p % 3), runs: runs(first, statuses) }
    first += BUSY_RUNS[p]
    return project
  })
})()
