/**
 * The Priorities page, `PrioritiesScreen`, in a happy-dom page over the real draft functions: the
 * saved weight order, the footer's count with Discard and Save, the weights and the longest
 * wait, a pending save, the notice after a 409, a refusal, and the loading, error, empty and
 * one-project states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import type { Priorities } from "@domain/engine"
import { draftOf, unsavedChanges, weightDraft } from "./priorities-draft.ts"
import {
  PrioritiesScreen,
  type PrioritiesScreenProps,
  WAIT_ID,
  weightId,
} from "./priorities-screen.tsx"
import { I18nContext } from "@spy4x/preact-ui/i18n"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"

/** The `app` catalog in Russian, as the SPA reads it for a person who chose Russian. */
const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })

const READ_ERROR = `Couldn't load the priorities.`
const READ_REFUSED = `The server refused to show the priorities.`

/** When the device's copy shown in the copy states was taken. */
const COPY_AT = `2026-11-29T07:00:00.000Z`

const SAVED: Priorities = {
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 1, seed: 1, shop: 1 },
  waitHours: 6,
}

const window = new Window({ url: `http://app.localhost/priorities` })
const own = {
  document: globalThis.document,
  HTMLElement: globalThis.HTMLElement,
  Event: globalThis.Event,
  FormData: globalThis.FormData,
  getComputedStyle: globalThis.getComputedStyle,
  // A link's navigate port takes only a click to this page's own origin.
  location: globalThis.location,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    FormData: window.FormData,
    getComputedStyle: window.getComputedStyle.bind(window),
    location: window.location,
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

/** The screen over a draft of `saved` held in state, as the page holds it; any prop overridden. */
function Harness(
  { saved = SAVED, ...over }: Partial<PrioritiesScreenProps> & { saved?: Priorities },
) {
  const [draft, setDraft] = useState(draftOf(saved))
  return (
    <PrioritiesScreen
      saved={saved}
      draft={draft}
      unsaved={unsavedChanges(saved, draft)}
      pending={false}
      conflict={false}
      message={null}
      failure={null}
      onRetry={() => {}}
      online
      canEdit
      onWeight={(name, weight) => setDraft((now) => weightDraft(now, name, weight))}
      onWait={(waitHours) => setDraft((now) => ({ ...now, waitHours }))}
      onDiscard={() => setDraft(draftOf(saved))}
      onSave={() => {}}
      {...over}
    />
  )
}

async function show(props: Partial<PrioritiesScreenProps> & { saved?: Priorities } = {}) {
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() => render(<Harness {...props} />, root!))
}

const $ = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)]
const names = () => all(`[data-e2e="priorities-name"]`).map((name) => name.textContent)
const was = () => all(`[data-e2e="priorities-was"]`).map((mark) => mark.textContent)
const byId = (id: string) => document.getElementById(id)
// Presence as a boolean: a failed `expect` on a happy-dom element takes minutes to print it.
const has = (selector: string) => $(selector) !== null
const footer = () => has(`[data-e2e="priorities-footer"]`)
const unsaved = () => $(`[data-e2e="priorities-unsaved"]`)?.textContent ?? null

/** Submits the page's form from Save, as a press of it does, and lets EnhancedForm's callback run. */
async function submit() {
  const event = new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true })
  await act(async () => {
    $(`form`)?.dispatchEvent(event as unknown as Event)
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

/** Presses `key` on `element`, as the keyboard does on a focused stepper. */
async function press(element: HTMLElement | null, key: string) {
  if (!element) throw new Error(`nothing to press ${key} on`)
  const event = new window.KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true })
  await act(() => {
    element.dispatchEvent(event as unknown as Event)
  })
}

async function click(element: HTMLElement | null) {
  if (!element) throw new Error(`nothing to click`)
  await act(() => element.click())
}

