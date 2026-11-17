/**
 * The Limits page, `LimitsScreen`, in a happy-dom page: the budget's field (typing, Enter, Escape,
 * a refused text, a conflict), each project's stepper, `j` and `k`, and the loading, error, empty
 * and offline states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { ProjectListRow } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  BUDGET_EDIT,
  leadLimitId,
  LIMITS_OFFLINE_ID,
  LimitsScreen,
  type LimitsScreenProps,
} from "./limits-screen.tsx"
import { BUDGET_TEXT } from "./budget-field.tsx"

const row = (over: Partial<ProjectListRow> = {}): ProjectListRow => ({
  name: `financy`,
  running: 2,
  leadLimit: 3,
  queued: 0,
  needsYou: 0,
  spend7Micros: 0,
  ...over,
})

const PROJECTS = [row(), row({ name: `seed`, running: 0, leadLimit: 0 })]

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  location: globalThis.location,
  HTMLElement: globalThis.HTMLElement,
  Event: globalThis.Event,
  getComputedStyle: globalThis.getComputedStyle,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    location: window.location,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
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
  budgets: number[]
  limits: [string, number][]
  retried: { budget: number; projects: number }
}

/** Renders the page with `props` over the defaults; a second call re-renders the same root. */
async function mount(
  props: Partial<LimitsScreenProps> = {},
  calls: Calls = { budgets: [], limits: [], retried: { budget: 0, projects: 0 } },
): Promise<Calls> {
  if (!root) {
    root = document.createElement(`div`)
    document.body.append(root)
  }
  await act(() =>
    render(
      <FormatContext.Provider value={formats}>
        <LimitsScreen
          budget={{ budgetUsd: 300, todayMicros: 42_000_000 }}
          budgetError={null}
          onRetryBudget={() => calls.retried.budget++}
          onBudget={(next) => {
            calls.budgets.push(next)
            return Promise.resolve(null)
          }}
          projects={PROJECTS}
          projectsError={null}
          onRetryProjects={() => calls.retried.projects++}
          leadLimitOf={() => ({ value: null, message: null })}
          onLeadLimit={(name, next) => calls.limits.push([name, next])}
          online
          projectHref={(name) => `/projects/${name}`}
          navigate={() => {}}
          {...props}
        />
      </FormatContext.Provider>,
      root!,
    )
  )
  return calls
}

const all = (e2e: string) => [...document.querySelectorAll(`[data-e2e="${e2e}"]`)]
const one = (e2e: string) => document.querySelector(`[data-e2e="${e2e}"]`)
const text = (e2e: string) => (one(e2e)?.textContent ?? ``).replace(/\s+/g, ` `).trim()
const editButton = () =>
  document.querySelector<HTMLButtonElement>(`[data-e2e="${BUDGET_EDIT}"] button`)
const field = () => document.querySelector<HTMLInputElement>(`[data-e2e="${BUDGET_EDIT}"] input`)
const stepper = (name: string) => document.getElementById(leadLimitId(name))
/**
 * An element's name, so a focus check compares short strings: comparing happy-dom elements makes
 * a failing assertion print the whole DOM, which runs for minutes.
 */
const nameOf = (element: Element | null | undefined) =>
  element ? element.getAttribute(`aria-label`) ?? `${element.tagName}#${element.id}` : `nothing`
const focused = () => nameOf(document.activeElement)

async function click(element: Element | null) {
  if (!element) throw new Error(`nothing to click`)
  await act(() => {
    element.dispatchEvent(
      new window.MouseEvent(`click`, { bubbles: true, cancelable: true }) as unknown as Event,
    )
  })
}

/** Presses `key` on `target`, or on the page. */
async function press(key: string, target?: Element | null) {
  await act(() => {
    ;(target ?? document.body).dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        bubbles: true,
        cancelable: true,
      }) as unknown as Event,
    )
  })
}

