/**
 * Projects, `ProjectsScreen`, in a happy-dom page: the rows and their facts, a zero left out, a
 * lead limit of 0 read as Unlimited, the row link and `j`/`k`/Enter, Add project, and the loading, error
 * and empty states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { ProjectListRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createFormatters } from "@spy4x/time/format"
import { ARABIC, ENGLISH } from "./shell/i18n-testing.ts"
import { PROJECTS_TEXT, ProjectsScreen, type ProjectsScreenProps } from "./projects-screen.tsx"
import { projectPath } from "./shell/progressive.tsx"
import { LOADING_DELAY_MS as SKELETON_DELAY_MS } from "./notes/notes-screen.tsx"

const PERSONAL = { id: `01900000-0000-7000-8000-0000000000a1`, name: `Personal` }

const row = (name: string, over: Partial<ProjectListRow> = {}): ProjectListRow => ({
  name,
  running: 0,
  leadLimit: 0,
  queued: 0,
  needsYou: 0,
  spend7Micros: 0,
  live: false,
  group: PERSONAL,
  ...over,
})

const PROJECTS: ProjectListRow[] = [
  row(`shop`, { running: 2, leadLimit: 3, queued: 7, needsYou: 1, spend7Micros: 112_000_000 }),
  row(`seed`, { running: 1, leadLimit: 0, spend7Micros: 4_500_000 }),
  row(`zond`),
  row(`a b#c`, { leadLimit: 1 }),
]

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    getComputedStyle: window.getComputedStyle.bind(window),
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

const formats = createFormatters({ locale: `en-GB`, timeZone: `UTC` })

interface Calls {
  navigated: string[]
  retried: number
}

/** Mounts the page in English, or in the language of `translator`, as the SPA's provider gives. */
async function mount(
  props: Partial<ProjectsScreenProps> = {},
  translator = ENGLISH,
): Promise<Calls> {
  const calls: Calls = { navigated: [], retried: 0 }
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() =>
    render(
      <I18nContext.Provider value={translator}>
        <FormatContext.Provider value={formats}>
          <ProjectsScreen
            online
            canEdit
            leadLimitOf={() => ({ value: null, message: null })}
            onLeadLimit={() => {}}
            liveMessageOf={() => null}
            onLive={() => Promise.resolve()}
            projects={PROJECTS}
            failure={null}
            onRetry={() => calls.retried++}
            projectHref={projectPath}
            navigate={(href) => calls.navigated.push(href)}
            {...props}
          />
        </FormatContext.Provider>
      </I18nContext.Provider>,
      root!,
    )
  )
  return calls
}

const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const rows = () => [...document.querySelectorAll(`[data-e2e="projects-row"]`)]
/** Each row's cells' text, the Project cell left out: strings, never nodes. */
const cells = () =>
  rows().map((tr) => [...tr.querySelectorAll(`td`)].slice(1, -1).map((td) => td.textContent ?? ``))
const metas = () =>
  rows().map((tr) =>
    [...tr.querySelector(`[data-e2e="projects-row-meta"]`)!.children].map((part) =>
      part.textContent
    )
  )
const focused = () => document.activeElement?.getAttribute(`data-e2e`) ?? null

