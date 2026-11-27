/**
 * The Limits page, `LimitsScreen`, in a happy-dom page: the budget's field (typing, Enter, Escape,
 * a refused text, a conflict), each project's stepper, `j` and `k`, and the loading, error, empty
 * and offline states, and the line under each setting that says who changed it last.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import type { ProjectListRow, SettingChanges } from "@domain/engine"
import { FormatContext } from "@spy4x/preact-ui/format"
import { createFormatters } from "@spy4x/time/format"
import {
  BUDGET_EDIT,
  CEILING_ID,
  leadLimitId,
  LIMITS_OFFLINE_ID,
  LimitsScreen,
  type LimitsScreenProps,
  liveId,
  PAUSE_BUTTON,
} from "./limits-screen.tsx"
import { BUDGET_TEXT } from "./budget-field.tsx"

const row = (over: Partial<ProjectListRow> = {}): ProjectListRow => ({
  name: `financy`,
  running: 2,
  leadLimit: 3,
  queued: 0,
  needsYou: 0,
  spend7Micros: 0,
  live: false,
  account: `personal`,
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
  pauses: (string | null)[]
  ceilings: number[]
  lives: [string, boolean][]
}

const newCalls = (): Calls => ({
  budgets: [],
  limits: [],
  retried: { budget: 0, projects: 0 },
  pauses: [],
  ceilings: [],
  lives: [],
})

/** Renders the page with `props` over the defaults; a second call re-renders the same root. */
async function mount(
  props: Partial<LimitsScreenProps> = {},
  calls: Calls = newCalls(),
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
          engine={{ pause: null, ceiling: 4 }}
          pauseMessage={null}
          onPause={(reason) => {
            calls.pauses.push(reason)
            return Promise.resolve()
          }}
          ceilingState={{ value: null, message: null }}
          onCeiling={(next) => calls.ceilings.push(next)}
          liveMessageOf={() => null}
          onLive={(name, live) => {
            calls.lives.push([name, live])
            return Promise.resolve()
          }}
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
const pauseButton = () => document.querySelector<HTMLButtonElement>(`[data-e2e="${PAUSE_BUTTON}"]`)
const ceiling = () => document.getElementById(CEILING_ID)
const liveSwitch = (name: string) => document.getElementById(liveId(name))
const dialog = (e2e: string) =>
  document.querySelector<HTMLDialogElement>(`dialog[data-e2e="${e2e}"]`)
const confirm = () => document.querySelector(`[data-e2e="limits-dialog-confirm"]`)
const cancel = () => document.querySelector(`[data-e2e="limits-dialog-cancel"]`)
const reason = () => document.querySelector<HTMLInputElement>(`[data-e2e="limits-pause-reason"]`)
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

describe(`The Claude accounts`, () => {
  const READ_AT = `2026-11-12T09:58:00.000Z`
  it(`shows each account's usage and projects, and flags one over its limit or without a sign-in`, async () => {
    await mount({
      accounts: [
        {
          name: `neatsoft`,
          signedIn: true,
          projects: [`ringmaster-next`],
          usage: { session: 92, weekly: 40, readAt: READ_AT },
        },
        { name: `client`, signedIn: true, projects: [`financy`, `seed`], usage: null },
        {
          name: `other`,
          signedIn: false,
          projects: [],
          usage: { session: 1, weekly: 2, readAt: READ_AT },
        },
      ],
    })
    const rows = [...document.querySelectorAll(`[data-e2e="limits-account-row"]`)]
    const texts = rows.map((row) => (row.textContent ?? ``).replace(/\s+/g, ` `))
    expect(texts[0]).toContain(`Session 92% · week 40%`)
    expect(texts[0]).toContain(`Over its limit: its projects start nothing new.`)
    expect(texts[0]).toContain(`Projects: ringmaster-next`)
    expect(texts[1]).toContain(
      `No recent run reported its usage: its projects start without a usage check.`,
    )
    expect(texts[1]).toContain(`Projects: financy, seed`)
    expect(texts[1]).not.toContain(`start nothing`)
    expect(texts[2]).toContain(`No sign-in on this machine: its projects start nothing.`)
    expect(texts[2]).toContain(`No project runs on it.`)
  })

  it(`flags personal, the one account whose usage is read, when its usage is unknown`, async () => {
    await mount({
      accounts: [{ name: `personal`, signedIn: true, projects: [`seed`], usage: null }],
    })
    const row = document.querySelector(`[data-e2e="limits-account-row"]`)
    const text = (row?.textContent ?? ``).replace(/\s+/g, ` `)
    expect(row?.querySelector(`[data-e2e="limits-account-warning"]`)?.textContent).toBe(
      `Usage unknown: its projects start nothing until it can be read.`,
    )
    expect(text).not.toContain(`No recent run reported`)
  })

  it(`draws no accounts group before a read carries them`, async () => {
    await mount()
    expect(document.querySelector(`[data-e2e="limits-accounts"]`)).toBeNull()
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
    const calls: Calls = newCalls()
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

/** Types `typed` into the open pause dialog's reason field. */
async function typeReason(typed: string) {
  const input = reason()
  if (!input) throw new Error(`the pause dialog is not open`)
  await act(() => {
    input.value = typed
    input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

describe(`The engine group`, () => {
  it(`comes first, with the pause running, a quiet Pause… button and the ceiling's stepper`, async () => {
    await mount()
    const groups = all(`limits-engine`).concat(all(`limits-budget`), all(`limits-leads`))
    expect(groups.map((group) => group.querySelector(`h2, h3`)?.textContent)).toEqual([
      `Engine`,
      `Daily budget`,
      `Lead limits`,
    ])
    expect(text(`limits-engine`)).toContain(
      `Pause stops new runs; runs already going finish. The ceiling caps lead runs across every project.`,
    )
    expect(text(`limits-pause-status`)).toBe(`Running`)
    expect(pauseButton()?.textContent).toBe(`Pause…`)
    // Secondary, never the page's primary action, and finger-sized.
    expect(pauseButton()?.className.split(` `)).toEqual(
      expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
    )
    expect(pauseButton()?.className).not.toContain(`bg-primary`)
    expect(ceiling()?.getAttribute(`aria-label`)).toBe(`Lead ceiling`)
    expect(ceiling()?.textContent).toBe(`4`)
    expect(text(`limits-ceiling-row`)).toContain(
      `The most lead runs at once across every project. Off: no ceiling.`,
    )
    await mount({ engine: { pause: null, ceiling: 0 } })
    expect(ceiling()?.getAttribute(`aria-valuetext`)).toBe(`Off`)
  })

  it(`pauses only after the dialog has a reason of 1 to 300 characters, sent trimmed`, async () => {
    const calls = await mount()
    await click(pauseButton())
    expect(dialog(`limits-pause-dialog`)?.open).toBe(true)
    expect(text(`limits-pause-dialog`)).toContain(`Pause the engine?`)
    expect(text(`limits-pause-dialog`)).toContain(
      `No new run starts until you resume. Runs already going finish.`,
    )
    expect(document.querySelector(`label[for="${reason()?.id}"]`)?.textContent).toContain(`Reason`)
    expect(confirm()?.textContent).toBe(`Pause`)
    for (const typed of [``, `   `, `x`.repeat(301)]) {
      await typeReason(typed)
      await click(confirm())
      await settle()
      expect(calls.pauses).toEqual([])
      expect(focused()).toBe(nameOf(reason()))
      const said = document.getElementById(reason()!.getAttribute(`aria-describedby`)!)
      expect(said?.textContent).toBe(
        typed.length > 300 ? `Keep the reason to 300 characters.` : `Say why you pause the engine.`,
      )
    }
    await typeReason(`  ${`x`.repeat(299)}  `)
    await click(confirm())
    await settle()
    expect(calls.pauses).toEqual([`x`.repeat(299)])
    expect(dialog(`limits-pause-dialog`)).toBeNull()
  })

  it(`keeps the pause dialog open and busy until the API answered`, async () => {
    let answer = () => {}
    await mount({ onPause: () => new Promise<void>((resolve) => answer = resolve) })
    await click(pauseButton())
    await typeReason(`deploy freeze`)
    await click(confirm())
    expect(dialog(`limits-pause-dialog`)?.open).toBe(true)
    expect(confirm()?.getAttribute(`aria-busy`)).toBe(`true`)
    answer()
    await settle()
    expect(dialog(`limits-pause-dialog`)).toBeNull()
  })

  it(`sends nothing when the pause dialog is cancelled, and gives focus back to its button`, async () => {
    const calls = await mount()
    pauseButton()!.focus()
    await click(pauseButton())
    await typeReason(`deploy freeze`)
    await click(cancel())
    expect(dialog(`limits-pause-dialog`)).toBeNull()
    expect(calls.pauses).toEqual([])
    expect(focused()).toBe(nameOf(pauseButton()))
  })

  it(`shows the reason while paused and resumes only after its own dialog confirmed`, async () => {
    const calls = await mount({ engine: { pause: `deploy freeze`, ceiling: 4 } })
    expect(text(`limits-pause-status`)).toBe(`Paused: deploy freeze`)
    expect(pauseButton()?.textContent).toBe(`Resume`)
    await click(pauseButton())
    expect(text(`limits-resume-dialog`)).toContain(`Resume the engine?`)
    expect(text(`limits-resume-dialog`)).toContain(`New runs start again.`)
    expect(reason()).toBeNull()
    await click(cancel())
    expect(calls.pauses).toEqual([])
    await click(pauseButton())
    expect(confirm()?.textContent).toBe(`Resume`)
    await click(confirm())
    await settle()
    expect(calls.pauses).toEqual([null])
    expect(dialog(`limits-resume-dialog`)).toBeNull()
  })

  it(`shows why a pause was refused under its row, tied to its button`, async () => {
    const message = `The pause changed since you opened this page.`
    await mount({ pauseMessage: message })
    expect(text(`limits-pause-message`)).toBe(message)
    expect(pauseButton()?.getAttribute(`aria-describedby`)).toBe(`${PAUSE_BUTTON}-message`)
  })

  it(`reports each ceiling step at once and shows the value being saved and a refusal`, async () => {
    const calls = await mount()
    await click(ceiling()!.parentElement!.querySelector(`button[aria-label="Increase"]`))
    await press(`End`, ceiling())
    await press(`Home`, ceiling())
    expect(calls.ceilings).toEqual([5, 99, 0])
    const message = `The lead ceiling changed since you opened this page. It's now 6.`
    await mount({ ceilingState: { value: 7, message } }, calls)
    expect(ceiling()?.textContent).toBe(`7`)
    expect(text(`limits-ceiling-message`)).toBe(message)
    expect(ceiling()?.getAttribute(`aria-describedby`)).toBe(`${CEILING_ID}-message`)
  })
})

describe(`The live switches`, () => {
  it(`show each project's mode as a switch named after it, beside the word Live`, async () => {
    await mount({ projects: [row(), row({ name: `seed`, live: true })] })
    for (const [name, live] of [[`financy`, `false`], [`seed`, `true`]]) {
      expect(liveSwitch(name)?.getAttribute(`role`)).toBe(`switch`)
      expect(liveSwitch(name)?.getAttribute(`aria-label`)).toBe(`Live: ${name}`)
      expect(liveSwitch(name)?.getAttribute(`aria-checked`)).toBe(live)
      // The word is part of the same label, a finger-sized target that presses the switch.
      const label = liveSwitch(name)!.closest(`label`)
      expect(label?.textContent).toBe(`Live`)
      expect(label?.className.split(` `)).toEqual(
        expect.arrayContaining([`min-h-11`, `sm:min-h-9`]),
      )
    }
  })

  it(`set a project live only after its dialog confirmed, and leave it as it was on Cancel`, async () => {
    const calls = await mount()
    await click(liveSwitch(`financy`))
    expect(text(`limits-live-dialog`)).toContain(`Set financy live?`)
    expect(text(`limits-live-dialog`)).toContain(
      `The new engine starts runs in financy. The old engine should stop running there.`,
    )
    await click(cancel())
    expect(dialog(`limits-live-dialog`)).toBeNull()
    expect(calls.lives).toEqual([])
    expect(liveSwitch(`financy`)?.getAttribute(`aria-checked`)).toBe(`false`)
    await click(liveSwitch(`financy`))
    expect(confirm()?.textContent).toBe(`Set live`)
    await click(confirm())
    await settle()
    expect(calls.lives).toEqual([[`financy`, true]])
    expect(dialog(`limits-live-dialog`)).toBeNull()
  })

  it(`put a live project back in shadow mode only after its dialog confirmed`, async () => {
    const calls = await mount({ projects: [row({ live: true })] })
    await click(liveSwitch(`financy`))
    expect(text(`limits-live-dialog`)).toContain(`Put financy back in shadow mode?`)
    expect(text(`limits-live-dialog`)).toContain(
      `The new engine stops starting runs in financy and only compares with the old one.`,
    )
    expect(confirm()?.textContent).toBe(`Back to shadow`)
    await click(confirm())
    await settle()
    expect(calls.lives).toEqual([[`financy`, false]])
  })

  it(`show why a switch was refused under that row only, tied to its switch`, async () => {
    const message = `Only an admin changes the engine.`
    await mount({ liveMessageOf: (name) => name === `seed` ? message : null })
    expect(all(`limits-live-message`).map((e) => e.textContent)).toEqual([message])
    expect(liveSwitch(`seed`)?.getAttribute(`aria-describedby`)).toBe(`${liveId(`seed`)}-message`)
    expect(liveSwitch(`financy`)?.hasAttribute(`aria-describedby`)).toBe(false)
  })
})

describe(`j and k`, () => {
  it(`move focus from the pause button, the ceiling and the budget through each stepper and back, stopping at the ends, past the live switches`, async () => {
    await mount()
    await press(`j`)
    expect(focused()).toBe(nameOf(pauseButton()))
    await press(`j`)
    expect(focused()).toBe(nameOf(ceiling()))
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
    await press(`k`)
    expect(focused()).toBe(nameOf(pauseButton()))
    await press(`k`)
    expect(focused()).toBe(nameOf(pauseButton()))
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
    // The engine's controls too: the pause button, the ceiling and every live switch.
    expect(pauseButton()?.disabled).toBe(true)
    expect(pauseButton()?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
    expect(ceiling()?.getAttribute(`aria-disabled`)).toBe(`true`)
    await press(`ArrowUp`, ceiling())
    for (const name of [`financy`, `seed`]) {
      expect((liveSwitch(name) as HTMLButtonElement).disabled).toBe(true)
      expect(liveSwitch(name)?.getAttribute(`aria-describedby`)).toBe(LIMITS_OFFLINE_ID)
      await click(liveSwitch(name))
    }
    expect(calls.ceilings).toEqual([])
    expect(dialog(`limits-live-dialog`)).toBeNull()
    expect(all(`limits-offline`).length).toBe(1)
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
    await mount({ budget: null, projects: null, engine: null })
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
      engine: null,
      projectsError: `HTTP 502`,
    })
    expect(text(`limits-budget`)).toContain(
      `Couldn't load the daily budget. Check your connection, then try again.`,
    )
    // The engine group comes from the projects read, so it shows that read's error too.
    for (const group of [`limits-engine`, `limits-leads`]) {
      expect(text(group)).toContain(
        `Couldn't load projects. Check your connection, then try again.`,
      )
    }
    const [engine, budget, projects] = all(`limits-error`).map((e) => e.querySelector(`button`)!)
    await click(budget)
    await click(projects)
    await click(engine)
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
      engine: null,
    })
    expect(editButton()).not.toBeNull()
    // The engine group waits for the projects read, as the lead limits do.
    expect(all(`limits-loading`).length).toBe(2)
    expect(pauseButton()).toBeNull()
  })
})

describe(`Who changed each setting last`, () => {
  const NOW = Date.parse(`2026-11-15T10:00:00.000Z`)
  const AT = `2026-11-12T10:00:00.000Z`
  const person = (by: string) => ({ at: AT, by, engine: false })
  const NONE: SettingChanges = { pause: null, ceiling: null, budget: null, leadLimit: {}, live: {} }

  it(`shows no line for a setting never changed here, nor from an older server`, async () => {
    await mount({ changes: NONE })
    expect(document.body.textContent).not.toContain(`changed by`)
    expect(document.body.textContent).not.toContain(`Changed by`)
    await mount({ changes: undefined })
    expect(document.body.textContent).not.toContain(`Changed by`)
  })

  it(`names the person under each engine and budget setting, with when in a time`, async () => {
    using _time = new FakeTime(NOW)
    await mount({
      changes: {
        ...NONE,
        pause: person(`Ada Lovelace`),
        ceiling: person(`owner@example.com`),
        budget: person(`Grace Hopper`),
      },
    })
    expect(text(`limits-pause-changed`)).toBe(`Changed by Ada Lovelace, 3 days ago`)
    expect(text(`limits-ceiling-changed`)).toBe(`Changed by owner@example.com, 3 days ago`)
    expect(text(`limits-budget-changed`)).toBe(`Changed by Grace Hopper, 3 days ago`)
    expect(one(`limits-pause-changed`)?.querySelector(`time`)?.getAttribute(`datetime`)).toBe(AT)
    // A long name wraps rather than scrolls. Its `translate="no"` is checked in Chromium
    // (e2e/limits.e2e.ts): happy-dom has no `translate` property, so Preact drops a `false` one.
    expect(one(`limits-pause-changed`)?.querySelector(`bdi`)?.textContent).toBe(`Ada Lovelace`)
    expect(one(`limits-pause-changed`)?.className).toContain(`wrap-anywhere`)
  })

  it(`reads the engine's own change as the engine`, async () => {
    await mount({ changes: { ...NONE, pause: { at: AT, by: null, engine: true } } })
    expect(text(`limits-pause-changed`)).toMatch(/^Changed by the engine, /)
  })

  it(`reads a change by an account deleted since as a deleted account`, async () => {
    await mount({ changes: { ...NONE, ceiling: { at: AT, by: null, engine: false } } })
    expect(text(`limits-ceiling-changed`)).toMatch(/^Changed by a deleted account, /)
  })

  it(`puts a project's line on that project's row only, each setting named`, async () => {
    await mount({
      changes: {
        ...NONE,
        leadLimit: { financy: person(`Ada Lovelace`) },
        live: { financy: person(`Grace Hopper`) },
      },
    })
    const [financy, seed] = all(`limits-row`)
    const line = (row: Element, e2e: string) =>
      (row.querySelector(`[data-e2e="${e2e}"]`)?.textContent ?? ``).replace(/\s+/g, ` `)
    expect(line(financy, `limits-lead-changed`)).toMatch(/^Lead limit changed by Ada Lovelace, /)
    expect(line(financy, `limits-live-changed`)).toMatch(/^Live changed by Grace Hopper, /)
    // Counted, not compared with null: a failing match would print a whole happy-dom element.
    expect(seed.querySelectorAll(`[data-e2e="limits-lead-changed"]`).length).toBe(0)
    expect(seed.querySelectorAll(`[data-e2e="limits-live-changed"]`).length).toBe(0)
  })
})
