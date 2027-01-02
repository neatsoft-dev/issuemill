/**
 * The Limits page's lead limit savers, their toasts and Undo, and the engine's pause, ceiling and
 * live switches, against fake API answers.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { effect } from "@preact/signals"
import { installLocalStorage } from "@spy4x/platform/browser/testing"
import { RealtimeRequestError } from "@spy4x/realtime"
import type {
  CeilingChange,
  LeadLimitChange,
  LoadLimits,
  LoadLimitsChange,
  PauseChange,
  ProjectListRow,
} from "@domain/engine"
import { configureModules, startModules, stopChanges } from "../modules.ts"
import {
  engineProjectsHttp,
  type EngineProjectsRead,
  engineProjectsStore,
} from "./engine-projects.ts"
import {
  createLimitsPage,
  LIMITS_ENGINE_TOAST,
  type LimitsEngineDependencies,
  limitsEngineHttp,
  limitsLeadLimitHttp,
  type LimitsToast,
} from "./limits-actions.ts"
import type { ProjectActionsDependencies } from "./project-actions.ts"
import { selectionStore } from "./selection.ts"

type Put = { value: number; expected: number }

const SERVER_FAILED = `The server couldn't save this change. Try again in a minute.`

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
    removed: [] as string[],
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
    removeToast: (id) => seen.removed.push(id),
    focusLeadLimit: (name) => seen.focused.push(`lead:${name}`),
  })
  return { seen, page }
}

/** Lets an Undo's save, started without being awaited, finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`A Limits page's lead limits`, () => {
  it(`keeps each project's Undo tied to its own save`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`shop`, 4, 3)
    await page.changeLeadLimit(`seed`, 2, 1)
    const [shop, seed] = seen.toasts
    expect(shop.id).not.toBe(seed.id)
    expect(seen.removed).toEqual([])
    shop.action!.onAction()
    await settle()
    expect(seen.limitPuts.at(-1)).toEqual([`shop`, { value: 3, expected: 4 }])
    page.dispose()
    expect(seen.removed).toEqual([seed.id, seen.toasts[2].id])
    seed.action!.onAction()
    expect(seen.limitPuts).toHaveLength(3)
  })

  it(`ignores old Undo during and after queued steps back to the same limit`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`shop`, 4, 3)
    const saving = page.changeLeadLimit(`shop`, 5, 4)
    seen.toasts[0].action!.onAction()
    await page.changeLeadLimit(`shop`, 4, 4)
    await saving
    seen.toasts[0].action!.onAction()
    expect(seen.limitPuts).toHaveLength(3)
    expect(seen.removed).toEqual([seen.toasts[0].id])
    expect(seen.focused).toEqual([])
  })

  it(`retires Undo even if the second queued save fails`, async () => {
    const { seen, page } = fakePage({
      limit: (project, put) =>
        put.expected === 5
          ? Promise.reject(new Error(`offline`))
          : Promise.resolve(limitLanded(project, put)),
    })
    await page.changeLeadLimit(`shop`, 4, 3)
    const saving = page.changeLeadLimit(`shop`, 5, 4)
    await page.changeLeadLimit(`shop`, 4, 4)
    await saving
    seen.toasts[0].action!.onAction()
    expect(seen.limitPuts).toHaveLength(3)
    expect(seen.removed).toEqual([seen.toasts[0].id])
  })

  it(`send only the row the owner changed, with the limit that row showed as expected`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`shop`, 4, 3)
    expect(seen.limitPuts).toEqual([[`shop`, { value: 4, expected: 3 }]])
  })

  it(`toast what landed with Undo, which focuses the row and sets the old limit back`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`shop`, 4, 3)
    const [toast] = seen.toasts
    expect(toast.title).toBe(`shop: lead limit set to 4.`)
    expect(toast.body).toBe(`Its group's daily limit still applies.`)
    toast.action!.onAction()
    await settle()
    expect(seen.focused).toEqual([`lead:shop`])
    expect(seen.limitPuts.at(-1)).toEqual([`shop`, { value: 3, expected: 4 }])
    expect(seen.toasts.at(-1)?.title).toBe(`shop: lead limit set to 3.`)
  })

  it(`name a limit of 0 Unlimited, as the stepper does, set or already set`, async () => {
    const { seen, page } = fakePage()
    await page.changeLeadLimit(`shop`, 0, 3)
    expect(seen.toasts[0].title).toBe(`shop: lead limit set to Unlimited.`)
    const already = fakePage({
      limit: (project) => Promise.resolve({ name: project, leadLimit: 0, previous: 0, running: 0 }),
    })
    await already.page.changeLeadLimit(`shop`, 0, 3)
    expect(already.seen.toasts[0].title).toBe(`shop: lead limit is Unlimited.`)
  })

  it(`say runs going finish when the limit drops below them`, async () => {
    const { seen, page } = fakePage({
      limit: (project, put) => Promise.resolve(limitLanded(project, put, 2)),
    })
    await page.changeLeadLimit(`shop`, 1, 3)
    expect(seen.toasts[0].body).toBe(
      `Runs already going finish. No new one starts until fewer than 1 run.`,
    )
  })

  it(`offer no Undo for a limit set elsewhere already`, async () => {
    const { seen, page } = fakePage({
      limit: (project) => Promise.resolve({ name: project, leadLimit: 4, previous: 4, running: 0 }),
    })
    await page.changeLeadLimit(`shop`, 4, 3)
    expect(seen.toasts).toEqual([{
      id: expect.stringMatching(UUID_V7),
      title: `shop: lead limit is 4.`,
      body: `It was set elsewhere already, so there is nothing to undo.`,
      dataE2E: `limits-lead-toast`,
    }])
  })

  it(`keep one saver per project for the page's life, and report nothing once it closed`, async () => {
    let answer!: (value: LeadLimitChange) => void
    const { seen, page } = fakePage({ limit: () => new Promise((resolve) => answer = resolve) })
    expect(page.leadLimit(`shop`)).toBe(page.leadLimit(`shop`))
    expect(page.leadLimit(`shop`)).not.toBe(page.leadLimit(`seed`))
    const done = page.changeLeadLimit(`shop`, 4, 3)
    page.dispose()
    answer(limitLanded(`shop`, { value: 4, expected: 3 }))
    await done
    expect(seen.toasts).toEqual([])
  })
})

/** A page over a fake engine API whose answers the test gives, recording what it sent and did. */
function fakeEngine(over: Partial<LimitsEngineDependencies> = {}) {
  const seen = {
    sent: [] as [string, unknown][],
    applied: [] as unknown[],
    toasts: [] as LimitsToast[],
    removed: [] as string[],
    focused: [] as string[],
    refreshed: 0,
  }
  const engine: LimitsEngineDependencies = {
    setPause: (body) => {
      seen.sent.push([`pause`, body])
      return Promise.resolve(
        { reason: body.value, previous: body.expected, until: body.until ?? null } as PauseChange,
      )
    },
    setCeiling: (body) => {
      seen.sent.push([`ceiling`, body])
      return Promise.resolve({ ceiling: body.value, previous: body.expected } as CeilingChange)
    },
    setLive: (body) => {
      seen.sent.push([`live`, body])
      return Promise.resolve({ ...body, previous: !body.live })
    },
    setLoadLimits: (body) => {
      seen.sent.push([`load`, body])
      return Promise.resolve({ limits: body.value, previous: body.expected } as LoadLimitsChange)
    },
    applied: (change) => seen.applied.push(change),
    refresh: () => void seen.refreshed++,
    ...over,
  }
  const page = createLimitsPage({
    engine,
    toast: (toast) => seen.toasts.push(toast),
    removeToast: (id) => seen.removed.push(id),
    focusLeadLimit: (name) => seen.focused.push(`lead:${name}`),
    focusCeiling: () => seen.focused.push(`ceiling`),
    focusLoadLimits: () => seen.focused.push(`load`),
  })
  return { seen, page }
}

