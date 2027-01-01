/**
 * The Limits page draws its Pushes group, and reads the push state, for an administrator only: the
 * API refuses an operator, since the topic is enough to subscribe on a public ntfy server
 * (spy4x/issuemill#905). The view is drawn in a happy-dom page with its stores' opens stubbed.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Toastr } from "@spy4x/preact-ui/toastr"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type User, UserRole } from "@domain/identity"
import { groupLimitEdit } from "@ui/limits-screen.tsx"
import { engineProjectsStore } from "../state/engine-projects.ts"
import { enginePushesStore } from "../state/engine-pushes.ts"
import { groupLimitHttp } from "../state/group-limit-actions.ts"
import { createLimitsPage, limitsEngineHttp } from "../state/limits-actions.ts"
import { sessionState } from "../state/session.ts"
import { toasts } from "../state/toasts.ts"
import { LimitsView } from "./LimitsView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [
  `window`,
  `document`,
  `location`,
  `history`,
  `fetch`,
  `getComputedStyle`,
  `ResizeObserver`,
] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
let root: HTMLElement | null = null

beforeAll(() => {
  // Any read the view starts besides the stubbed ones is refused, so none reaches a server.
  const refuse = () => Promise.resolve(Response.json({ error: { code: `NO` } }, { status: 503 }))
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: refuse,
    // The open dialog's scroll lock reads it.
    getComputedStyle: window.getComputedStyle.bind(window),
    // Without it the toast stack throws as it draws, and no toast starts its countdown.
    ResizeObserver: window.ResizeObserver,
  })
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  sessionState.value = { ...sessionState.value, user: null }
  engineProjectsStore.reset()
  enginePushesStore.reset()
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

/** Draws Limits for a person of `role`; answers how often the push state was opened for reading. */
async function limitsAs(role: UserRole): Promise<number> {
  const projectsOpen = engineProjectsStore.open
  const pushesOpen = enginePushesStore.open
  let pushReads = 0
  engineProjectsStore.open = () => () => {}
  enginePushesStore.open = () => {
    pushReads++
    return () => {}
  }
  try {
    sessionState.value = { ...sessionState.value, user: { id: 7, role } as User }
    engineProjectsStore.projects.value = []
    engineProjectsStore.engine.value = {
      pause: null,
      pauseUntil: null,
      ceiling: 4,
      loadLimits: undefined,
      priorities: undefined,
      plans: undefined,
    } as never
    enginePushesStore.status.value = { state: null, test: null }
    root = window.document.createElement(`div`) as unknown as HTMLElement
    window.document.body.appendChild(root as never)
    const { hook } = memoryLocation({ path: `/limits` })
    await act(() =>
      render(
        <Router hook={hook}>
          <LimitsView />
        </Router>,
        root!,
      )
    )
    return pushReads
  } finally {
    engineProjectsStore.open = projectsOpen
    enginePushesStore.open = pushesOpen
  }
}

const Notifications = () => <Toastr toasts={toasts.list.value} onDismiss={toasts.remove} />

it(`a ceiling change nine seconds later gets ten full seconds to Undo`, async () => {
  using time = new FakeTime()
  const page = createLimitsPage({
    engine: {
      ...limitsEngineHttp,
      setCeiling: ({ value, expected }) => Promise.resolve({ ceiling: value, previous: expected }),
    },
    toast: toasts.success,
    removeToast: toasts.remove,
  })
  try {
    root = document.createElement(`div`)
    await act(() => render(<Notifications />, root!))
    const toast = () => root!.querySelector(`[data-e2e=limits-ceiling-toast]`)
    await act(() => page.changeCeiling(5, 4))
    expect(toast()?.textContent).toContain(`Lead ceiling set to 5.`)
    await act(() => time.tick(9_000))
    await act(() => page.changeCeiling(6, 5))
    expect(toast()?.textContent).toContain(`Lead ceiling set to 6.`)
    await act(() => time.tick(9_999))
    expect(toast()?.querySelector(`[data-e2e=limits-ceiling-undo]`)).toBeTruthy()
    await act(() => time.tick(1))
    // A plain value: printing a found element overflows the stack.
    expect(toast() === null).toBe(true)
  } finally {
    page.dispose()
  }
})

const pushesGroup = () => window.document.querySelector(`[data-e2e="limits-pushes"]`)

