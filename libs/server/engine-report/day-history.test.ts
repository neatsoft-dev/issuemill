import { expect } from "@std/expect"
import { type DailyDigestRecord, Provider } from "@domain/engine"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { buildDayPage } from "./day-history.ts"

setInstall(TEST_INSTALL)

const GROUP_A = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
const GROUP_B = `01a1cc62-8ac8-75b4-ba95-0229c4530d02`

function makeRecord(overrides: Partial<DailyDigestRecord> = {}): DailyDigestRecord {
  return {
    date: `2026-06-09`,
    groupId: GROUP_A,
    groupName: `Alpha`,
    windowStart: `2026-06-09T00:00:00.000Z`,
    windowEnd: `2026-06-10T00:00:00.000Z`,
    spendMicros: 2_000_000,
    billedCashMicros: 500_000,
    pendingEstimateCount: 0,
    pendingEstimateMicros: 0,
    limitUsd: 10,
    heldAt: null,
    previousDaySpendMicros: 1_000_000,
    providers: [{
      provider: Provider.Claude,
      connected: true,
      spendMicros: 2_000_000,
      billedCashMicros: 500_000,
      pendingEstimateCount: 0,
      pendingEstimateMicros: 0,
      runCount: 2,
      closedIssueCount: 1,
      sharedCapAccounts: [`claude-a`],
    }],
    projects: [{
      project: `acme-app`,
      closedCount: 1,
      remainingCount: 3,
      runs: [{
        id: `01a1cc62-0000-7000-8000-000000000001`,
        issue: `acme/acme-app#1`,
        title: `First`,
        status: `done`,
        provider: Provider.Claude,
        costMicros: 2_000_000,
        costIsEstimate: false,
        durationSec: 120,
        startedAt: `2026-06-09T01:00:00.000Z`,
        endedAt: `2026-06-09T01:02:00.000Z`,
      }],
    }],
    ...overrides,
  }
}

Deno.test(`buildDayPage preserves exact single-group counts without doubling the first record`, () => {
  const page = buildDayPage(`2026-06-09`, [makeRecord()], `2026-06-08`, `2026-06-10`)

  expect(page.empty).toBe(false)
  expect(page.previousDate).toBe(`2026-06-08`)
  expect(page.nextDate).toBe(`2026-06-10`)
  expect(page.spend.spendMicros).toBe(2_000_000)
  expect(page.spend.billedCashMicros).toBe(500_000)
  expect(page.providers).toEqual([{
    provider: Provider.Claude,
    connected: true,
    spendMicros: 2_000_000,
    billedCashMicros: 500_000,
    pendingEstimateCount: 0,
    pendingEstimateMicros: 0,
    runCount: 2,
    closedIssueCount: 1,
    sharedCapAccounts: [`claude-a`],
  }])
  expect(page.projects[0].closedCount).toBe(1)
  expect(page.projects[0].remainingCount).toBe(3)
  expect(page.projects[0].runs).toHaveLength(1)
})

Deno.test(`buildDayPage sums multi-group totals without doubling and keeps null when any group is unknown`, () => {
  const groupA = makeRecord()
  const groupB = makeRecord({
    groupId: GROUP_B,
    groupName: `Beta`,
    spendMicros: 3_000_000,
    billedCashMicros: 700_000,
    limitUsd: 20,
    previousDaySpendMicros: 500_000,
    providers: [{
      provider: Provider.Claude,
      connected: true,
      spendMicros: 3_000_000,
      billedCashMicros: 700_000,
      pendingEstimateCount: 1,
      pendingEstimateMicros: 300_000,
      runCount: 1,
      closedIssueCount: 2,
      sharedCapAccounts: [`claude-b`],
    }],
    projects: [{
      project: `acme-app`,
      closedCount: 2,
      remainingCount: 4,
      runs: [{
        id: `01a1cc62-0000-7000-8000-000000000002`,
        issue: `acme/acme-app#2`,
        title: `Second`,
        status: `done`,
        provider: Provider.Claude,
        costMicros: 3_000_000,
        costIsEstimate: false,
        durationSec: 60,
        startedAt: `2026-06-09T02:00:00.000Z`,
        endedAt: `2026-06-09T02:01:00.000Z`,
      }],
    }],
  })

  const page = buildDayPage(`2026-06-09`, [groupA, groupB], `2026-06-08`, null)
  expect(page.spend.spendMicros).toBe(5_000_000)
  expect(page.spend.billedCashMicros).toBe(1_200_000)
  expect(page.spend.limitUsd).toBe(30)
  expect(page.spend.previousDaySpendMicros).toBe(1_500_000)
  expect(page.providers[0].spendMicros).toBe(5_000_000)
  expect(page.providers[0].billedCashMicros).toBe(1_200_000)
  expect(page.providers[0].runCount).toBe(3)
  expect(page.providers[0].closedIssueCount).toBe(3)
  expect(page.providers[0].sharedCapAccounts).toEqual([`claude-a`, `claude-b`])
  expect(page.projects[0].closedCount).toBe(3)
  expect(page.projects[0].remainingCount).toBe(7)
  expect(page.projects[0].runs).toHaveLength(2)

  // Any null billedCashMicros or remainingCount makes the combined total null (unknown).
  const groupUnknown = makeRecord({
    groupId: GROUP_B,
    groupName: `Beta`,
    billedCashMicros: null,
    providers: [{
      provider: Provider.Claude,
      connected: true,
      spendMicros: 1_000_000,
      billedCashMicros: null,
      pendingEstimateCount: 0,
      pendingEstimateMicros: 0,
      runCount: 1,
      closedIssueCount: 0,
      sharedCapAccounts: [],
    }],
    projects: [{
      project: `acme-app`,
      closedCount: 0,
      remainingCount: null,
      runs: [],
    }],
  })
  const mixed = buildDayPage(`2026-06-09`, [groupA, groupUnknown], null, null)
  expect(mixed.spend.billedCashMicros).toBeNull()
  expect(mixed.providers[0].billedCashMicros).toBeNull()
  expect(mixed.projects[0].remainingCount).toBeNull()
})

Deno.test(`buildDayPage returns empty state with preserved neighbour dates when there are no records`, () => {
  const page = buildDayPage(`2026-06-09`, [], `2026-06-08`, `2026-06-10`)
  expect(page.empty).toBe(true)
  expect(page.previousDate).toBe(`2026-06-08`)
  expect(page.nextDate).toBe(`2026-06-10`)
  expect(page.spend.spendMicros).toBe(0)
  expect(page.spend.billedCashMicros).toBeNull()
  expect(page.providers).toEqual([])
  expect(page.projects).toEqual([])
  expect(page.groups).toEqual([])
})
