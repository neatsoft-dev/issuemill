/**
 * The Limits page's lead limit savers, their toasts and Undo, and the ports of its budget saver,
 * against fake API answers.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineOverview, LeadLimitChange, ProjectListRow } from "@domain/engine"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  createLimitsPage,
  LIMITS_LEAD_TOAST,
  limitsBudgetHttp,
  limitsLeadLimitHttp,
  type LimitsToast,
  withCurrent,
} from "./limits-actions.ts"
import type { Answer, ProjectActionsDependencies } from "./project-actions.ts"

type Put = { value: number; expected: number }

const limitLanded = (project: string, put: Put, running = 0): Answer<LeadLimitChange> => ({
  ok: true,
  data: { name: project, leadLimit: put.value, previous: put.expected, running },
})

const refused = (status: number, message: string, details?: unknown): Answer<never> => ({
  ok: false,
  status,
  error: { message, details },
})

/** A page over a fake API that answers `limit`, recording what it sent and did. */
function fakePage(
  {
    limit = (project: string, put: Put) => Promise.resolve(limitLanded(project, put)),
  }: {
    limit?: (project: string, put: Put) => Promise<Answer<LeadLimitChange>>
  } = {},
) {
  const seen = {
    limitPuts: [] as [string, Put][],
    toasts: [] as LimitsToast[],
    focused: [] as string[],
  }
  const leadLimit: ProjectActionsDependencies = {
    putLeadLimit: (project, body) => {
      seen.limitPuts.push([project, body])
      return limit(project, body)
    },
    stopRun: () => Promise.reject(new Error(`not used`)),
    applied: () => {},
  }
  const page = createLimitsPage({
    leadLimit,
    toast: (toast) => seen.toasts.push(toast),
    focusLeadLimit: (name) => seen.focused.push(`lead:${name}`),
    budgetUsd: () => 300,
  })
  return { seen, page }
}