const click = (e2e: string) =>
  act(() => {
    ;(window.document.querySelector(`[data-e2e="${e2e}"]`) as unknown as HTMLElement).click()
  })

it(`Undo restores the opening group limit even when a newer read arrived during editing`, async () => {
  const group = `clients`
  const row = { id: group, name: `Clients`, limitUsd: 300, todayMicros: 0 }
  const sent: unknown[] = []
  let undo: (() => void) | undefined
  const { setGroupLimit, toasts } = groupLimitHttp
  groupLimitHttp.setGroupLimit = (body) => {
    sent.push(body)
    return Promise.resolve({ group, limitUsd: body.value, previous: body.expected, todayMicros: 0 })
  }
  groupLimitHttp.toasts = {
    ...toasts,
    success: (toast) => {
      undo = toast.action?.onAction
      return ``
    },
  }
  try {
    await limitsAs(UserRole.ADMIN)
    const selector = `[data-e2e="${groupLimitEdit(group)}"]`
    await act(() => {
      engineProjectsStore.groupLimits.value = [row]
    })
    await act(() => root!.querySelector<HTMLButtonElement>(`${selector} button`)!.click())
    await act(() => groupLimitHttp.applied(group, 200))
    const input = root!.querySelector<HTMLInputElement>(`${selector} input`)!
    input.value = `150`
    await act(() => input.blur())
    await act(() => undo!())
    expect(sent).toEqual([
      { group, value: 150, expected: 300 },
      { group, value: 300, expected: 150 },
    ])
  } finally {
    Object.assign(groupLimitHttp, { setGroupLimit, toasts })
  }
})

describe(`The Limits page's pause confirmed after it changed`, () => {
  const OPENED = `2026-11-30T18:30:00.000Z`
  const LIVE = `2026-11-30T19:30:00.000Z`
  const paused = (reason: string, until: string) => {
    engineProjectsStore.engine.value = { pause: reason, pauseUntil: until, ceiling: 4 } as never
    engineProjectsStore.accounts.value = [{
      name: `personal`,
      signedIn: true,
      group: null,
      projects: [],
      usage: null,
      hold: null,
      pause: { reason, until },
      week: null,
    }] as never
  }

  /** Opens Resume from `button`, changes the live pause, confirms; answers the body sent. */
  async function sentBy(button: string) {
    const sent: unknown[] = []
    const { setPause, setAccountPause } = limitsEngineHttp
    const record = (body: unknown) => {
      sent.push(body)
      return Promise.reject(new Error(`not sent`))
    }
    limitsEngineHttp.setPause = record
    limitsEngineHttp.setAccountPause = record
    try {
      await limitsAs(UserRole.ADMIN)
      await act(() => paused(`a`, OPENED))
      await click(button)
      await act(() => paused(`b`, LIVE))
      await click(`limits-dialog-confirm`)
      return sent
    } finally {
      Object.assign(limitsEngineHttp, { setPause, setAccountPause })
    }
  }

  it(`sends the engine pause the dialog opened on`, async () => {
    expect(await sentBy(`limits-pause`)).toEqual([
      { value: null, expected: `a`, expectedUntil: OPENED, until: null },
    ])
  })

  it(`sends the account pause the dialog opened on`, async () => {
    expect(await sentBy(`limits-account-pause-personal`)).toEqual([
      { account: `personal`, value: null, expected: `a`, expectedUntil: OPENED, until: null },
    ])
  })
})

describe(`The Limits page by role`, () => {
  it(`reads and shows Pushes and links to Edit priorities for an administrator`, async () => {
    expect(await limitsAs(UserRole.ADMIN)).toBe(1)
    expect(pushesGroup()).not.toBeNull()
    expect(root!.querySelector(`a[href="/priorities"]`)?.textContent).toBe(`Edit priorities`)
  })

  it(`skips reading and showing Pushes and links to View priorities for an operator`, async () => {
    expect(await limitsAs(UserRole.OPERATOR)).toBe(0)
    expect(window.document.querySelector(`[data-e2e="limits-engine"]`)).not.toBeNull()
    expect(pushesGroup() === null).toBe(true)
    expect(root!.querySelector(`a[href="/priorities"]`)?.textContent).toBe(`View priorities`)
  })
})
