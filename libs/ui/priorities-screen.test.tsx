/**
 * The Priorities page, `PrioritiesScreen`, in a happy-dom page over the real draft functions: the
 * Move up and Move down buttons and where focus goes after them, "was N", the footer's count with
 * Discard and Save, the switches, the weights, the share mode and the longest wait, a pending save, the notice after a 409, a refusal, and the
 * loading, error, empty and one-project states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import type { Priorities } from "@domain/engine"
import { draftOf, focusDraft, moveDraft, unsavedChanges, weightDraft } from "./priorities-draft.ts"
import {
  focusId,
  moveId,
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
  focus: [`ringmaster-next`],
  mode: `share`,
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
      onMove={(from, to) => setDraft((now) => moveDraft(now, from, to))}
      onFocus={(name, on) => setDraft((now) => focusDraft(now, name, on))}
      onWeight={(name, weight) => setDraft((now) => weightDraft(now, name, weight))}
      onMode={(mode) => setDraft((now) => ({ ...now, mode }))}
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
const hasId = (id: string) => byId(id) !== null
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
  it(`opened with nothing changed shows the saved order, no footer and no "was" marks`, async () => {
    await show()
    expect(names()).toEqual([`ringmaster-next`, `seed`, `shop`])
    expect(footer()).toBe(false)
    expect(was()).toEqual([])
    expect($(`[data-e2e="page-title"]`)?.textContent).toBe(`Priorities`)
  })

  it(`moves row 3 up by its button, marks it "was 3", counts one change and keeps focus on Move up`, async () => {
    await show()
    const up = byId(moveId(`shop`, true))
    up?.focus()
    await click(up)
    expect(names()).toEqual([`ringmaster-next`, `shop`, `seed`])
    expect(was()).toEqual([`was 3`, `was 2`])
    expect(unsaved()).toBe(`1 unsaved change`)
    expect(document.activeElement?.id).toBe(moveId(`shop`, true))
  })

  it(`moves row 2 up to first, where Move up is gone and focus moves to its Move down`, async () => {
    await show()
    await click(byId(moveId(`seed`, true)))
    expect(names()).toEqual([`seed`, `ringmaster-next`, `shop`])
    expect(hasId(moveId(`seed`, true))).toBe(false)
    expect(document.activeElement?.id).toBe(moveId(`seed`, false))
  })

  it(`gives the last row no Move down and the first no Move up, each an empty slot instead`, async () => {
    await show()
    expect(hasId(moveId(`shop`, false))).toBe(false)
    expect(hasId(moveId(`ringmaster-next`, true))).toBe(false)
    expect(all(`[data-e2e="priorities-row"] span.size-11[aria-hidden="true"]`)).toHaveLength(2)
  })

  it(`keeps the move buttons out of the Tab order and names them by project`, async () => {
    await show()
    const down = byId(moveId(`seed`, false))
    expect(down?.getAttribute(`tabindex`)).toBe(`-1`)
    expect(down?.getAttribute(`aria-label`)).toBe(`Move seed down`)
  })

  it(`is clean again after a move and the move back`, async () => {
    await show()
    await click(byId(moveId(`seed`, false)))
    expect(unsaved()).toBe(`1 unsaved change`)
    await click(byId(moveId(`seed`, true)))
    expect(footer()).toBe(false)
    expect(was()).toEqual([])
  })

  it(`counts a flipped switch, and is clean when it is flipped back`, async () => {
    await show()
    const focus = byId(focusId(`seed`))
    expect(focus?.getAttribute(`aria-label`)).toBe(`Focus today: seed`)
    await click(focus)
    expect(byId(focusId(`seed`))?.getAttribute(`aria-checked`)).toBe(`true`)
    expect(unsaved()).toBe(`1 unsaved change`)
    await click(byId(focusId(`seed`)))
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

  it(`joins a moved row's "was" and its changed weight on one line`, async () => {
    await show()
    await click(byId(moveId(`shop`, true)))
    await press(byId(weightId(`shop`)), `0`)
    expect(was()).toContain(`was 3 · weight was 1`)
  })

  it(`counts the share mode switched to strict, and shows the strict hint tied to the control`, async () => {
    await show()
    const group = $(`[role="radiogroup"]`)
    expect(group?.getAttribute(`aria-label`)).toBe(`Share mode`)
    const hint = $(`[data-e2e="priorities-mode-hint"]`)
    expect(group?.getAttribute(`aria-describedby`)).toBe(hint?.id ?? `no hint`)
    expect(hint?.textContent).toContain(`split by weight`)
    const strict = all(`[role="radio"]`).find((radio) => radio.textContent === `Strict`) ?? null
    await click(strict)
    expect(unsaved()).toBe(`1 unsaved change`)
    expect($(`[data-e2e="priorities-mode-hint"]`)?.textContent).toContain(`go by the order`)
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

  it(`gives each row three Tab stops, handle, weight and switch, and the settings before the footer`, async () => {
    await show()
    await click(byId(moveId(`seed`, true)))
    const stops = all(`[tabindex="0"], button:not([tabindex="-1"]), [role="switch"]`)
    const row = stops.filter((stop) => stop.closest(`[data-sortable-item="seed"]`) !== null)
    expect(row.map((stop) => stop.getAttribute(`aria-label`))).toEqual([
      `Reorder seed`,
      `Weight: seed`,
      `Focus today: seed`,
    ])
    const at = (element: HTMLElement | null) => element ? stops.indexOf(element) : -1
    const strict = at($(`[role="radio"][aria-checked="true"]`))
    expect(strict > at(byId(focusId(`shop`)))).toBe(true)
    expect(at(byId(WAIT_ID)) > strict).toBe(true)
    expect(at($(`[data-e2e="priorities-discard"]`)) > at(byId(WAIT_ID))).toBe(true)
  })

  it(`counts two changes in the plural, and Discard puts the saved priorities back`, async () => {
    await show()
    await click(byId(moveId(`shop`, true)))
    await click(byId(focusId(`seed`)))
    expect(unsaved()).toBe(`2 unsaved changes`)
    await click($(`[data-e2e="priorities-discard"]`))
    expect(names()).toEqual([`ringmaster-next`, `seed`, `shop`])
    expect(footer()).toBe(false)
  })

  it(`submits through onSave from the Save button`, async () => {
    let saves = 0
    await show({ onSave: () => saves++ })
    await click(byId(moveId(`seed`, true)))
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
    await click(byId(moveId(`seed`, true)))
    expect($(`[data-e2e="priorities-offline"]`)?.textContent).toBe(
      `You're offline. Connect to save.`,
    )
    expect(has(`[data-e2e="priorities-save"]`)).toBe(false)
    expect(has(`[data-e2e="priorities-discard"]`)).toBe(true)
  })

  it(`with one project shows no move buttons`, async () => {
    await show({ saved: { ...SAVED, order: [`seed`], weights: { seed: 1 }, focus: [] } })
    expect(names()).toEqual([`seed`])
    expect(all(`[data-e2e="priorities-row"] button[aria-label^="Move "]`)).toHaveLength(0)
    expect(all(`[data-e2e="priorities-row"] span.size-11`)).toHaveLength(0)
  })

  it(`with no projects shows how to add the first one`, async () => {
    await show({ saved: { ...SAVED, order: [], weights: {}, focus: [] } })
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

  it(`shows the title, a row's switch name and the plans' heading in Russian`, async () => {
    await showRu({ plans: [] })
    expect($(`[data-e2e="page-title"]`)?.textContent).toBe(`Приоритеты`)
    expect(byId(focusId(`seed`))?.getAttribute(`aria-label`)).toBe(`Фокус на сегодня: seed`)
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