/** Lets an Undo's save, started without being awaited, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`A Limits page's lead limits`, () => {
  it(`send only the row the owner changed, with the limit that row showed as expected`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`financy`, 4, 3)
    expect(seen.limitPuts).toEqual([[`financy`, { value: 4, expected: 3 }]])
  })

  it(`toast what landed with Undo, which focuses the row and sets the old limit back`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`financy`, 4, 3)
    const [toast] = seen.toasts
    expect(toast.id).toBe(LIMITS_LEAD_TOAST)
    expect(toast.title).toBe(`financy: lead limit set to 4.`)
    expect(toast.body).toBe(`The $300 daily budget still applies.`)
    toast.action!.onAction()
    await settle()
    expect(seen.focused).toEqual([`lead:financy`])
    expect(seen.limitPuts.at(-1)).toEqual([`financy`, { value: 3, expected: 4 }])
    expect(seen.toasts.at(-1)?.title).toBe(`financy: lead limit set to 3.`)
  })

  it(`name a limit of 0 Off, as the stepper does, set or already set`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`financy`, 0, 3)
    expect(seen.toasts[0].title).toBe(`financy: lead limit set to Off.`)
    const already = fakePage({
      limit: (project) =>
        Promise.resolve({
          ok: true,
          data: { name: project, leadLimit: 0, previous: 0, running: 0 },
        }),
    })
    await already.page.changeLeadLimit(`financy`, 0, 3)
    expect(already.seen.toasts[0].title).toBe(`financy: lead limit is Off.`)
  })

  it(`say runs going finish when the limit drops below them`, async () => {
    const { seen, page } = fakePage({
      limit: (project, put) => Promise.resolve(limitLanded(project, put, 2)),
    })
    await page.changeLeadLimit(`financy`, 1, 3)
    expect(seen.toasts[0].body).toBe(
      `Runs already going finish. No new one starts until fewer than 1 run.`,
    )
  })

  it(`offer no Undo for a limit set elsewhere already`, async () => {
    const { seen, page } = fakePage({
      limit: (project) =>
        Promise.resolve({
          ok: true,
          data: { name: project, leadLimit: 4, previous: 4, running: 0 },
        }),
    })
    await page.changeLeadLimit(`financy`, 4, 3)
    expect(seen.toasts).toEqual([{
      id: LIMITS_LEAD_TOAST,
      title: `financy: lead limit is 4.`,
      body: `It was set elsewhere already, so there is nothing to undo.`,
      dataE2E: `limits-lead-toast`,
    }])
  })

  it(`keep one saver per project for the page's life, and report nothing once it closed`, async () => {
    let answer!: (value: Answer<LeadLimitChange>) => void
    const { seen, page } = fakePage({ limit: () => new Promise((resolve) => answer = resolve) })
    expect(page.leadLimit(`financy`)).toBe(page.leadLimit(`financy`))
    expect(page.leadLimit(`financy`)).not.toBe(page.leadLimit(`seed`))
    const done = page.changeLeadLimit(`financy`, 4, 3)
    page.dispose()
    answer(limitLanded(`financy`, { value: 4, expected: 3 }))
    await done
    expect(seen.toasts).toEqual([])
  })
})

describe(`The Limits page's writes`, () => {
  it(`go only to this instance's same-origin /api/engine paths`, async () => {
    const realFetch = globalThis.fetch
    const sent: [string, string | undefined][] = []
    globalThis.fetch = (input, init) => {
      sent.push([String(input instanceof Request ? input.url : input), init?.method])
      return Promise.resolve(Response.json({}, { status: 200 }))
    }
    try {
      await limitsBudgetHttp.putBudget({ value: 150, expected: 300 })
      await limitsLeadLimitHttp.putLeadLimit(`financy`, { value: 4, expected: 3 })
    } finally {
      globalThis.fetch = realFetch
    }
    expect(sent).toEqual([
      [`/api/engine/budget`, `PUT`],
      [`/api/engine/projects/financy/lead-limit`, `PUT`],
    ])
  })

  it(`read the number a 409 names again, since the API client drops the answer's details`, async () => {
    const realFetch = globalThis.fetch
    const conflict = (current: number) =>
      Response.json({
        error: { code: `conflict`, message: `Changed.`, reason: `CHANGED`, details: { current } },
      }, { status: 409 })
    const rows = [
      { name: `financy`, running: 0, leadLimit: 2, queued: 0, needsYou: 0, spend7Usd: 0 },
      { name: `seed`, running: 0, leadLimit: 0, queued: 0, needsYou: 0, spend7Usd: 0 },
    ]
    globalThis.fetch = (input, init) => {
      const path = new URL(String(input instanceof Request ? input.url : input), `http://x`)
        .pathname
      if (init?.method === `PUT`) {
        return Promise.resolve(conflict(path.includes(`budget`) ? 250 : 2))
      }
      if (path === `/api/engine/projects`) return Promise.resolve(Response.json({ projects: rows }))
      return Promise.resolve(Response.json({ banner: { budgetUsd: 250, todayMicros: 0 } }))
    }
    const closeProjects = engineProjectsStore.open()
    const closeOverview = engineOverviewStore.open(null)
    try {
      const limit = await limitsLeadLimitHttp.putLeadLimit(`financy`, { value: 1, expected: 0 })
      expect(limit.ok ? null : limit.error.details).toEqual({ current: 2 })
      const budget = await limitsBudgetHttp.putBudget({ value: 100, expected: 300 })
      expect(budget.ok ? null : budget.error.details).toEqual({ current: 250 })
    } finally {
      closeProjects()
      closeOverview()
      engineProjectsStore.reset()
      engineOverviewStore.reset()
      globalThis.fetch = realFetch
    }
  })

  it(`leave any other refusal, and a 409 that names its number, as it came`, async () => {
    let reads = 0
    const reread = () => Promise.resolve(++reads)
    const named = refused(409, `Changed.`, { current: 7 })
    expect(await withCurrent(named, reread)).toBe(named)
    const invalid = refused(400, `Invalid.`)
    expect(await withCurrent(invalid, reread)).toBe(invalid)
    expect(reads).toBe(0)
    const lost = refused(409, `Changed.`)
    expect(await withCurrent(lost, () => Promise.resolve(null))).toBe(lost)
  })

  it(`show a landed lead limit in its own row of the projects read only`, () => {
    const rows: ProjectListRow[] = [
      { name: `financy`, running: 2, leadLimit: 3, queued: 0, needsYou: 0, spend7Usd: 0 },
      { name: `seed`, running: 0, leadLimit: 0, queued: 0, needsYou: 0, spend7Usd: 0 },
    ]
    engineProjectsStore.projects.value = rows
    try {
      limitsLeadLimitHttp.applied(`financy`, 5)
      expect(engineProjectsStore.projects.value?.map((row) => row.leadLimit)).toEqual([5, 0])
      limitsLeadLimitHttp.applied(`gone`, 7)
      expect(engineProjectsStore.projects.value?.map((row) => row.leadLimit)).toEqual([5, 0])
    } finally {
      engineProjectsStore.reset()
    }
  })

  it(`show a landed budget in the overview of all projects and in the rail's`, () => {
    const overview = {
      banner: { budgetUsd: 300, todayMicros: 42_000_000 },
    } as unknown as EngineOverview
    for (const store of [engineOverviewStore, needsYouStore]) store.overview.value = overview
    try {
      limitsBudgetHttp.applied(150)
      expect(engineOverviewStore.overview.value?.banner.budgetUsd).toBe(150)
      expect(needsYouStore.overview.value?.banner.budgetUsd).toBe(150)
    } finally {
      engineOverviewStore.reset()
      needsYouStore.reset()
    }
  })
})
