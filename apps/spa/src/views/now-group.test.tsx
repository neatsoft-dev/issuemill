/**
 * Now, the rail's count and the decision dock, drawn as `AppShell` mounts them over the real
 * stores and a fake network, while the group changes: the heading, both lists, the counts and the
 * dock agree on one group, with no stale rows while the next group loads (spy4x/issuemill#1707).
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { type EngineOverview, needsYouCount, type WaitingRow } from "@domain/engine"
import { type User, UserRole } from "@domain/identity"
import { dockSetting } from "../state/decision-dock.ts"
import { engineAnswers } from "../state/engine-answers.ts"
import { engineOverviewStore, needsYouStore } from "../state/engine-overview.ts"
import { engineReads } from "../state/engine-reads.ts"
import { PrioritiesView } from "./PrioritiesView.tsx"
import { ProjectsView } from "./ProjectsView.tsx"
import { AllGroupsView } from "./AllGroupsView.tsx"
import { allGroupsStore, engineProjectsStore } from "../state/engine-projects.ts"
import { groupsStore } from "../state/groups.ts"
import { allMyGroups, nowGroup } from "../state/now-scope.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { DecisionDockView } from "./DecisionDockView.tsx"
import { NowView } from "./NowView.tsx"

const window = new Window({ url: `http://app.localhost/` })
const NAMES = [`window`, `document`, `location`, `history`, `fetch`, `ResizeObserver`] as const
const own = Object.fromEntries(
  NAMES.map((name) => [name, (globalThis as Record<string, unknown>)[name]]),
)
const ownNavigator = Object.getOwnPropertyDescriptor(globalThis, `navigator`)
const NOW = `2026-11-12T10:00:00.000Z`
const ALPHA = `01900000-0000-7000-8000-0000000000a1`
const BETA = `01900000-0000-7000-8000-0000000000a2`

const row = (n: number, title: string): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title,
  url: null,
  issue: `spy4x/seed#${n}`,
  runId: null,
  reason: ``,
  options: [{ label: `Ship today`, detail: `` }],
  context: ``,
  since: NOW,
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-0000000000b${n}`,
  answer: null,
})
const IN_ALPHA = row(1, `Alpha question?`)
const IN_BETA = row(2, `Beta question?`)

const overviewOf = (rows: WaitingRow[]): EngineOverview => ({
  now: NOW,
  project: null,
  repo: null,
  projects: [`seed`],
  banner: {
    now: NOW,
    paused: null,
    todayMicros: 0,
    limitsUsd: 200,
    held: [],
  },
  kpis: {
    merged7: 0,
    cost7Micros: 0,
    merged30: 0,
    cost30Micros: 0,
    runsToday: 0,
    runningNow: 0,
    failed7: 0,
  },
  runs: null,
  running: [],
  anyLeadLimit: true,
  leadLimit: null,
  spend7Micros: null,
  account: null,
  review: null,
  waiting: { rows, checkedAt: NOW, failures: [] },
  queue: null,
})

/** What the server holds: Alpha has one question, Beta none, every group both. */
const SERVER: Record<string, WaitingRow[]> = {
  [ALPHA]: [IN_ALPHA],
  [BETA]: [],
  all: [IN_ALPHA, IN_BETA],
}

/** Every overview read the page sent, answered only when the test says so. */
let asked: { group: string; answer: () => void }[] = []
let root: HTMLElement | null = null
let closers: (() => void)[] = []

beforeAll(() => {
  const network = (input: RequestInfo | URL) => {
    const group = new URL(String(input), `http://app.localhost`).searchParams.get(`group`)
    return new Promise<Response>((resolve) =>
      asked.push({
        group: group ?? `all`,
        answer: () => resolve(Response.json(overviewOf(SERVER[group ?? `all`]))),
      })
    )
  }
  Object.assign(globalThis, {
    window,
    document: window.document,
    location: window.location,
    history: window.history,
    fetch: network,
    ResizeObserver: window.ResizeObserver,
  })
  Object.defineProperty(globalThis, `navigator`, {
    value: { platform: `Linux x86_64`, onLine: true },
    configurable: true,
  })
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  for (const close of closers) close()
  closers = []
  asked = []
  engineAnswers.reset()
  for (const store of [engineOverviewStore, needsYouStore, engineProjectsStore]) store.reset()
  allMyGroups.value = false
  allGroupsStore.reset()
  selectionStore.reset()
  groupsStore.groups.value = []
  sessionState.value = { ...sessionState.value, user: null }
})