describe(`PrioritiesScreen`, () => {
  it(`shows a renamed project's current name while its weight keeps the saved one`, async () => {
    const weights: [string, number][] = []
    await show({
      displayNames: new Map([[`ringmaster-next`, `issuemill`]]),
      onWeight: (name, weight) => weights.push([name, weight]),
    })
    expect(names()).toEqual([`issuemill`, `seed`, `shop`])
    const stepper = byId(weightId(`ringmaster-next`))
    expect(stepper?.getAttribute(`aria-label`)).toBe(`Weight: issuemill`)
    await press(stepper, `ArrowUp`)
    expect(weights).toEqual([[`ringmaster-next`, 2]])
  })

  it(`opened with nothing changed shows the saved order, no footer and no "was" marks`, async () => {
    await show()
    expect(names()).toEqual([`ringmaster-next`, `seed`, `shop`])
    expect(footer()).toBe(false)
    expect(was()).toEqual([])
    expect($(`[data-e2e="page-title"]`)?.textContent).toBe(`Priorities`)
  })

  it(`shows saved weights highest first, keeping ties in saved order and rows still during edits`, async () => {
    const saved = { ...SAVED, weights: { "ringmaster-next": 0, seed: 3, shop: 3 } }
    await show({ saved })
    expect(names()).toEqual([`seed`, `shop`, `ringmaster-next`])
    const weight = byId(weightId(`ringmaster-next`))
    weight?.focus()
    await press(weight, `5`)
    expect(names()).toEqual([`seed`, `shop`, `ringmaster-next`])
    expect(document.activeElement?.id).toBe(weightId(`ringmaster-next`))
    expect(saved.order).toEqual([`ringmaster-next`, `seed`, `shop`])
    const landed = { ...saved, weights: { ...saved.weights, "ringmaster-next": 5 } }
    await act(() => render(<Harness saved={landed} />, root!))
    expect(names()).toEqual([`ringmaster-next`, `seed`, `shop`])
    expect(document.activeElement?.id).toBe(weightId(`ringmaster-next`))
  })

  it(`identifies zero as spare capacity for readers`, async () => {
    const saved = { ...SAVED, weights: { ...SAVED.weights, seed: 0 } }
    await show({ saved, canEdit: false })
    expect(all(`[data-e2e="priorities-row"]`).at(-1)?.textContent).toContain(`Spare capacity only`)
  })

  it(`identifies spare capacity only while a draft weight is zero`, async () => {
    await show()
    await press(byId(weightId(`seed`)), `0`)
    const spin = byId(weightId(`seed`))
    expect(spin?.getAttribute(`aria-valuenow`)).toBe(`0`)
    const hint = spin?.getAttribute(`aria-describedby`)
    expect(byId(hint!)?.textContent).toBe(`Spare capacity only`)
    await press(spin, `ArrowUp`)
    expect(spin?.getAttribute(`aria-describedby`)).toBeNull()
    expect(byId(hint!) === null).toBe(true)
  })

  it(`shows saved values without edit controls to readers`, async () => {
    await show({ canEdit: false, online: false })
    expect($(`[data-e2e="priorities-offline"]`)?.textContent).toBe(`You're offline`)
    expect(names()).toEqual(SAVED.order)
    expect(all(`[role="spinbutton"]`)).toHaveLength(0)
    expect(all(`[data-e2e="priorities-row"]`).map((row) => row.textContent)).toEqual(
      SAVED.order.map((name) => `${name}Weight1`),
    )
    expect($(`[data-e2e="priorities-wait-hint"]`)?.textContent).toContain(`6 hours`)
    expect(footer()).toBe(false)
  })

  it(`counts a weight raised from 1 to 3 by the keyboard as one change, and marks it "weight was 1"`, async () => {
    await show()
    const weight = byId(weightId(`seed`))
    expect(weight?.getAttribute(`aria-label`)).toBe(`Weight: seed`)
    await press(weight, `ArrowUp`)
    await press(byId(weightId(`seed`)), `ArrowUp`)
    expect(byId(weightId(`seed`))?.getAttribute(`aria-valuenow`)).toBe(`3`)
    expect(unsaved()).toBe(`1 unsaved change`)
    expect(was()).toEqual([`weight was 1`])
  })

  it(`is clean again when a weight goes back from 3 to 1`, async () => {
    await show()
    await press(byId(weightId(`seed`)), `3`)
    expect(unsaved()).toBe(`1 unsaved change`)
    await press(byId(weightId(`seed`)), `1`)
    expect(footer()).toBe(false)
    expect(was()).toEqual([])
  })

  it(`counts the longest wait set from off to 6 hours, and says what 6 hours does`, async () => {
    await show({ saved: { ...SAVED, waitHours: 0 } })
    const wait = byId(WAIT_ID)
    expect(wait?.getAttribute(`aria-valuetext`)).toBe(`Off`)
    expect($(`[data-e2e="priorities-wait-hint"]`)?.textContent).toContain(`Off.`)
    expect(wait?.getAttribute(`aria-describedby`)).toBe(`priorities-wait-hint`)
    await press(wait, `PageUp`)
    expect(byId(WAIT_ID)?.getAttribute(`aria-valuetext`)).toBe(`6`)
    expect(unsaved()).toBe(`1 unsaved change`)
    expect($(`[data-e2e="priorities-wait-hint"]`)?.textContent).toContain(`in 6 hours`)
  })

  it(`gives each project just its weight, followed by the longest wait before the footer`, async () => {
    await show()
    expect(all(`[data-sortable-handle], [data-sortable-move]`)).toHaveLength(0)
    expect(all(`[data-e2e="priorities-row"]`).map((row) => row.textContent)).toEqual(
      SAVED.order.map((name) => `${name}Weight1`),
    )
    await press(byId(weightId(`seed`)), `3`)
    const stops = all(`[tabindex="0"], button:not([tabindex="-1"]), [role="switch"]`)
    expect(
      stops.filter((stop) => stop.closest(`[data-e2e="priorities-list"]`))
        .map((stop) => stop.id),
    ).toEqual(SAVED.order.map(weightId))
    const at = (element: HTMLElement | null) => element ? stops.indexOf(element) : -1
    expect(at(byId(WAIT_ID)) > at(byId(weightId(`shop`)))).toBe(true)
    expect(at($(`[data-e2e="priorities-discard"]`)) > at(byId(WAIT_ID))).toBe(true)
  })

  it(`counts two changes in the plural, and Discard puts the saved priorities back`, async () => {
    await show()
    await press(byId(weightId(`shop`)), `0`)
    await press(byId(weightId(`seed`)), `3`)
    expect(unsaved()).toBe(`2 unsaved changes`)
    $(`[data-e2e="priorities-discard"]`)?.focus()
    await click($(`[data-e2e="priorities-discard"]`))
    expect(document.activeElement?.id).toBe(weightId(`seed`))
    expect(names()).toEqual([`ringmaster-next`, `seed`, `shop`])
    expect(footer()).toBe(false)
  })

  it(`submits through onSave from the Save button`, async () => {
    let saves = 0
    await show({ onSave: () => saves++ })
    await press(byId(weightId(`seed`)), `3`)
    expect($(`[data-e2e="priorities-save"]`)?.getAttribute(`type`)).toBe(`submit`)
    await submit()
    expect(saves).toBe(1)
  })

  it(`while a save is pending disables the form and refuses a second submit`, async () => {
    let saves = 0
    await show({ pending: true, unsaved: 1, onSave: () => saves++ })
    expect($(`fieldset`)?.hasAttribute(`disabled`)).toBe(true)
    expect($(`[data-e2e="priorities-save"]`)?.textContent).toBe(`Saving…`)
    await submit()
    expect(saves).toBe(0)
    // The steppers are divs, out of the fieldset's reach: each is disabled on its own.
    const steppers = all(`[role="spinbutton"]`)
    expect(steppers).toHaveLength(4)
    expect(steppers.every((stepper) => stepper.getAttribute(`aria-disabled`) === `true`)).toBe(true)
  })

  it(`shows the notice after a 409 while the draft differs, and not on a clean one`, async () => {
    await show({ conflict: true, unsaved: 1 })
    expect($(`[data-e2e="priorities-conflict"]`)?.textContent).toContain(
      `Someone else changed the priorities while you were editing.`,
    )
    await act(() => render(<Harness conflict unsaved={0} />, root!))
    expect(has(`[data-e2e="priorities-conflict"]`)).toBe(false)
  })

  it(`shows another refusal's words under the form`, async () => {
    await show({ message: `Only an admin changes the engine.` })
    const error = $(`[data-e2e="priorities-error"]`)
    expect(error?.getAttribute(`role`)).toBe(`alert`)
    expect(error?.textContent).toBe(`Only an admin changes the engine.`)
  })

  it(`hides Save while offline and says why`, async () => {
    await show({ online: false })
    await press(byId(weightId(`seed`)), `3`)
    expect($(`[data-e2e="priorities-offline"]`)?.textContent).toBe(
      `You're offline. Connect to save.`,
    )
    expect(has(`[data-e2e="priorities-save"]`)).toBe(false)
    expect(has(`[data-e2e="priorities-discard"]`)).toBe(true)
  })

  it(`with one project shows no move control`, async () => {
    await show({ saved: { ...SAVED, order: [`seed`], weights: { seed: 1 } } })
    expect(names()).toEqual([`seed`])
    expect(all(`[data-e2e="priorities-list"] button[aria-label^="Move "]`)).toHaveLength(0)
  })

  it(`with no projects shows how to add the first one`, async () => {
    await show({ saved: { ...SAVED, order: [], weights: {} } })
    const link = $(`[data-e2e="priorities-empty"] a`)
    expect(link?.getAttribute(`href`)).toBe(`/projects/new`)
    expect(link?.textContent).toBe(`Add project`)
  })

  it(`before the first read shows the loading state, and after a failed one the error with Try again`, async () => {
    let retries = 0
    await show({ saved: undefined, draft: null, failure: null })
    // Harness falls back to SAVED for `saved`; the screen waits on the draft.
    expect(has(`[data-e2e="priorities-loading"]`)).toBe(true)
    await act(() =>
      render(<Harness draft={null} failure="unreachable" onRetry={() => retries++} />, root!)
    )
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(READ_ERROR)
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).not.toContain(READ_REFUSED)
    await click($(`[data-e2e="priorities-read-error"] button`))
    expect(retries).toBe(1)
  })

  it(`says the server refused, never to check the connection, when the read was refused`, async () => {
    await show({ draft: null, failure: `refused` })
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(READ_REFUSED)
    expect(document.body.textContent).not.toContain(`Check your connection`)
  })

  it(`says it cannot load the priorities from an older server that carries none`, async () => {
    await show({ draft: null, unsupported: true })
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(READ_ERROR)
  })

  it(`shows the server's answer with no notice and no error`, async () => {
    await show()
    expect(has(`[data-e2e="priorities-copy"]`)).toBe(false)
    expect(has(`[data-e2e="priorities-read-error"]`)).toBe(false)
  })

  it(`says online that it shows the device's copy`, async () => {
    await show({ readAt: COPY_AT })
    expect($(`[data-e2e="priorities-copy"]`)?.textContent).toContain(
      `Not live: showing this page as of `,
    )
    expect(names()).toHaveLength(SAVED.order.length)
  })

  it(`shows the error with Try again over the list when a read fails online after a live one`, async () => {
    let retries = 0
    await show({ failure: `unreachable`, onRetry: () => retries++ })
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(READ_ERROR)
    expect(names()).toHaveLength(SAVED.order.length)
    await click($(`[data-e2e="priorities-read-error"] button`))
    expect(retries).toBe(1)
    await act(() => render(<Harness failure="refused" />, root!))
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(READ_REFUSED)
  })

  it(`shows only the offline line over the list when a read fails offline`, async () => {
    await show({ failure: `unreachable`, online: false })
    expect(has(`[data-e2e="priorities-offline"]`)).toBe(true)
    expect(has(`[data-e2e="priorities-read-error"]`)).toBe(false)
    expect(names()).toHaveLength(SAVED.order.length)
  })

  it(`says offline too that it shows the device's copy`, async () => {
    await show({ readAt: COPY_AT, online: false })
    expect(has(`[data-e2e="priorities-copy"]`)).toBe(true)
  })

  it(`shows the copy's notice, not the failure, when the server is down and a copy is shown`, async () => {
    await show({ readAt: COPY_AT, failure: `unreachable` })
    expect(has(`[data-e2e="priorities-copy"]`)).toBe(true)
    expect(has(`[data-e2e="priorities-read-error"]`)).toBe(false)
  })

  it(`shows no planning section from an older server that carries no plans`, async () => {
    await show()
    expect(has(`[data-e2e="priorities-plans"]`)).toBe(false)
  })

  it(`says no planning run has finished when there are none`, async () => {
    await show({ plans: [] })
    expect($(`[data-e2e="priorities-plans"] h2`)?.textContent).toBe(`Planning order`)
    expect($(`[data-e2e="priorities-plans"]`)?.textContent).toContain(
      `No planning run has finished yet.`,
    )
    expect(has(`[data-e2e="priorities-plan"]`)).toBe(false)
  })

  it(`shows no planning section while the priorities load or fail`, async () => {
    await show({ draft: null, failure: `unreachable`, plans: [] })
    expect(has(`[data-e2e="priorities-plans"]`)).toBe(false)
  })

  it(`shows each plan closed, its repo, count and end, a run link that navigates, and its issues in order`, async () => {
    const navigated: string[] = []
    await show({
      navigate: (href) => navigated.push(href),
      plans: [
        {
          repo: `acme/shop`,
          runId: `01a1cc62-8ac8-75b4-ba95-0229c4530fc3`,
          endedAt: `2026-11-13T08:00:00.000Z`,
          order: [`acme/shop#2`, `acme/shop#1`],
        },
        {
          repo: `acme/seed`,
          runId: `01a1cc62-8ac8-75b4-ba95-0229c4530fd4`,
          endedAt: `2026-11-12T08:00:00.000Z`,
          order: [`acme/seed#9`],
        },
      ],
    })
    const plans = all(`[data-e2e="priorities-plan"]`)
    expect(plans.map((plan) => plan.tagName)).toEqual([`DETAILS`, `DETAILS`])
    expect(plans.map((plan) => plan.hasAttribute(`open`))).toEqual([false, false])
    const [shop, seed] = plans.map((plan) => plan.querySelector(`summary`)?.textContent ?? ``)
    expect(shop.startsWith(`acme/shop · 2 issues · `)).toBe(true)
    expect(seed.startsWith(`acme/seed · 1 issue · `)).toBe(true)
    expect(plans[0].querySelector(`summary time`)?.getAttribute(`datetime`))
      .toBe(`2026-11-13T08:00:00.000Z`)
    const refs = [...plans[0].querySelectorAll(`ol a`)]
    expect(refs.map((ref) => [ref.textContent, ref.getAttribute(`href`)])).toEqual([
      [`acme/shop#2`, `https://github.com/acme/shop/issues/2`],
      [`acme/shop#1`, `https://github.com/acme/shop/issues/1`],
    ])
    const run = [...plans[0].querySelectorAll<HTMLElement>(`a`)]
      .find((link) => link.textContent === `Open the run`)
    expect(run?.getAttribute(`href`)).toBe(`/runs/01a1cc62-8ac8-75b4-ba95-0229c4530fc3`)
    await click(plans[0].querySelector(`summary`))
    expect(plans[0].hasAttribute(`open`)).toBe(true)
    await click(run ?? null)
    expect(navigated).toEqual([`/runs/01a1cc62-8ac8-75b4-ba95-0229c4530fc3`])
  })

  it(`shows a new read in place of the old one`, async () => {
    await show()
    const later = { ...SAVED, order: [`shop`, `seed`, `ringmaster-next`] }
    await act(() => render(<Harness key="later" saved={later} />, root!))
    expect(names()).toEqual([`shop`, `seed`, `ringmaster-next`])
    expect(footer()).toBe(false)
  })
})

