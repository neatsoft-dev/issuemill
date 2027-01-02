import { expect } from "@std/expect"
import { Provider, RunMode } from "@domain/engine"
import { QueueStatus } from "@server/engine-queue/queue.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { computeDailyRecords, type DayRecordInputs, isIssueRef } from "./day-record.ts"
import { buildDayPage } from "./day-history.ts"

setInstall(TEST_INSTALL)

const GROUP_A = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
const GROUP_B = `01a1cc62-8ac8-75b4-ba95-0229c4530d02`

const DAY_START = new Date(`2026-06-09T00:00:00.000Z`)
const DAY_END = new Date(`2026-06-10T00:00:00.000Z`)

function baseInputs(overrides: Partial<DayRecordInputs> = {}): DayRecordInputs {
  return {
    date: `2026-06-09`,
    windowStart: DAY_START,
    windowEnd: DAY_END,
    liveBoundary: true,
    groups: [
      { id: GROUP_A, name: `Alpha` },
      { id: GROUP_B, name: `Beta` },
    ],
    limits: new Map([[GROUP_A, 10], [GROUP_B, 0]]),
    previousDaySpend: new Map([[GROUP_A, 4_000_000]]),
    projectGroups: new Map([
      [`alpha-app`, { account: `claude-a`, group: { id: GROUP_A, name: `Alpha` } }],
      [`beta-app`, { account: `claude-b`, group: { id: GROUP_B, name: `Beta` } }],
    ]),
    accountGroups: new Map([
      [`claude-a`, { id: GROUP_A, name: `Alpha` }],
      [`claude-a-alias`, { id: GROUP_A, name: `Alpha` }],
      [`codex-a`, { id: GROUP_A, name: `Alpha` }],
      [`claude-b`, { id: GROUP_B, name: `Beta` }],
    ]),
    accounts: [
      { account: `claude-a`, groupId: GROUP_A, provider: Provider.Claude, quotaPrimary: null },
      {
        account: `claude-a-alias`,
        groupId: GROUP_A,
        provider: Provider.Claude,
        quotaPrimary: `claude-a`,
      },
      { account: `codex-a`, groupId: GROUP_A, provider: Provider.Codex, quotaPrimary: null },
      { account: `claude-b`, groupId: GROUP_B, provider: Provider.Claude, quotaPrimary: null },
    ],
    runs: [],
    closedItems: [],
    openItems: [],
    titlesByIssue: new Map(),
    ...overrides,
  }
}

Deno.test(`isIssueRef keeps issue refs and excludes pull request URLs`, () => {
  expect(isIssueRef(`acme/alpha-app#42`)).toBe(true)
  expect(isIssueRef(`https://github.com/acme/alpha-app/issues/42`)).toBe(true)
  expect(isIssueRef(`https://github.com/acme/alpha-app/pull/99`)).toBe(false)
})

Deno.test(`midnight-crossing run counts spend on start day only and lists finished run on end day only`, () => {
  const crossing = {
    id: `01a1cc62-0000-7000-8000-000000000001`,
    name: `lead`,
    mode: 3,
    issue: `acme/alpha-app#10`,
    cwd: `/code/alpha-app`,
    account: `claude-a`,
    provider: Provider.Claude,
    status: `done`,
    costMicros: 3_000_000,
    costIsEstimate: false,
    startedAt: new Date(`2026-06-09T23:30:00.000Z`),
    endedAt: new Date(`2026-06-10T01:00:00.000Z`),
  }

  const day1 = computeDailyRecords(baseInputs({ runs: [crossing] }))
    .find((r) => r.groupId === GROUP_A)!
  expect(day1.spendMicros).toBe(3_000_000)
  expect(day1.projects).toHaveLength(1)
  expect(day1.projects[0].project).toBe(`alpha-app`)
  expect(day1.projects[0].runs).toEqual([])

  const day2 = computeDailyRecords(baseInputs({
    date: `2026-06-10`,
    windowStart: DAY_END,
    windowEnd: new Date(`2026-06-11T00:00:00.000Z`),
    runs: [crossing],
  })).find((r) => r.groupId === GROUP_A)!
  expect(day2.spendMicros).toBe(0)
  expect(day2.projects).toHaveLength(1)
  expect(day2.projects[0].runs.map((r) => r.id)).toEqual([crossing.id])
  expect(day2.projects[0].runs[0].durationSec).toBe(5400)
})