/** A 409 as the realtime client raises it, naming `current`. */
const conflict = (message: string, current: unknown) =>
  new RealtimeRequestError(`conflict`, message, { code: `CHANGED`, current })

/** A pause seen with no end. */
const was = (reason: string) => ({ reason, until: null })

describe(`A Limits page's pause`, () => {
  it(`sends the reason with the pause it was handed as expected, and toasts what landed`, async () => {
    const { seen, page } = fakeEngine()
    await page.changePause(`deploy freeze`, null)
    await page.changePause(null, was(`deploy freeze`))
    expect(seen.sent).toEqual([
      [`pause`, { value: `deploy freeze`, expected: null, expectedUntil: null, until: null }],
      [`pause`, { value: null, expected: `deploy freeze`, expectedUntil: null, until: null }],
    ])
    expect(seen.applied).toEqual([
      { pause: `deploy freeze`, pauseUntil: null },
      { pause: null, pauseUntil: null },
    ])
    expect(seen.toasts.map(({ id, title, body, action }) => [id, title, body, action])).toEqual([
      [LIMITS_ENGINE_TOAST, `Engine paused.`, `deploy freeze`, undefined],
      [LIMITS_ENGINE_TOAST, `Engine resumed.`, `New runs start again.`, undefined],
    ])
  })

  it(`sends a timed pause's end and puts the answer's end into the read; a resume sends none`, async () => {
    const until = `2026-11-30T18:30:00.000Z`
    const answered = `2026-11-30T18:30:00.000+00:00`
    const { seen, page } = fakeEngine({
      setPause: (body) => {
        seen.sent.push([`pause`, body])
        return Promise.resolve({
          reason: body.value,
          previous: body.expected,
          until: body.value === null ? null : answered,
        })
      },
    })
    await page.changePause(`until night`, null, until)
    await page.changePause(null, { reason: `until night`, until: answered }, until)
    expect(seen.sent).toEqual([
      [`pause`, { value: `until night`, expected: null, expectedUntil: null, until }],
      [`pause`, { value: null, expected: `until night`, expectedUntil: answered, until: null }],
    ])
    expect(seen.applied).toEqual([
      { pause: `until night`, pauseUntil: answered },
      { pause: null, pauseUntil: null },
    ])
  })

  it(`after a 409 reads again instead of applying the reason alone, and shows the API's words without a toast`, async () => {
    const message = `The pause changed since you opened this page.`
    // A new reason, and none because someone resumed.
    for (const current of [`someone else's reason`, null]) {
      const { seen, page } = fakeEngine({
        setPause: () => Promise.reject(conflict(message, current)),
      })
      await page.changePause(`deploy freeze`, was(`old reason`))
      expect(seen.applied).toEqual([])
      expect(seen.refreshed).toBe(1)
      expect(page.pauseMessage.value).toBe(message)
      expect(seen.toasts).toEqual([])
    }
  })

  it(`after a 409 never holds the new reason with the old end, and holds the new pair once read`, async () => {
    const oldEnd = new Date(Date.now() + 3_600_000).toISOString()
    const newEnd = new Date(Date.now() + 7_200_000).toISOString()
    const realRead = engineProjectsHttp.read
    const reads: ((read: EngineProjectsRead) => void)[] = []
    engineProjectsHttp.read = () => new Promise((done) => reads.push(done))
    const answer = (pause: string, pauseUntil: string) =>
      reads.at(-1)!({ ok: true, projects: [], ceiling: 0, pause, pauseUntil })
    selectionStore.known.value = true
    const close = engineProjectsStore.open()
    const held: unknown[] = []
    const stop = effect(() => {
      const engine = engineProjectsStore.engine.value
      if (engine) held.push([engine.pause, engine.pauseUntil])
    })
    try {
      answer(`old reason`, oldEnd)
      await settle()
      const { page } = fakeEngine({
        ...limitsEngineHttp,
        setPause: () => Promise.reject(conflict(`The pause changed.`, `new reason`)),
      })
      await page.changePause(`deploy freeze`, was(`old reason`))
      expect(held).toEqual([[`old reason`, oldEnd]])
      expect(reads).toHaveLength(2)
      answer(`new reason`, newEnd)
      await settle()
      expect(held).toEqual([[`old reason`, oldEnd], [`new reason`, newEnd]])
    } finally {
      stop()
      close()
      selectionStore.reset()
      engineProjectsStore.reset()
      engineProjectsHttp.read = realRead
    }
  })

  it(`words a server fault on a pause or a resume as every setting does, without reading again`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      for (const value of [`deploy freeze`, null]) {
        const { seen, page } = fakeEngine({
          setPause: () => Promise.reject(new RealtimeRequestError(code, `internal error`)),
        })
        await page.changePause(value, was(`old reason`))
        expect(page.pauseMessage.value).toBe(SERVER_FAILED)
        expect(seen.refreshed).toBe(0)
        expect(seen.applied).toEqual([])
      }
    }
  })

  it(`says nothing about a pause refused after the page closed`, async () => {
    let refuse!: (cause: unknown) => void
    const { page } = fakeEngine({
      setPause: () => new Promise((_, fail) => refuse = fail),
    })
    const saving = page.changePause(`deploy freeze`, null)
    page.dispose()
    refuse(conflict(`The pause changed.`, `new reason`))
    await saving
    expect(page.pauseMessage.value).toBeNull()
  })

  it(`after any other refusal shows the API's words and changes nothing shown`, async () => {
    const { seen, page } = fakeEngine({
      setPause: () =>
        Promise.reject(new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`)),
    })
    await page.changePause(`deploy freeze`, null)
    expect(seen.applied).toEqual([])
    expect(seen.refreshed).toBe(0)
    expect(page.pauseMessage.value).toBe(`Only an admin changes the engine.`)
    const lost = fakeEngine({ setPause: () => Promise.reject(new Error(`offline`)) })
    await lost.page.changePause(`deploy freeze`, null)
    expect(lost.seen.refreshed).toBe(0)
    expect(lost.page.pauseMessage.value).toBe(
      `Couldn't change the pause. Check your connection, then try again.`,
    )
  })

  it(`raises no toast for a pause answered after the page closed`, async () => {
    let answer!: () => void
    const { seen, page } = fakeEngine({
      setPause: () =>
        new Promise((resolve) =>
          answer = () => resolve({ reason: `x`, previous: null, until: null })
        ),
    })
    const done = page.changePause(`x`, null)
    page.dispose()
    answer()
    await done
    expect(seen.toasts).toEqual([])
  })
})