afterAll(async () => {
  Object.assign(globalThis, own)
  if (ownNavigator) Object.defineProperty(globalThis, `navigator`, ownNavigator)
  await window.happyDOM.close()
})

const group = (id: string, name: string) => ({ id, name } as (typeof groupsStore.groups.value)[0])

/** Draws Now and the dock with Alpha selected and the rail's store open, as `AppShell` does. */
async function mount(groups = [group(ALPHA, `Alpha`), group(BETA, `Beta`)]): Promise<void> {
  groupsStore.groups.value = groups
  selectionStore.groupId.value = ALPHA
  selectionStore.known.value = true
  sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.OPERATOR } as User }
  dockSetting.open.value = true
  closers.push(needsYouStore.open(null))
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  const { hook } = memoryLocation({ path: `/` })
  await act(() =>
    render(
      <Router hook={hook}>
        <NowView />
        <DecisionDockView />
      </Router>,
      root!,
    )
  )
}

/** Answers every read the page has sent and not yet had answered. */
async function answerAll(): Promise<void> {
  await act(async () => {
    for (const read of asked.splice(0)) read.answer()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

const text = (e2e: string) => document.querySelector(`[data-e2e=${e2e}]`)?.textContent
const needsRows = () =>
  [...document.querySelectorAll(`[data-e2e=now-needs-row]`)].map((r) => r.textContent ?? ``)
const dock = () => document.querySelector(`[data-e2e=dock-body]`)?.textContent ?? ``
const railCount = () => needsYouCount(needsYouStore.overview.value)
const allButton = () => document.querySelector<HTMLElement>(`[data-e2e=now-all-groups] button`)!

describe(`Now following the selected group`, () => {
  for (const store of [needsYouStore, engineProjectsStore]) {
    const page = store === needsYouStore ? `Now and the rail` : `Projects, Limits and Priorities`
    for (const selected of [ALPHA, null]) {
      it(`${page} wait through a refresh before reading ${selected ?? `all groups`}`, () => {
        closers.push(store.open())
        void store.refresh()
        expect(asked).toEqual([])
        selectionStore.groupId.value = selected
        selectionStore.known.value = true
        expect(asked.map((read) => read.group)).toEqual([selected ?? `all`])
      })
    }
  }

  it(`honours an explicit combined view before the saved selection arrives`, () => {
    groupsStore.groups.value = [group(ALPHA, `Alpha`), group(BETA, `Beta`)]
    closers.push(needsYouStore.open())
    allMyGroups.value = true
    expect(asked.map((read) => read.group)).toEqual([`all`])
  })

  it(`keeps the draft across groups but leaves Undo blank after an answer elsewhere`, async () => {
    await mount()
    await answerAll()
    engineAnswers.notes.set(IN_ALPHA.askId!, `Keep me`)
    for (const group of [BETA, ALPHA]) {
      await act(() => {
        selectionStore.groupId.value = group
      })
      await answerAll()
    }
    const note = () => document.querySelector<HTMLTextAreaElement>(`textarea`)?.value
    expect(note()).toBe(`Keep me`)

    engineAnswers.notes.set(IN_BETA.askId!, `Hidden draft`)
    const answer = { id: ALPHA, kind: `answer` as const, at: NOW, note: null, option: `Ship today` }
    await act(() => {
      needsYouStore.overview.value = overviewOf([{ ...IN_ALPHA, answer }, { ...IN_BETA, answer }])
    })
    await act(() => {
      needsYouStore.overview.value = overviewOf([IN_ALPHA, IN_BETA])
    })
    expect(dock()).toContain(`Alpha question?`)
    expect(note()).toBeUndefined()
    expect(engineAnswers.notes.get(IN_BETA.askId!)).toBeUndefined()
  })

  it(`shows one group's heading, rows, count and dock together, and none of them stale after a switch`, async () => {
    await mount()
    expect(asked.map((read) => read.group)).toEqual([ALPHA, ALPHA])
    await answerAll()
    expect(text(`now-title`)).toBe(`Now · ⁨Alpha⁩`)
    expect(needsRows().join()).toContain(`Alpha question?`)
    expect(railCount()).toBe(1)
    expect(dock()).toContain(`Alpha question?`)

    await act(() => {
      selectionStore.groupId.value = BETA
    })
    expect(text(`now-title`)).toBe(`Now · ⁨Beta⁩`)
    expect(needsRows()).toEqual([])
    expect(railCount()).toBe(0)
    expect(dock()).not.toContain(`Alpha question?`)
    expect(asked.map((read) => read.group)).toEqual([BETA])

    await answerAll()
    expect(text(`now-title`)).toBe(`Now · ⁨Beta⁩`)
    expect(needsRows()).toEqual([])
    expect(railCount()).toBe(0)
  })

  it(`sends one overview request for a hint`, async () => {
    await mount()
    await answerAll()

    const hinted = engineReads.refresh()
    expect(asked.map((read) => read.group)).toEqual([ALPHA])
    await answerAll()
    await hinted
  })

  it(`keeps an empty group empty until All my groups is pressed, then shows every group's rows`, async () => {
    await mount()
    await act(() => {
      selectionStore.groupId.value = BETA
    })
    await answerAll()
    expect(needsRows()).toEqual([])
    expect(allButton().getAttribute(`aria-pressed`)).toBe(`false`)

    await act(() => allButton().click())
    expect(text(`now-title`)).toBe(`Now · All my groups`)
    expect(needsRows()).toEqual([])
    await answerAll()
    expect(allButton().getAttribute(`aria-pressed`)).toBe(`true`)
    expect(needsRows().join()).toContain(`Alpha question?`)
    expect(needsRows().join()).toContain(`Beta question?`)
    expect(railCount()).toBe(2)
    expect(dock()).toContain(`question?`)
  })

  it(`follows the picker again, with All turned off, when another group is chosen`, async () => {
    await mount()
    await act(() => allButton().click())
    await answerAll()
    await act(() => {
      selectionStore.groupId.value = BETA
    })
    expect(allButton().getAttribute(`aria-pressed`)).toBe(`false`)
    expect(text(`now-title`)).toBe(`Now · ⁨Beta⁩`)
    expect(asked.map((read) => read.group)).toContain(BETA)
  })

  it(`keeps All my groups when moving to Projects and reads the picked group after switching`, async () => {
    await mount()
    await answerAll()
    await act(() => allButton().click())
    await answerAll()
    const { hook } = memoryLocation({ path: `/projects` })
    await act(() =>
      render(
        <Router hook={hook}>
          <ProjectsView />
        </Router>,
        root!,
      )
    )
    expect(
      document.querySelector(`[data-e2e=dashboard-groups] button`)?.getAttribute(`aria-pressed`),
    ).toBe(`true`)
    expect(asked.map((r) => r.group)).toContain(`all`)
    asked = []
    await act(() => {
      selectionStore.groupId.value = BETA
    })
    expect(text(`dashboard-groups`)).toContain(`Beta`)
    expect(asked.map((r) => r.group)).toContain(BETA)
  })

  it(`opens Limits for the selected account's group even if it was selected before All my groups`, async () => {
    await mount()
    await answerAll()
    await act(() => allButton().click())
    const { hook } = memoryLocation({ path: `/limits/groups` })
    await act(() =>
      render(
        <Router hook={hook}>
          <AllGroupsView />
        </Router>,
        root!,
      )
    )
    const alpha = { id: ALPHA, name: `Alpha` }
    await act(() => {
      allGroupsStore.projects.value = []
      allGroupsStore.engine.value = { pause: null, ceiling: 2 }
      allGroupsStore.groups.value = [{ ...alpha, accounts: [`main`] }]
      allGroupsStore.accounts.value = [{
        name: `main`,
        signedIn: true,
        group: alpha,
        projects: [],
        usage: null,
        hold: null,
      }]
    })
    expect(nowGroup.value).toBeNull()
    await act(() => document.querySelector<HTMLElement>(`[data-e2e=all-groups-row] a`)!.click())
    expect(nowGroup.value).toBe(ALPHA)
  })

  it(`shows only the selected group's projects and plans while keeping the full priorities read`, async () => {
    await mount()
    await answerAll()
    const { hook } = memoryLocation({ path: `/priorities` })
    sessionState.value = { ...sessionState.value, user: { id: 7, role: UserRole.ADMIN } as User }
    await act(() =>
      render(
        <Router hook={hook}>
          <PrioritiesView />
        </Router>,
        root!,
      )
    )
    await act(() => {
      engineProjectsStore.projects.value = [{
        name: `garden`,
        live: true,
        leadLimit: 1,
        queued: 0,
        running: 0,
        needsYou: 0,
        account: null,
        group: null,
        spend7Micros: 0,
      }]
      engineProjectsStore.engine.value = {
        pause: null,
        ceiling: 2,
        priorities: { order: [`garden`, `shop`], weights: { garden: 1, shop: 2 }, waitHours: 0 },
        plans: [`Garden`, `Shop`].map((repo) => ({
          repo: `acme/${repo}`,
          runId: ALPHA,
          endedAt: `2026-11-01T00:00:00Z`,
          order: [`acme/shop#4`],
        })),
      }
    })
    expect(text(`priorities-list`)).toContain(`garden`)
    expect(text(`priorities-list`)).not.toContain(`shop`)
    expect(text(`priorities-plans`)).toContain(`acme/Garden`)
    expect(text(`priorities-plans`)).not.toContain(`acme/Shop`)
    expect(text(`priorities-plans`)).not.toContain(`acme/shop#4`)
    expect(engineProjectsStore.engine.value?.priorities?.order).toEqual([`garden`, `shop`])
    await act(() => {
      engineProjectsStore.projects.value = engineProjectsStore.projects.value!
        .map((row) => ({ ...row, displayName: `orchard` }))
    })
    expect(text(`priorities-name`)).toBe(`orchard`)
    const planned = (order: string[]) =>
      act(() => {
        engineProjectsStore.engine.value = {
          ...engineProjectsStore.engine.value!,
          priorities: { order, weights: {}, waitHours: 0 },
          plans: [{
            repo: `acme/Orchard`,
            runId: ALPHA,
            endedAt: `2026-11-01T00:00:00Z`,
            order: [`acme/orchard#4`],
          }],
        }
      })
    await planned([`garden`, `shop`])
    expect(text(`priorities-plans`)).toContain(`acme/Orchard`)
    expect(text(`priorities-plans`)).toContain(`acme/orchard#4`)
    // Another project outside the group has that name, so the plan may be its.
    await planned([`garden`, `orchard`])
    expect(text(`priorities-plans`)).not.toContain(`acme/Orchard`)
    await act(() => {
      engineProjectsStore.engine.value = {
        ...engineProjectsStore.engine.value!,
        priorities: {
          order: [`garden`, `shop`, `GARDEN`],
          weights: { garden: 1, shop: 2, GARDEN: 3 },
          waitHours: 0,
        },
        plans: [`garden`, `Garden`, `GARDEN`].map((repo) => ({
          repo: `acme/${repo}`,
          runId: ALPHA,
          endedAt: `2026-11-01T00:00:00Z`,
          order: [`acme/garden#1`, `acme/Garden#2`, `acme/GARDEN#3`],
        })),
      }
    })
    expect(text(`priorities-list`)).not.toContain(`GARDEN`)
    expect(text(`priorities-plans`)).toContain(`acme/garden#1`)
    expect(text(`priorities-plans`)).not.toContain(`acme/Garden`)
    expect(text(`priorities-plans`)).not.toContain(`acme/GARDEN`)
    await act(() =>
      document.querySelector<HTMLElement>(
        `[data-e2e=priorities-list] button[aria-label="Increase"]`,
      )!.click()
    )
    expect(text(`priorities-save`)).toBe(`Save`)
    const projects = engineProjectsStore.projects.value!
    await act(() => {
      engineProjectsStore.projects.value = [{ ...projects[0], name: `shop` }]
    })
    expect(text(`priorities-save`)).toBeUndefined()
    expect(text(`priorities-hidden`)).toContain(`All my groups`)
    await act(() => {
      engineProjectsStore.projects.value = projects
    })
    expect(text(`priorities-save`)).toBe(`Save`)
  })

  it(`shows no toggle for a person with one group`, async () => {
    await mount([group(ALPHA, `Alpha`)])
    expect(document.querySelector(`[data-e2e=now-all-groups]`)).toBeNull()
    expect(text(`now-title`)).toBe(`Now · ⁨Alpha⁩`)
  })
})