Deno.test(`accounts pending estimates, heldAt limit, shared caps, connected idle providers, and strict group isolation`, () => {
  const inputs = baseInputs({
    runs: [
      {
        id: `01a1cc62-0000-7000-8000-000000000010`,
        name: `lead`,
        mode: 3,
        issue: `acme/alpha-app#1`,
        cwd: `/code/alpha-app`,
        account: `claude-a`,
        provider: Provider.Claude,
        status: `done`,
        costMicros: 6_000_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T02:00:00.000Z`),
        endedAt: new Date(`2026-06-09T03:00:00.000Z`),
      },
      {
        id: `01a1cc62-0000-7000-8000-000000000011`,
        name: `lead`,
        mode: 3,
        issue: `acme/alpha-app#2`,
        cwd: `/code/alpha-app`,
        account: `claude-a-alias`,
        provider: Provider.Claude,
        status: `running`,
        costMicros: 5_000_000,
        costIsEstimate: true,
        startedAt: new Date(`2026-06-09T04:00:00.000Z`),
        endedAt: null,
      },
      // Disconnected historical provider run in Group A.
      {
        id: `01a1cc62-0000-7000-8000-000000000012`,
        name: `lead`,
        mode: 3,
        issue: `acme/alpha-app#3`,
        cwd: `/code/alpha-app`,
        account: `legacy-ag`,
        provider: Provider.Antigravity,
        status: `done`,
        costMicros: 1_000_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T05:00:00.000Z`),
        endedAt: new Date(`2026-06-09T05:30:00.000Z`),
      },
      // Group B run must never leak into Group A.
      {
        id: `01a1cc62-0000-7000-8000-000000000020`,
        name: `lead`,
        mode: 3,
        issue: `acme/beta-app#9`,
        cwd: `/code/beta-app`,
        account: `claude-b`,
        provider: Provider.Claude,
        status: `done`,
        costMicros: 9_000_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T06:00:00.000Z`),
        endedAt: new Date(`2026-06-09T07:00:00.000Z`),
      },
    ],
    closedItems: [
      {
        issue: `acme/alpha-app#1`,
        project: `alpha-app`,
        title: `Fix bug`,
        status: QueueStatus.Done,
        updatedAt: new Date(`2026-06-09T03:00:00.000Z`),
      },
      // Duplicate case variation counts once.
      {
        issue: `ACME/alpha-app#1`,
        project: `alpha-app`,
        title: `Fix bug`,
        status: QueueStatus.Done,
        updatedAt: new Date(`2026-06-09T03:05:00.000Z`),
      },
      // PR URL must be excluded from issue count.
      {
        issue: `https://github.com/acme/alpha-app/pull/55`,
        project: `alpha-app`,
        title: `PR`,
        status: QueueStatus.Done,
        updatedAt: new Date(`2026-06-09T03:10:00.000Z`),
      },
      // Group B closed issue must not leak into Group A.
      {
        issue: `acme/beta-app#9`,
        project: `beta-app`,
        title: `Beta issue`,
        status: QueueStatus.Done,
        updatedAt: new Date(`2026-06-09T07:00:00.000Z`),
      },
    ],
    openItems: [
      {
        issue: `acme/alpha-app#4`,
        project: `alpha-app`,
        title: `Open`,
        status: QueueStatus.Queued,
        updatedAt: new Date(`2026-06-09T08:00:00.000Z`),
      },
    ],
    titlesByIssue: new Map([[`acme/alpha-app#1`, `Fix bug`]]),
  })

  const records = computeDailyRecords(inputs)
  const alpha = records.find((r) => r.groupId === GROUP_A)!
  const beta = records.find((r) => r.groupId === GROUP_B)!

  expect(alpha.spendMicros).toBe(12_000_000)
  expect(alpha.billedCashMicros).toBeNull()
  expect(alpha.pendingEstimateCount).toBe(1)
  expect(alpha.pendingEstimateMicros).toBe(5_000_000)
  expect(alpha.previousDaySpendMicros).toBe(4_000_000)
  expect(alpha.heldAt).toBe(`2026-06-09T04:00:00.000Z`)

  const claude = alpha.providers.find((p) => p.provider === Provider.Claude)!
  const codex = alpha.providers.find((p) => p.provider === Provider.Codex)!
  const ag = alpha.providers.find((p) => p.provider === Provider.Antigravity)!

  expect(claude.connected).toBe(true)
  expect(claude.spendMicros).toBe(11_000_000)
  expect(claude.pendingEstimateCount).toBe(1)
  expect(claude.runCount).toBe(2)
  expect(claude.closedIssueCount).toBe(1)
  expect(claude.sharedCapAccounts).toEqual([`claude-a`, `claude-a-alias`])

  // Connected idle provider shows $0 and 0 runs.
  expect(codex).toEqual({
    provider: Provider.Codex,
    connected: true,
    spendMicros: 0,
    billedCashMicros: null,
    pendingEstimateCount: 0,
    pendingEstimateMicros: 0,
    runCount: 0,
    closedIssueCount: 0,
    sharedCapAccounts: [],
  })

  // Disconnected historical provider still appears with its run spend.
  expect(ag.connected).toBe(false)
  expect(ag.spendMicros).toBe(1_000_000)
  expect(ag.runCount).toBe(1)

  expect(alpha.projects.map((p) => p.project)).toEqual([`alpha-app`])
  expect(alpha.projects[0].closedCount).toBe(1)
  expect(alpha.projects[0].remainingCount).toBe(1)
  expect(alpha.projects[0].runs.map((r) => r.id)).toEqual([
    `01a1cc62-0000-7000-8000-000000000010`,
    `01a1cc62-0000-7000-8000-000000000012`,
  ])

  // Group B sees only Beta.
  expect(beta.spendMicros).toBe(9_000_000)
  expect(beta.heldAt).toBeNull()
  expect(beta.previousDaySpendMicros).toBeNull()
  expect(beta.projects.map((p) => p.project)).toEqual([`beta-app`])
})