describe(`A Limits page's lead ceiling`, () => {
  it(`starts a fresh countdown on the next ceiling change`, async () => {
    const { seen, page } = fakeEngine()
    await page.changeCeiling(5, 4)
    await page.changeCeiling(6, 5)
    expect(seen.toasts[1].id).not.toBe(seen.toasts[0].id)
    expect(seen.removed).toEqual([seen.toasts[0].id])
  })

  it(`ignores superseded Undo actions even if the setting returns to the same value`, async () => {
    const { seen, page } = fakeEngine()
    await page.changeCeiling(5, 4)
    await page.changeCeiling(6, 5)
    await page.changeCeiling(5, 6)
    seen.toasts[0].action!.onAction()
    expect(seen.sent).toHaveLength(3)
    expect(seen.focused).toEqual([])
  })

  it(`keeps Undo on a no-op but retires it on queued steps back to the same ceiling`, async () => {
    const { seen, page } = fakeEngine()
    await page.changeCeiling(5, 4)
    await page.changeCeiling(5, 5)
    expect(seen.removed).toEqual([])
    const saving = page.changeCeiling(6, 5)
    await page.changeCeiling(5, 5)
    await saving
    seen.toasts[0].action!.onAction()
    expect(seen.sent).toHaveLength(3)
    expect(seen.removed).toEqual([seen.toasts[0].id])
    expect(seen.focused).toEqual([])
  })

  it(`sends the step over the ceiling shown and toasts it with Undo, which focuses the stepper and sets it back`, async () => {
    const { seen, page } = fakeEngine()
    await page.changeCeiling(5, 4)
    expect(seen.sent).toEqual([[`ceiling`, { value: 5, expected: 4 }]])
    expect(seen.applied).toEqual([{ ceiling: 5 }])
    const [toast] = seen.toasts
    expect(toast.title).toBe(`Lead ceiling set to 5.`)
    toast.action!.onAction()
    await settle()
    expect(seen.focused).toEqual([`ceiling`])
    expect(seen.sent.at(-1)).toEqual([`ceiling`, { value: 4, expected: 5 }])
    await page.changeCeiling(0, 4)
    expect(seen.toasts.at(-1)?.title).toBe(`Lead ceiling set to Off.`)
  })

  it(`after a 409 shows the ceiling the answer names and the API's words, with no second request`, async () => {
    const message = `The lead ceiling changed since you opened this page. It's now 6.`
    const { seen, page } = fakeEngine({
      setCeiling: (body) => {
        seen.sent.push([`ceiling`, body])
        return Promise.reject(conflict(message, 6))
      },
    })
    await page.changeCeiling(5, 4)
    expect(seen.sent).toHaveLength(1)
    expect(seen.applied).toEqual([{ ceiling: 6 }])
    expect(page.ceiling.message.value).toBe(message)
    expect(seen.toasts).toEqual([])
  })

  it(`offers no Undo for a ceiling set elsewhere already`, async () => {
    const { seen, page } = fakeEngine({
      setCeiling: () => Promise.resolve({ ceiling: 5, previous: 5 }),
    })
    await page.changeCeiling(5, 4)
    expect(seen.toasts.map(({ title, action }) => [title, action])).toEqual([
      [`Lead ceiling is 5.`, undefined],
    ])
  })
})

