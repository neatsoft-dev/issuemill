/**
 * The Limits page's lead limit savers, their toasts and Undo, and the ports of its budget saver,
 * against fake API answers.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { installLocalStorage } from "@spy4x/platform/browser/testing"
import type { RealtimeRequestError } from "@spy4x/realtime"
import type { EngineOverview, LeadLimitChange, ProjectListRow } from "@domain/engine"
import { configureModules, startModules, stopChanges } from "../modules.ts"
import { engineOverviewStore, needsYouStore } from "./engine-overview.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  createLimitsPage,
  LIMITS_LEAD_TOAST,
  limitsBudgetHttp,
  limitsLeadLimitHttp,
  type LimitsToast,
} from "./limits-actions.ts"
import type { ProjectActionsDependencies } from "./project-actions.ts"

type Put = { value: number; expected: number }

const limitLanded = (project: string, put: Put, running = 0): LeadLimitChange => ({
  name: project,
  leadLimit: put.value,
  previous: put.expected,
  running,
})

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/** A request the page sent: its path, its JSON body and its idempotency key. */
type Sent = { path: string; body: unknown; key: string | null }

/**
 * Runs `calls` in a signed-in page with no socket, its requests answered by `answer`, and gives
 * back what was sent. The page, the session and `fetch` are put back afterwards.
 */
async function overHttp(answer: (path: string) => Response, calls: () => Promise<void>) {
  const globals = globalThis as { document?: unknown }
  const realFetch = globalThis.fetch
  const storage = installLocalStorage()
  const sent: Sent[] = []
  globals.document = {
    visibilityState: `visible`,
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  globalThis.fetch = (input, init) => {
    const path = String(input instanceof Request ? input.url : input)
    const key = new Headers(init?.headers).get(`Idempotency-Key`)
    sent.push({ path, body: JSON.parse(String(init?.body)), key })
    return Promise.resolve(answer(path))
  }
  try {
    configureModules({ realtime: false, offline: false })
    startModules(7, { pull: () => {}, check: () => Promise.resolve() })
    await calls()
  } finally {
    stopChanges()
    configureModules({})
    globalThis.fetch = realFetch
    delete globals.document
    storage.restore()
  }
  return sent
}

/** A page over a fake API that answers `limit`, recording what it sent and did. */
function fakePage(
  {
    limit = (project: string, put: Put) => Promise.resolve(limitLanded(project, put)),
  }: {
    limit?: (project: string, put: Put) => Promise<LeadLimitChange>
  } = {},
) {
  const seen = {
    limitPuts: [] as [string, Put][],
    toasts: [] as LimitsToast[],
    focused: [] as string[],
  }
  const leadLimit: ProjectActionsDependencies = {
    setLeadLimit: (project, body) => {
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
      limit: (project) => Promise.resolve({ name: project, leadLimit: 0, previous: 0, running: 0 }),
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
      limit: (project) => Promise.resolve({ name: project, leadLimit: 4, previous: 4, running: 0 }),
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
    let answer!: (value: LeadLimitChange) => void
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
  it(`go only to this instance's same-origin operations, each with its own key`, async () => {
    const sent = await overHttp(() => Response.json({ result: {} }), async () => {
      await limitsBudgetHttp.setBudget({ value: 150, expected: 300 })
      await limitsLeadLimitHttp.setLeadLimit(`financy`, { value: 4, expected: 3 })
    })
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [`/api/call/engine.budget.set`, { value: 150, expected: 300 }],
      [`/api/call/engine.project.lead-limit`, { name: `financy`, value: 4, expected: 3 }],
    ])
    for (const { key } of sent) expect(key).toMatch(UUID_V7)
    expect(sent[0].key).not.toBe(sent[1].key)
  })

  it(`take the number a conflict names from its answer, without a second request`, async () => {
    const conflict = (path: string) =>
      Response.json({
        error: {
          code: `conflict`,
          message: `Changed.`,
          reason: `CHANGED`,
          details: { code: `CHANGED`, current: path.includes(`budget`) ? 250 : 2 },
        },
      }, { status: 409 })
    const details: unknown[] = []
    const sent = await overHttp(conflict, async () => {
      for (
        const write of [
          () => limitsLeadLimitHttp.setLeadLimit(`financy`, { value: 1, expected: 0 }),
          () => limitsBudgetHttp.setBudget({ value: 100, expected: 300 }),
        ]
      ) {
        await write().catch((cause: RealtimeRequestError) => details.push(cause.details))
      }
    })
    expect(details).toEqual([{ code: `CHANGED`, current: 2 }, { code: `CHANGED`, current: 250 }])
    expect(sent.map(({ path }) => path)).toEqual([
      `/api/call/engine.project.lead-limit`,
      `/api/call/engine.budget.set`,
    ])
  })

  it(`show a landed lead limit in its own row of the projects read only`, () => {
    const rows: ProjectListRow[] = [
      { name: `financy`, running: 2, leadLimit: 3, queued: 0, needsYou: 0, spend7Micros: 0 },
      { name: `seed`, running: 0, leadLimit: 0, queued: 0, needsYou: 0, spend7Micros: 0 },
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