Deno.test(`historical backfill sets remainingCount to null (unknown) and chat runs are sanitized`, () => {
  const alpha = computeDailyRecords(baseInputs({
    liveBoundary: false,
    runs: [{
      id: `01a1cc62-0000-7000-8000-000000000099`,
      name: `chat`,
      mode: 1,
      issue: `acme/alpha-app#99`,
      cwd: `/code/alpha-app`,
      account: `claude-a`,
      provider: Provider.Claude,
      status: `done`,
      costMicros: 500_000,
      costIsEstimate: false,
      startedAt: new Date(`2026-06-09T10:00:00.000Z`),
      endedAt: new Date(`2026-06-09T10:01:00.000Z`),
    }],
    openItems: [{
      issue: `acme/alpha-app#4`,
      project: `alpha-app`,
      title: `Open`,
      status: QueueStatus.Queued,
      updatedAt: new Date(`2026-06-09T08:00:00.000Z`),
    }],
    titlesByIssue: new Map([[`acme/alpha-app#99`, `Secret chat title`]]),
  })).find((r) => r.groupId === GROUP_A)!

  expect(alpha.projects[0].remainingCount).toBeNull()
  expect(alpha.projects[0].runs[0].issue).toBeNull()
  expect(alpha.projects[0].runs[0].title).toBeNull()

  const emptyPage = buildDayPage(`2026-06-09`, [], `2026-06-08`, null)
  expect(emptyPage.empty).toBe(true)
  expect(emptyPage.previousDate).toBe(`2026-06-08`)
  expect(emptyPage.projects).toEqual([])
})