const LOAD: LoadLimits = { pressure: 40 }

describe(`A Limits page's CPU limit`, () => {
  it(`retires CPU Undo on an already-set answer, leaving the ceiling alone`, async () => {
    const { seen, page } = fakeEngine({
      setLoadLimits: ({ value, expected }) =>
        Promise.resolve({ limits: value, previous: value.pressure === 70 ? value : expected }),
    })
    await page.changeCeiling(5, 4)
    const next = { pressure: 60 }
    await page.changeLoadLimits(next, LOAD)
    const [ceiling, cpu] = seen.toasts
    expect(cpu.id).not.toBe(ceiling.id)
    await page.changeLoadLimits(next, next)
    expect(seen.removed).toEqual([])
    const saving = page.changeLoadLimits({ pressure: 70 }, next)
    cpu.action!.onAction()
    await saving
    cpu.action!.onAction()
    expect(seen.focused).toEqual([])
    expect(seen.removed).toEqual([cpu.id])
    expect(seen.toasts[2].action).toBeUndefined()
    page.dispose()
    expect(seen.removed).toEqual([cpu.id, ceiling.id, seen.toasts[2].id])
  })

  it(`sends the new limit over the one read and toasts it, with Undo that swaps it back`, async () => {
    const { seen, page } = fakeEngine()
    const next = { pressure: 60 }
    expect(await page.changeLoadLimits(next, LOAD)).toBeNull()
    expect(seen.sent).toEqual([[`load`, { value: next, expected: LOAD }]])
    expect(seen.applied).toEqual([{ loadLimits: next }])
    const [toast] = seen.toasts
    expect([toast.title, toast.body]).toEqual([
      `CPU limit set.`,
      `CPU: 40% → 60%.`,
    ])
    toast.action!.onAction()
    await settle()
    expect(seen.focused).toEqual([`load`])
    expect(seen.sent.at(-1)).toEqual([`load`, { value: LOAD, expected: next }])
  })

  it(`sends nothing and toasts nothing for the limits it has`, async () => {
    const { seen, page } = fakeEngine()
    expect(await page.changeLoadLimits({ ...LOAD }, LOAD)).toBeNull()
    expect(seen.sent).toEqual([])
    expect(seen.toasts).toEqual([])
  })

  it(`after a 409 gives the limits the answer names and the API's words, without a toast`, async () => {
    const message = `The CPU limit changed since you opened this page. Nothing was saved.`
    const now = { pressure: 90 }
    const { seen, page } = fakeEngine({
      setLoadLimits: () => Promise.reject(conflict(message, now)),
    })
    expect(await page.changeLoadLimits({ pressure: 60 }, LOAD)).toEqual({
      message,
      current: now,
    })
    expect(seen.applied).toEqual([{ loadLimits: now }])
    expect(seen.toasts).toEqual([])
  })

  it(`after any other refusal gives the API's words, or the connection's, and changes nothing shown`, async () => {
    const { seen, page } = fakeEngine({
      setLoadLimits: () =>
        Promise.reject(new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`)),
    })
    expect(await page.changeLoadLimits({ pressure: 50 }, LOAD)).toEqual({
      message: `Only an admin changes the engine.`,
      current: undefined,
    })
    expect(seen.applied).toEqual([])
    const lost = fakeEngine({ setLoadLimits: () => Promise.reject(new Error(`offline`)) })
    expect((await lost.page.changeLoadLimits({ pressure: 50 }, LOAD))?.message).toBe(
      `Couldn't change the CPU limit. Check your connection, then try again.`,
    )
  })

  it(`words a server fault on the CPU limit as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const { page } = fakeEngine({
        setLoadLimits: () => Promise.reject(new RealtimeRequestError(code, `internal error`)),
      })
      expect((await page.changeLoadLimits({ pressure: 50 }, LOAD))?.message).toBe(SERVER_FAILED)
    }
  })

  it(`offers no Undo for limits set elsewhere already`, async () => {
    const next = { pressure: 50 }
    const { seen, page } = fakeEngine({
      setLoadLimits: () => Promise.resolve({ limits: next, previous: next }),
    })
    await page.changeLoadLimits(next, LOAD)
    expect(seen.toasts.map(({ title, action }) => [title, action])).toEqual([
      [`The CPU limit is already set.`, undefined],
    ])
  })

  it(`shows why an Undo was refused under the row`, async () => {
    let refuse = false
    const { seen, page } = fakeEngine({
      setLoadLimits: (body) =>
        refuse
          ? Promise.reject(
            new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`),
          )
          : Promise.resolve({ limits: body.value, previous: body.expected }),
    })
    await page.changeLoadLimits({ pressure: 50 }, LOAD)
    refuse = true
    seen.toasts[0].action!.onAction()
    await settle()
    expect(page.loadLimitsMessage.value).toBe(`Only an admin changes the engine.`)
  })
})