/** Presses a key as a keyboard with `code` under it would. */
async function press(key: string, code: string) {
  await act(() => {
    document.body.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

describe(`Projects' rows`, () => {
  it(`lists each project in the API's order, with its load, queue, needs-you and spend`, async () => {
    await mount()
    expect(rows().map((tr) => tr.querySelector(`[data-e2e="projects-row-link"]`)?.textContent))
      .toEqual([`shop`, `seed`, `zond`, `a b#c`])
    expect(cells()[0]).toEqual([`Personal`, `2 of 3 running`, `7`, `1`, `$112`])
    expect(metas()[0]).toEqual([`2 of 3 running`, `Personal`, `7 queued`, `1 needs you`, `$112`])
    expect(document.querySelector(`[data-e2e="projects-row-account"]`)).toBeNull()
  })

  it(`shows active counts even when there is no project cap`, async () => {
    await mount()
    expect(cells()[1][1]).toBe(`1 running`)
    expect(cells()[2][1]).toBe(`0 running`)
    expect(cells()[3][1]).toBe(`0 of 1 running`)
  })

  it(`preserves localized running counts and chooses the plural by number`, async () => {
    expect(PROJECTS_TEXT.load(`٠`, null)).toBe(`٠ running`)
    expect(PROJECTS_TEXT.load(`١`, null)).toBe(`١ running`)
    expect(PROJECTS_TEXT.needsYouCount(1, `١`)).toBe(`١ needs you`)
    expect(PROJECTS_TEXT.needsYouCount(2, `٢`)).toBe(`٢ need you`)
  })

  it(`leaves a zero queue, needs-you or spend out instead of writing 0`, async () => {
    await mount()
    expect(cells()[2]).toEqual([`Personal`, `0 running`, ``, ``, ``])
    expect(metas()[2]).toEqual([`0 running`, `Personal`])
    expect(metas()[1]).toEqual([`1 running`, `Personal`, `$4.50`])
  })

  it(`wraps the name and every fact in bdi, so a right-to-left page keeps their order`, async () => {
    await mount()
    const meta = one(`projects-row-meta`)!
    expect([...meta.children].every((part) => part.tagName === `BDI`)).toBe(true)
    expect(one(`projects-row-link`)!.firstElementChild?.tagName).toBe(`BDI`)
    expect(rows()[0].querySelectorAll(`td bdi`).length).toBeGreaterThanOrEqual(8)
  })

  it(`shows the active group alone with no leading separator`, async () => {
    const team = { id: `01900000-0000-7000-8000-0000000000a2`, name: `Team` }
    await mount({
      projects: [row(`shop`, { group: team, live: true })],
    })
    expect(cells()[0][0]).toBe(`Team`)
    expect(metas()[0][1]).toBe(`Team`)
    expect(rows()[0].querySelector(`th, td`)?.textContent).not.toContain(` · `)
    const groupNodes = [...rows()[0].querySelectorAll(`[data-e2e="projects-row-group"]`)]
    expect(groupNodes).toHaveLength(2)
    // Preact sets `translate={false}` as a DOM property, which happy-dom omits; e2e/projects.e2e.ts
    // asserts `translate="no"` in Chromium.
    for (const node of groupNodes) {
      expect(node.tagName).toBe(`BDI`)
      expect(node.textContent).toBe(`Team`)
    }
    expect(one(`limits-row`)?.querySelector(`[role="switch"]`)?.getAttribute(`aria-checked`))
      .toBe(`true`)
  })

  for (
    const [role, action] of [
      [`admin`, `Open the project to choose a group.`],
      [`reader`, `Ask an admin to choose a group.`],
    ] as const
  ) {
    it(
      `explains a missing group to ${
        role === `admin` ? `an admin` : `a reader`
      } without translate="no"`,
      async () => {
        await mount({
          canEdit: role === `admin`,
          projects: [
            row(`shop`, { group: PERSONAL }),
            row(`orphan`, { group: null }),
          ],
        })
        const expected = [
          `Personal`,
          `No active group. New runs can’t start. ${action}`,
        ]
        expect(cells().map((cell) => cell[0])).toEqual(expected)
        expect(metas().map((meta) => meta[1])).toEqual(expected)
        const orphanGroups = [...rows()[1].querySelectorAll(`[data-e2e="projects-row-group"]`)]
        expect(orphanGroups).toHaveLength(2)
        for (const node of orphanGroups) {
          expect(node.tagName).toBe(`BDI`)
          expect(node.getAttribute(`translate`)).toBeNull()
          expect(node.querySelector(`.text-danger`)?.textContent).toBe(
            `No active group. New runs can’t start.`,
          )
        }
        expect(rows()[1].querySelectorAll(`[data-e2e="projects-row-group"] a`)).toHaveLength(0)
      },
    )
  }

  it(`replaces the group element when a project transitions between a named group and none`, async () => {
    const team = { id: `01900000-0000-7000-8000-0000000000a2`, name: `Team` }
    root = document.createElement(`div`)
    document.body.append(root)
    const rerender = async (projects: ProjectListRow[]) => {
      await act(() =>
        render(
          <I18nContext.Provider value={ENGLISH}>
            <FormatContext.Provider value={formats}>
              <ProjectsScreen
                online
                canEdit
                leadLimitOf={() => ({ value: null, message: null })}
                onLeadLimit={() => {}}
                liveMessageOf={() => null}
                onLive={() => Promise.resolve()}
                projects={projects}
                failure={null}
                onRetry={() => {}}
                projectHref={projectPath}
                navigate={() => {}}
              />
            </FormatContext.Provider>
          </I18nContext.Provider>,
          root!,
        )
      )
    }
    const groupNodes = () =>
      [...rows()[0].querySelectorAll(`[data-e2e="projects-row-group"]`)] as HTMLElement[]

    // Named group -> missing group: fresh <bdi> without reusing the translate={false} node.
    // happy-dom omits HTMLElement.prototype.translate, so node identity guards the bug here;
    // e2e/projects.e2e.ts asserts `translate="no"` is absent in Chromium.
    await rerender([row(`shop`, { group: PERSONAL })])
    const namedNodes = groupNodes()
    expect(namedNodes).toHaveLength(2)
    for (const node of namedNodes) {
      expect(node.tagName).toBe(`BDI`)
      expect(node.textContent).toBe(`Personal`)
    }

    await rerender([row(`shop`, { group: null })])
    const missingNodes = groupNodes()
    expect(missingNodes).toHaveLength(2)
    for (let i = 0; i < missingNodes.length; i++) {
      const node = missingNodes[i]
      expect(node.tagName).toBe(`BDI`)
      expect(node).not.toBe(namedNodes[i])
      expect(node.getAttribute(`translate`)).toBeNull()
      expect(node.textContent).toBe(
        `No active group. New runs can’t start. Open the project to choose a group.`,
      )
    }

    // Missing group -> named group: fresh <bdi> with the group name.
    await rerender([row(`shop`, { group: PERSONAL })])
    const restoredNodes = groupNodes()
    expect(restoredNodes).toHaveLength(2)
    for (let i = 0; i < restoredNodes.length; i++) {
      const node = restoredNodes[i]
      expect(node.tagName).toBe(`BDI`)
      expect(node).not.toBe(missingNodes[i])
      expect(node.textContent).toBe(`Personal`)
    }

    // Named group A -> named group B: updates text on the named branch.
    await rerender([row(`shop`, { group: team })])
    const teamNodes = groupNodes()
    expect(teamNodes).toHaveLength(2)
    for (const node of teamNodes) {
      expect(node.tagName).toBe(`BDI`)
      expect(node.textContent).toBe(`Team`)
    }
  })

  it(`shows a renamed project's current name while its link and switch keep the saved one`, async () => {
    const changed: [string, boolean][] = []
    const limits: [string, number, number][] = []
    await mount({
      projects: [row(`old-shop`, { displayName: `shop`, leadLimit: 2 })],
      onLive: (name, live) => Promise.resolve(void changed.push([name, live])),
      onLeadLimit: (...change) => limits.push(change),
    })
    const link = one(`projects-row-link`)
    expect(link?.textContent).toBe(`shop`)
    expect(link?.getAttribute(`href`)).toBe(projectPath(`old-shop`))
    expect(rows()[0].innerHTML).toContain(`aria-label="Automation: shop"`)
    expect(rows()[0].textContent).not.toContain(`old-shop`)
    await act(() => {
      rows()[0].querySelector(`[role="spinbutton"]`)!.dispatchEvent(
        new window.KeyboardEvent(`keydown`, { key: `ArrowUp`, bubbles: true }) as unknown as Event,
      )
    })
    expect(limits).toEqual([[`old-shop`, 3, 2]])
    await act(() => rows()[0].querySelector<HTMLElement>(`[role="switch"]`)!.click())
    expect(one(`limits-live-dialog`)?.textContent).toContain(`shop`)
    expect(one(`limits-live-dialog`)?.textContent).not.toContain(`old-shop`)
    await act(() => (one(`limits-dialog-confirm`) as HTMLElement).click())
    expect(changed).toEqual([[`old-shop`, true]])
  })

  it(`links the project name alone, leaving the controls outside the link`, async () => {
    const calls = await mount()
    const links = [...document.querySelectorAll(`[data-e2e="projects-row-link"]`)]
    expect(links[3].getAttribute(`href`)).toBe(`/projects/a%20b%23c`)
    expect(links[0].textContent).toBe(`shop`)
    await act(() => (links[0] as unknown as HTMLElement).click())
    expect(calls.navigated).toEqual([`/projects/shop`])
  })

  it(`j and k move the highlight and Enter opens that project`, async () => {
    const calls = await mount()
    const current = () => rows().findIndex((tr) => tr.getAttribute(`aria-current`) === `true`)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`j`, `KeyJ`)
    await press(`k`, `KeyK`)
    expect(current()).toBe(1)
    await press(`Enter`, `Enter`)
    expect(calls.navigated).toEqual([`/projects/seed`])
  })

  it(`leaves j and k alone while single keys are off`, async () => {
    const calls = await mount({ singleKeys: false })
    await press(`j`, `KeyJ`)
    await press(`Enter`, `Enter`)
    expect(rows().every((tr) => tr.getAttribute(`aria-current`) !== `true`)).toBe(true)
    expect(calls.navigated).toEqual([])
  })

  it(`offers Add project as the one action of a page with one h1, and the link takes focus`, async () => {
    const calls = await mount()
    const add = one(`project-add-open`) as unknown as HTMLElement
    expect(add.getAttribute(`href`)).toBe(`/projects/new`)
    expect(add.textContent).toContain(`Add project`)
    add.focus()
    expect(focused()).toBe(`project-add-open`)
    await act(() => add.click())
    expect(calls.navigated).toEqual([`/projects/new`])
    expect(document.querySelectorAll(`h1`).length).toBe(1)
    expect(document.querySelector(`h1`)?.textContent).toBe(PROJECTS_TEXT.title)
  })
})

describe(`Projects' states`, () => {
  it(`says the projects shown are a copy, with the time it was taken, even while online`, async () => {
    using _time = new FakeTime(`2026-11-12T10:00:00.000Z`)
    await mount({ readAt: `2026-11-12T10:00:00.000Z`, failure: `unreachable` })
    expect(one(`projects-offline`)?.textContent).toBe(
      `Not live: showing projects as of 10:00. Live updates resume once the server answers.`,
    )
    expect(rows().length).toBe(PROJECTS.length)
    expect(one(`projects-error`)).toBeNull()
    await act(() => render(null, root!))
    await mount({ readAt: null })
    expect(one(`projects-offline`)).toBeNull()
  })

  it(`says the projects shown are a copy in Arabic, with the time in the sentence`, async () => {
    using _time = new FakeTime(`2026-11-12T10:00:00.000Z`)
    await mount({ readAt: `2026-11-12T10:00:00.000Z`, failure: `unreachable` }, ARABIC)
    const notice = one(`projects-offline`)?.textContent
    expect(notice).toBe(ARABIC.t(`OfflineCopy.projects`, { time: `10:00` }))
    expect(notice).not.toContain(`Not live`)
  })

  it(`shows nothing for 300 ms while loading, then a skeleton`, async () => {
    using time = new FakeTime()
    await mount({ projects: null })
    expect(one(`projects-loading`)?.children.length).toBe(0)
    await act(() => time.tick(SKELETON_DELAY_MS - 1))
    expect(one(`projects-loading`)?.children.length).toBe(0)
    await act(() => time.tick(1))
    expect(one(`projects-loading`)?.children.length).toBeGreaterThan(0)
  })

  it(`says the server could not be reached, and its focusable Try again reads again`, async () => {
    const calls = await mount({ projects: null, failure: `unreachable` })
    expect(one(`projects-error`)?.textContent).toContain(PROJECTS_TEXT.error)
    expect(one(`projects-error`)?.textContent).not.toContain(PROJECTS_TEXT.refused)
    const retry = one(`projects-error`)!.querySelector(`button`) as unknown as HTMLElement
    retry.focus()
    expect(document.activeElement?.textContent).toBe(PROJECTS_TEXT.retry)
    await act(() => retry.click())
    expect(calls.retried).toBe(1)
  })

  it(`says the server refused, not the connection, when the read was refused`, async () => {
    await mount({ projects: null, failure: `refused` })
    expect(one(`projects-error`)?.textContent).toContain(PROJECTS_TEXT.refused)
    expect(one(`projects-error`)?.textContent).not.toContain(`Check your connection`)
  })

  it(`offers no Add project after a refusal, before any rows or over them, the box lined up with Try again`, async () => {
    await mount({ projects: null, failure: `refused` })
    expect(one(`projects-error`)?.querySelector(`button`)?.textContent).toBe(PROJECTS_TEXT.retry)
    expect(one(`projects-error`)?.querySelector(`[role="alert"]`)?.className).toContain(
      `text-start`,
    )
    expect(one(`project-add-open`)).toBeNull()
    await act(() => render(null, root!))
    await mount({ failure: `refused` })
    expect(rows()).toHaveLength(4)
    expect(one(`projects-error`)?.textContent).toContain(PROJECTS_TEXT.refused)
    expect(one(`project-add-open`)).toBeNull()
    await act(() => render(null, root!))
    await mount({ projects: [], failure: `refused` })
    expect(one(`projects-empty`)).not.toBeNull()
    expect(one(`projects-empty-add`)).toBeNull()
    expect(one(`project-add-open`)).toBeNull()
  })

  it(`keeps Add project when the server could not be reached`, async () => {
    await mount({ projects: null, failure: `unreachable` })
    expect(one(`projects-error`)?.querySelector(`button`)?.textContent).toBe(PROJECTS_TEXT.retry)
    expect(one(`project-add-open`)).not.toBeNull()
    await act(() => render(null, root!))
    await mount({ projects: [], failure: `unreachable` })
    expect(one(`projects-empty-add`)).not.toBeNull()
  })

  it(`keeps the rows shown when a later read fails`, async () => {
    await mount({ failure: `unreachable` })
    expect(one(`projects-error`)).not.toBeNull()
    expect(rows()).toHaveLength(4)
  })

  it(`says no project exists yet and offers Add project, outside any table`, async () => {
    const calls = await mount({ projects: [] })
    expect(one(`projects-empty`)?.textContent).toContain(PROJECTS_TEXT.emptyTitle)
    expect(one(`projects-empty`)?.textContent).toContain(PROJECTS_TEXT.emptyBody)
    expect(document.querySelector(`table`)).toBeNull()
    await act(() => (one(`projects-empty-add`) as unknown as HTMLElement).click())
    expect(calls.navigated).toEqual([`/projects/new`])
  })
})