/** Opens the budget's field and types `typed` over the number in it. */
async function type(typed: string) {
  await click(editButton())
  const input = field()
  if (!input) throw new Error(`the budget field did not open`)
  await act(() => {
    input.value = typed
    input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

/** Lets a save's promise settle and the field render what came of it. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

describe(`The Limits page`, () => {
  it(`gives today's spend its own direction, so a right-to-left page reads it in order`, async () => {
    await mount()
    expect(one(`limits-spent`)?.getAttribute(`dir`)).toBe(`auto`)
  })

  it(`titles the page and shows the budget, today's spend and each project in the API's order`, async () => {
    await mount()
    expect(text(`page-title`)).toBe(`Limits`)
    expect(document.body.textContent).toContain(`What the lead may spend and run`)
    expect(text(`limits-spent`)).toBe(`$42 spent today`)
    expect(editButton()?.getAttribute(`aria-label`)).toBe(`Change daily budget, now $300`)
    expect(editButton()?.textContent).toBe(`$300`)
    const rows = all(`limits-row`)
    expect(rows.map((row) => row.querySelector(`dt`)?.textContent)).toEqual([`financy`, `seed`])
    expect(all(`limits-running`).map((e) => e.textContent)).toEqual([`2 running`, `None running`])
    expect(stepper(`financy`)?.textContent).toBe(`3`)
    expect(stepper(`financy`)?.getAttribute(`aria-label`)).toBe(`Lead limit of financy`)
    expect(stepper(`seed`)?.getAttribute(`aria-valuetext`)).toBe(`Off`)
  })

  it(`links each row to its project in an accent, finger-sized target named after it`, async () => {
    await mount()
    const links = all(`limits-view-project`) as HTMLAnchorElement[]
    expect(links.map((link) => link.getAttribute(`href`))).toEqual([
      `/projects/financy`,
      `/projects/seed`,
    ])
    expect(links.map((link) => link.getAttribute(`aria-label`))).toEqual([
      `View financy`,
      `View seed`,
    ])
    for (const link of links) {
      expect(link.className.split(` `)).toEqual(
        expect.arrayContaining([
          `min-h-11`,
          `sm:min-h-9`,
          `inline-flex`,
          `items-center`,
          `text-primary`,
          `hover:underline`,
        ]),
      )
      expect(link.className.split(` `)).not.toContain(`underline`)
    }
  })
})

describe(`The daily budget`, () => {
  it(`opens with the number selected, saves the typed number once on Enter and gives focus back`, async () => {
    const calls = await mount()
    await click(editButton())
    expect(field()?.value).toBe(`$300`)
    expect(field()?.getAttribute(`aria-label`)).toBe(`Daily budget in dollars`)
    expect(focused()).toBe(nameOf(field()))
    await press(`Escape`, field())
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(calls.budgets).toEqual([150])
    expect(field()).toBeNull()
    expect(focused()).toBe(nameOf(editButton()))
  })

  it(`saves nothing on Escape, nor for the number it has`, async () => {
    const calls = await mount()
    await type(`150`)
    await press(`Escape`, field())
    expect(field()).toBeNull()
    await type(`$300`)
    await press(`Enter`, field())
    await settle()
    expect(calls.budgets).toEqual([])
  })

  it(`sends nothing for the budget it has, however it is written`, async () => {
    const calls = await mount()
    for (const typed of [`300`, `300.00`, `$ 300`]) {
      await type(typed)
      await press(`Enter`, field())
      await settle()
      expect(field()).toBeNull()
    }
    expect(calls.budgets).toEqual([])
  })

  for (const typed of [`abc`, `1001`, `150.5`, `-1`, `1e3`, `99999`]) {
    it(`refuses "${typed}" without sending it and keeps the field open with how to fix it`, async () => {
      const calls = await mount()
      await type(typed)
      await press(`Enter`, field())
      await settle()
      expect(calls.budgets).toEqual([])
      expect(field()?.value).toBe(typed)
      const said = document.getElementById(field()!.getAttribute(`aria-describedby`)!)
      expect(said?.textContent).toBe(BUDGET_TEXT.budgetInvalid)
      expect(said?.textContent).toBe(
        `Choose a whole number of dollars from 0 to 1000. Nothing was saved.`,
      )
    })
  }

  it(`accepts 0 and 1000, the ends of the range`, async () => {
    const calls = await mount()
    await type(`0`)
    await press(`Enter`, field())
    await settle()
    await type(`1000`)
    await press(`Enter`, field())
    await settle()
    expect(calls.budgets).toEqual([0, 1000])
  })

  it(`after a conflict shows the budget now in the open field once the read has it, and Enter keeps it`, async () => {
    const message =
      `The daily budget changed since you opened this page. It's now $200. Nothing was saved.`
    const calls = await mount({
      onBudget: (next) => {
        calls.budgets.push(next)
        return Promise.resolve(message)
      },
    })
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(calls.budgets).toEqual([150])
    expect(field()?.value).toBe(`150`)
    // The page's read now holds 200: the field shows it, and Enter keeps it and sends nothing more.
    await mount({ budget: { budgetUsd: 200, todayMicros: 42_000_000 } }, calls)
    expect(field()?.value).toBe(`$200`)
    expect(focused()).toBe(nameOf(field()))
    const said = document.getElementById(field()!.getAttribute(`aria-describedby`)!)
    expect(said?.textContent).toBe(message)
    await press(`Enter`, field())
    await settle()
    expect(calls.budgets).toEqual([150])
    expect(field()).toBeNull()
  })

  it(`after a conflict whose read arrived before the answer shows the budget now at once`, async () => {
    const message = `The daily budget changed since you opened this page.`
    const calls: Calls = { budgets: [], limits: [], retried: { budget: 0, projects: 0 } }
    const onBudget = async (next: number) => {
      calls.budgets.push(next)
      await mount({ budget: { budgetUsd: 200, todayMicros: 42_000_000 }, onBudget }, calls)
      return message
    }
    await mount({ onBudget }, calls)
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(field()?.value).toBe(`$200`)
    expect(text(BUDGET_EDIT)).toContain(message)
  })

  it(`keeps the typed number after a refusal while the budget stays the same`, async () => {
    await mount({ onBudget: () => Promise.resolve(BUDGET_TEXT.budgetFailed) })
    await type(`150`)
    await press(`Enter`, field())
    await settle()
    expect(field()?.value).toBe(`150`)
    expect(focused()).toBe(nameOf(field()))
    expect(text(BUDGET_EDIT)).toContain(BUDGET_TEXT.budgetFailed)
  })
})

describe(`The lead limits`, () => {
  it(`report each step of one row at once, from the buttons, the arrows, a digit, Home and End`, async () => {
    const calls = await mount()
    await click(stepper(`financy`)!.parentElement!.querySelector(`button[aria-label="Increase"]`))
    await press(`ArrowDown`, stepper(`financy`))
    await press(`0`, stepper(`financy`))
    await press(`End`, stepper(`seed`))
    await press(`Home`, stepper(`financy`))
    expect(calls.limits).toEqual([
      [`financy`, 4],
      [`financy`, 2],
      [`financy`, 0],
      [`seed`, 10],
      [`financy`, 0],
    ])
  })

  it(`show the value being saved over the one read`, async () => {
    await mount({ leadLimitOf: (name) => ({ value: name === `seed` ? 5 : null, message: null }) })
    expect(stepper(`seed`)?.textContent).toBe(`5`)
    expect(stepper(`financy`)?.textContent).toBe(`3`)
  })

  it(`show why a change was refused under that row only, tied to its stepper`, async () => {
    const message =
      `The lead limit changed since you opened this page. It's now 4. Nothing was saved.`
    await mount({
      leadLimitOf: (name) => ({ value: null, message: name === `seed` ? message : null }),
    })
    expect(all(`limits-lead-message`).map((e) => e.textContent)).toEqual([message])
    expect(stepper(`seed`)?.getAttribute(`aria-describedby`)).toBe(`${leadLimitId(`seed`)}-message`)
    expect(stepper(`financy`)?.hasAttribute(`aria-describedby`)).toBe(false)
    // A row with no message keeps no empty line under its link.
    expect(document.getElementById(`${leadLimitId(`financy`)}-message`)).toBeNull()
  })
})

describe(`j and k`, () => {
  it(`move focus from the budget through each stepper and back, stopping at the ends`, async () => {
    await mount()
    await press(`j`)
    expect(focused()).toBe(nameOf(editButton()))
    await press(`j`)
    expect(focused()).toBe(nameOf(stepper(`financy`)))
    await press(`j`)
    expect(focused()).toBe(nameOf(stepper(`seed`)))
    await press(`j`)
    expect(focused()).toBe(nameOf(stepper(`seed`)))
    await press(`k`)
    await press(`k`)
    expect(focused()).toBe(nameOf(editButton()))
    await press(`k`)
    expect(focused()).toBe(nameOf(editButton()))
  })

  it(`start from the last limit on k, and do nothing while the budget field is open or single keys are off`, async () => {
    await mount()
    await press(`k`)
    expect(focused()).toBe(nameOf(stepper(`seed`)))
    await click(editButton())
    await press(`j`, field())
    expect(focused()).toBe(nameOf(field()))
    await press(`Escape`, field())
    ;(document.activeElement as HTMLElement).blur()
    await mount({ singleKeys: false })
    await press(`j`)
    expect(focused()).not.toBe(nameOf(editButton()))
  })
})

describe(`The Limits page's other states`, () => {
  it(`shows the budget as text offline, disables each stepper, and says why once`, async () => {
    const calls = await mount({ online: false })
    expect(text(`limits-offline`)).toBe(`You're offline. Connect to change limits.`)
    expect(editButton()).toBeNull()
    expect(text(`${BUDGET_EDIT}-text`)).toBe(`$300`)
    for (const name of [`financy`, `seed`]) {
      expect(stepper(name)?.getAttribute(`aria-disabled`)).toBe(`true`)
      expect(stepper(name)?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
    }
    await press(`ArrowUp`, stepper(`financy`))
    expect(calls.limits).toEqual([])
    await mount({ online: true })
    expect(one(`limits-offline`)).toBeNull()
    expect(editButton()).not.toBeNull()
  })

  it(`offers Add project when there is no project`, async () => {
    await mount({ projects: [] })
    expect(text(`limits-empty`)).toContain(`No projects yet`)
    expect(text(`limits-empty`)).toContain(
      `Add a project, then set how many runs the lead starts in it.`,
    )
    const add = one(`limits-empty`)?.querySelector(`a`)
    expect(add?.textContent).toBe(`Add project`)
    expect(add?.getAttribute(`href`)).toBe(`/projects/new`)
    expect(all(`limits-row`).length).toBe(0)
    // In a card like the budget's, not a dashed box of its own beside it.
    expect(one(`limits-empty`)?.classList.contains(`pc-card`)).toBe(true)
    expect(one(`limits-empty`)?.querySelector(`.border-dashed`)).toBeNull()
  })

  it(`shows nothing for 300 ms, then four skeleton rows in one status named Loading limits`, async () => {
    using time = new FakeTime()
    await mount({ budget: null, projects: null })
    const loading = all(`limits-loading`)
    expect(loading.length).toBe(1)
    expect(loading[0].getAttribute(`role`)).toBe(`status`)
    expect(loading[0].getAttribute(`aria-label`)).toBe(`Loading limits`)
    expect(loading[0].children.length).toBe(0)
    await act(() => time.tick(299))
    expect(loading[0].children.length).toBe(0)
    await act(() => time.tick(1))
    expect(loading[0].children.length).toBe(1)
    expect(all(`limits-budget`).length).toBe(0)
  })

  it(`gives each group its own error and Try again when its read failed`, async () => {
    const calls = await mount({
      budget: null,
      budgetError: `HTTP 502`,
      projects: null,
      projectsError: `HTTP 502`,
    })
    expect(text(`limits-budget`)).toContain(
      `Couldn't load the daily budget. Check your connection, then try again.`,
    )
    expect(text(`limits-leads`)).toContain(
      `Couldn't load projects. Check your connection, then try again.`,
    )
    const [budget, projects] = all(`limits-error`).map((e) => e.querySelector(`button`)!)
    await click(budget)
    await click(projects)
    await click(projects)
    expect(calls.retried).toEqual({ budget: 1, projects: 2 })
    // Each error spans the column, like the cards, rather than a narrower centred box.
    for (const error of all(`limits-error`)) {
      expect(error.querySelector(`[role=alert]`)?.className.split(` `)).toEqual(
        expect.arrayContaining([`mx-0`, `max-w-none`, `self-stretch`, `text-start`]),
      )
    }
  })

  it(`keeps the other group when one read failed`, async () => {
    await mount({ budget: null, budgetError: `HTTP 502` })
    expect(all(`limits-row`).length).toBe(2)
    expect(all(`limits-error`).length).toBe(1)
    await mount({
      budget: { budgetUsd: 300, todayMicros: 42_000_000 },
      budgetError: null,
      projects: null,
    })
    expect(editButton()).not.toBeNull()
    expect(all(`limits-loading`).length).toBe(1)
  })
})