describe(`A Limits page's live switches`, () => {
  it(`send the project and its new mode, and toast it`, async () => {
    const { seen, page } = fakeEngine()
    await page.changeLive(`shop`, true)
    await page.changeLive(`seed`, false)
    expect(seen.sent).toEqual([
      [`live`, { name: `shop`, live: true }],
      [`live`, { name: `seed`, live: false }],
    ])
    expect(seen.applied).toEqual([
      { name: `shop`, live: true },
      { name: `seed`, live: false },
    ])
    expect(seen.toasts.map(({ title }) => title)).toEqual([
      `Automation is on for shop.`,
      `Automation is off for seed.`,
    ])
  })

  it(`name a renamed project as its row does, and send its saved name`, async () => {
    engineProjectsStore.projects.value = [{
      name: `old-shop`,
      displayName: `shop`,
      live: false,
      leadLimit: 1,
      queued: 0,
      running: 0,
      needsYou: 0,
      account: null,
      group: null,
      spend7Micros: 0,
    }]
    try {
      const { seen, page } = fakeEngine()
      await page.changeLive(`old-shop`, true)
      expect(seen.sent).toEqual([[`live`, { name: `old-shop`, live: true }]])
      expect(seen.toasts.map(({ title }) => title)).toEqual([`Automation is on for shop.`])
      const limits = fakePage()
      await limits.page.changeLeadLimit(`old-shop`, 4, 3)
      expect(limits.seen.limitPuts).toEqual([[`old-shop`, { value: 4, expected: 3 }]])
      expect(limits.seen.toasts.map(({ title }) => title)).toEqual([
        `shop: lead limit set to 4.`,
      ])
    } finally {
      engineProjectsStore.reset()
    }
  })

  it(`show a refusal's words under that project only`, async () => {
    const { seen, page } = fakeEngine({
      setLive: () =>
        Promise.reject(new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`)),
    })
    await page.changeLive(`seed`, true)
    expect(page.liveMessage(`seed`).value).toBe(`Only an admin changes the engine.`)
    expect(page.liveMessage(`shop`).value).toBeNull()
    expect(seen.applied).toEqual([])
  })

  it(`after a lost connection keep the old mode and say to check it and try again`, async () => {
    const { seen, page } = fakeEngine({ setLive: () => Promise.reject(new Error(`offline`)) })
    await page.changeLive(`seed`, true)
    expect(page.liveMessage(`seed`).value).toBe(
      `Couldn't change Automation. Check your connection, then try again.`,
    )
    expect(seen.applied).toEqual([])
    expect(seen.toasts).toEqual([])
  })
})

describe(`A Limits page's accounts`, () => {
  it(`words a server fault on assigning an account to a group as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const page = createLimitsPage({
        setAccountGroup: () => Promise.reject(new RealtimeRequestError(code, `internal error`)),
        toast: () => {},
        removeToast: () => {},
        focusLeadLimit: () => {},
      })
      await page.assignAccount(`work`, `01a1cc62-8ac8-75b4-ba95-0229c4530fa1`, `Shop`)
      expect(page.assignMessage.value).toBe(SERVER_FAILED)
    }
  })
})

describe(`The Limits page's writes`, () => {
  it(`go only to this instance's same-origin operations, each with its own key`, async () => {
    const sent = await overHttp(() => Response.json({ result: {} }), async () => {
      await limitsEngineHttp.setCeiling({ value: 5, expected: 4 })
      await limitsLeadLimitHttp.setLeadLimit(`shop`, { value: 4, expected: 3 })
    })
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [`/api/call/engine.ceiling.set`, { value: 5, expected: 4 }],
      [`/api/call/engine.project.lead-limit`, { name: `shop`, value: 4, expected: 3 }],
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
          details: { code: `CHANGED`, current: path.includes(`ceiling`) ? 6 : 2 },
        },
      }, { status: 409 })
    const details: unknown[] = []
    const sent = await overHttp(conflict, async () => {
      for (
        const write of [
          () => limitsLeadLimitHttp.setLeadLimit(`shop`, { value: 1, expected: 0 }),
          () => limitsEngineHttp.setCeiling({ value: 3, expected: 4 }),
        ]
      ) {
        await write().catch((cause: RealtimeRequestError) => details.push(cause.details))
      }
    })
    expect(details).toEqual([{ code: `CHANGED`, current: 2 }, { code: `CHANGED`, current: 6 }])
    expect(sent.map(({ path }) => path)).toEqual([
      `/api/call/engine.project.lead-limit`,
      `/api/call/engine.ceiling.set`,
    ])
  })

  it(`send the pause, the ceiling, a live switch and the CPU limit to their own operations`, async () => {
    const END = `2026-11-30T18:30:00.000Z`
    const sent = await overHttp(() => Response.json({ result: {} }), async () => {
      await limitsEngineHttp.setPause({ value: `deploy freeze`, expected: null, until: END })
      await limitsEngineHttp.setCeiling({ value: 5, expected: 4 })
      await limitsEngineHttp.setLive({ name: `seed`, live: true })
      await limitsEngineHttp.setLoadLimits({ value: LOAD, expected: LOAD })
    })
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [`/api/call/engine.pause.set`, { value: `deploy freeze`, expected: null, until: END }],
      [`/api/call/engine.ceiling.set`, { value: 5, expected: 4 }],
      [`/api/call/engine.project.live`, { name: `seed`, live: true }],
      [`/api/call/engine.load_limits.set`, { value: LOAD, expected: LOAD }],
    ])
    for (const { key } of sent) expect(key).toMatch(UUID_V7)
  })

  it(`show a landed pause, ceiling, CPU limit and live switch in the projects read`, () => {
    engineProjectsStore.projects.value = [
      {
        name: `shop`,
        running: 0,
        leadLimit: 0,
        queued: 0,
        needsYou: 0,
        spend7Micros: 0,
        live: false,
        account: `personal`,
        group: null,
      },
      {
        name: `seed`,
        running: 0,
        leadLimit: 0,
        queued: 0,
        needsYou: 0,
        spend7Micros: 0,
        live: false,
        account: `personal`,
        group: null,
      },
    ]
    engineProjectsStore.engine.value = { pause: null, ceiling: 4 }
    try {
      limitsEngineHttp.applied({ pause: `deploy freeze` })
      limitsEngineHttp.applied({ ceiling: 6 })
      limitsEngineHttp.applied({ loadLimits: LOAD })
      limitsEngineHttp.applied({ name: `seed`, live: true })
      limitsEngineHttp.applied({ name: `gone`, live: true })
      expect(engineProjectsStore.engine.value).toEqual({
        pause: `deploy freeze`,
        ceiling: 6,
        loadLimits: LOAD,
      })
      expect(engineProjectsStore.projects.value?.map((row) => row.live)).toEqual([false, true])
    } finally {
      engineProjectsStore.reset()
    }
  })

  it(`show a landed lead limit in its own row of the projects read only`, () => {
    const rows: ProjectListRow[] = [
      {
        name: `shop`,
        running: 2,
        leadLimit: 3,
        queued: 0,
        needsYou: 0,
        spend7Micros: 0,
        live: false,
        account: `personal`,
        group: null,
      },
      {
        name: `seed`,
        running: 0,
        leadLimit: 0,
        queued: 0,
        needsYou: 0,
        spend7Micros: 0,
        live: false,
        account: `personal`,
        group: null,
      },
    ]
    engineProjectsStore.projects.value = rows
    try {
      limitsLeadLimitHttp.applied(`shop`, 5)
      expect(engineProjectsStore.projects.value?.map((row) => row.leadLimit)).toEqual([5, 0])
      limitsLeadLimitHttp.applied(`gone`, 7)
      expect(engineProjectsStore.projects.value?.map((row) => row.leadLimit)).toEqual([5, 0])
    } finally {
      engineProjectsStore.reset()
    }
  })

  it(`sends an account pause to engine.account_pause.set and applies it to that account only`, async () => {
    const END = `2026-11-30T18:30:00.000Z`
    const sent = await overHttp(() => Response.json({ result: {} }), async () => {
      await limitsEngineHttp.setAccountPause!({
        account: `alpha`,
        value: `Manual work`,
        expected: null,
        until: END,
      })
    })
    expect(sent.map(({ path, body }) => [path, body])).toEqual([
      [
        `/api/call/engine.account_pause.set`,
        { account: `alpha`, value: `Manual work`, expected: null, until: END },
      ],
    ])
    expect(sent[0].key).toMatch(UUID_V7)
    engineProjectsStore.accounts.value = [
      {
        name: `alpha`,
        signedIn: true,
        group: null,
        projects: [],
        usage: null,
        hold: null,
        pause: null,
      },
      {
        name: `beta`,
        signedIn: true,
        group: null,
        projects: [],
        usage: null,
        hold: null,
        pause: null,
      },
    ]
    try {
      limitsEngineHttp.applied({
        account: `alpha`,
        pause: { reason: `Manual work`, until: END },
      })
      expect(engineProjectsStore.accounts.value.map((a) => [a.name, a.pause])).toEqual([
        [`alpha`, { reason: `Manual work`, until: END }],
        [`beta`, null],
      ])
    } finally {
      engineProjectsStore.reset()
    }
  })

  it(`changeAccountPause toasts on pause/resume, refreshes on 409, and records per-account errors`, async () => {
    const END = `2026-11-30T18:30:00.000Z`
    const toasts: unknown[] = []
    const applied: unknown[] = []
    let refreshed = 0
    let mode: `ok` | `resume` | `conflict` | `fail` = `ok`
    const page = createLimitsPage({
      toast: (toast) => toasts.push(toast),
      removeToast: () => {},
      focusLeadLimit: () => {},
      engine: {
        ...limitsEngineHttp,
        setAccountPause: () => {
          if (mode === `ok`) {
            return Promise.resolve({ reason: `Manual work`, previous: null, until: END })
          }
          if (mode === `resume`) {
            return Promise.resolve({ reason: null, previous: `Manual work`, until: null })
          }
          if (mode === `conflict`) {
            return Promise.reject(
              new RealtimeRequestError(`conflict`, `Already paused.`, { current: `other` }),
            )
          }
          return Promise.reject(new RealtimeRequestError(`bad_request`, `Bad reason.`))
        },
        applied: (change) => applied.push(change),
        refresh: () => {
          refreshed++
        },
      },
    })
    await page.changeAccountPause(`alpha`, `Manual work`, null, END)
    expect(applied).toEqual([{ account: `alpha`, pause: { reason: `Manual work`, until: END } }])
    expect(toasts).toMatchObject([{
      id: LIMITS_ENGINE_TOAST,
      title: `alpha paused.`,
      body: `Manual work`,
      dataE2E: `limits-account-pause-toast`,
    }])

    mode = `resume`
    await page.changeAccountPause(`alpha`, null, was(`Manual work`), null)
    expect(applied.at(-1)).toEqual({ account: `alpha`, pause: null })
    expect(toasts.at(-1)).toMatchObject({
      title: `alpha resumed.`,
      dataE2E: `limits-account-pause-toast`,
    })

    mode = `conflict`
    await page.changeAccountPause(`alpha`, `mine`, null, null)
    expect(refreshed).toBe(1)
    expect(page.accountPauseMessage(`alpha`).value).toBe(`Already paused.`)
    expect(page.accountPauseMessage(`beta`).value).toBeNull()

    mode = `fail`
    await page.changeAccountPause(`alpha`, `x`, was(`other`), null)
    expect(page.accountPauseMessage(`alpha`).value).toBe(`Bad reason.`)
    expect(refreshed).toBe(1)
    page.dispose()
  })

  it(`changeAccountPause sends the reason and the end of the pause seen`, async () => {
    const sent: unknown[] = []
    const page = createLimitsPage({
      toast: () => {},
      removeToast: () => {},
      focusLeadLimit: () => {},
      engine: {
        ...limitsEngineHttp,
        setAccountPause: (body) => {
          sent.push(body)
          return Promise.reject(new Error(`not sent`))
        },
      },
    })
    const until = `2026-11-30T18:30:00.000Z`
    await page.changeAccountPause(`alpha`, null, { reason: `a`, until }, null)
    expect(sent).toEqual([
      { account: `alpha`, value: null, expected: `a`, expectedUntil: until, until: null },
    ])
    page.dispose()
  })
})