describe(`PrioritiesScreen in Russian`, () => {
  /** The screen inside the app's translator for Russian; any prop overridden. */
  async function showRu(props: Partial<PrioritiesScreenProps> & { saved?: Priorities } = {}) {
    root = document.createElement(`div`)
    document.body.append(root)
    await act(() =>
      render(
        <I18nContext.Provider value={RU}>
          <Harness {...props} />
        </I18nContext.Provider>,
        root!,
      )
    )
  }

  it(`shows the title, a row's weight name and the plans' heading in Russian`, async () => {
    await showRu({ plans: [] })
    expect($(`[data-e2e="page-title"]`)?.textContent).toBe(`Приоритеты`)
    expect(byId(weightId(`seed`))?.getAttribute(`aria-label`)).toBe(`Вес: seed`)
    expect($(`[data-e2e="priorities-plans"] h2`)?.textContent).toBe(`Порядок из планирования`)
  })

  it(`words one unsaved change in the singular and five in the plural`, async () => {
    await showRu({ unsaved: 1 })
    expect(unsaved()).toBe(`1 несохранённое изменение`)
    await act(() =>
      render(
        <I18nContext.Provider value={RU}>
          <Harness unsaved={5} />
        </I18nContext.Provider>,
        root!,
      )
    )
    expect(unsaved()).toBe(`5 несохранённых изменений`)
  })
})