Deno.test(`project with a closed issue and zero runs in the window still appears with closedCount`, () => {
  const alpha = computeDailyRecords(baseInputs({
    closedItems: [{
      issue: `acme/alpha-app#77`,
      project: `alpha-app`,
      title: `Closed without run`,
      status: QueueStatus.Done,
      updatedAt: new Date(`2026-06-09T12:00:00.000Z`),
    }],
  })).find((r) => r.groupId === GROUP_A)!

  expect(alpha.projects).toEqual([{
    project: `alpha-app`,
    closedCount: 1,
    remainingCount: 0,
    runs: [],
  }])
})

Deno.test(`closedIssueCount counts only finished lead runs and handles null provider and cross-group quotaPrimary`, () => {
  const records = computeDailyRecords(baseInputs({
    accounts: [
      { account: `claude-a`, groupId: GROUP_A, provider: Provider.Claude, quotaPrimary: null },
      {
        account: `claude-a-alias`,
        groupId: GROUP_A,
        provider: Provider.Claude,
        quotaPrimary: `claude-b`,
      },
      { account: `codex-a`, groupId: GROUP_A, provider: Provider.Codex, quotaPrimary: null },
      { account: `claude-b`, groupId: GROUP_B, provider: Provider.Claude, quotaPrimary: null },
    ],
    runs: [
      {
        id: `01a1cc62-0000-7000-8000-000000000101`,
        name: `lead`,
        mode: RunMode.Lead,
        issue: `acme/alpha-app#50`,
        cwd: `/code/alpha-app`,
        account: `claude-a`,
        provider: Provider.Claude,
        status: `done`,
        costMicros: 1_000_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T01:00:00.000Z`),
        endedAt: new Date(`2026-06-09T01:30:00.000Z`),
      },
      {
        id: `01a1cc62-0000-7000-8000-000000000102`,
        name: `review`,
        mode: RunMode.Read,
        issue: `acme/alpha-app#50`,
        cwd: `/code/alpha-app`,
        account: `codex-a`,
        provider: Provider.Codex,
        status: `done`,
        costMicros: 500_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T02:00:00.000Z`),
        endedAt: new Date(`2026-06-09T02:15:00.000Z`),
      },
      {
        id: `01a1cc62-0000-7000-8000-000000000103`,
        name: `legacy`,
        mode: RunMode.Lead,
        issue: `acme/alpha-app#50`,
        cwd: `/code/alpha-app`,
        account: null,
        provider: null,
        status: `done`,
        costMicros: 250_000,
        costIsEstimate: false,
        startedAt: new Date(`2026-06-09T03:00:00.000Z`),
        endedAt: new Date(`2026-06-09T03:10:00.000Z`),
      },
    ],
    closedItems: [{
      issue: `acme/alpha-app#50`,
      project: `alpha-app`,
      title: `Ship feature`,
      status: QueueStatus.Done,
      updatedAt: new Date(`2026-06-09T04:00:00.000Z`),
    }],
  }))

  const alpha = records.find((r) => r.groupId === GROUP_A)!
  const beta = records.find((r) => r.groupId === GROUP_B)!
  const claude = alpha.providers.find((p) => p.provider === Provider.Claude)!
  const codex = alpha.providers.find((p) => p.provider === Provider.Codex)!

  expect(claude.closedIssueCount).toBe(1)
  expect(codex.closedIssueCount).toBe(0)
  // Legacy null-provider run is included in group spend and project runs without crashing.
  expect(alpha.spendMicros).toBe(1_750_000)
  expect(alpha.projects[0].runs.find((r) => r.provider === null)?.id).toBe(
    `01a1cc62-0000-7000-8000-000000000103`,
  )
  // Cross-group quotaPrimary alias must not leak Group B's account into Group A or vice versa.
  expect(claude.sharedCapAccounts).toEqual([`claude-a-alias`])
  expect(beta.providers.find((p) => p.provider === Provider.Claude)?.sharedCapAccounts).toEqual([])
})
