/**
 * The Priorities page, `PrioritiesScreen`, in a happy-dom page over the real draft functions: the
 * Move up and Move down buttons and where focus goes after them, "was N", the footer's count with
 * Discard and Save, the switches, a pending save, the notice after a 409, a refusal, and the
 * loading, error, empty and one-project states.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { useState } from "preact/hooks"
import { act } from "preact/test-utils"
import type { Priorities } from "@domain/engine"
import { draftOf, focusDraft, moveDraft, unsavedChanges } from "./priorities-draft.ts"
import {
  focusId,
  moveId,
  PrioritiesScreen,
  type PrioritiesScreenProps,
} from "./priorities-screen.tsx"

const SAVED: Priorities = {
  order: [`ringmaster-next`, `seed`, `financy`],
  weights: { "ringmaster-next": 1, seed: 1, financy: 1 },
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
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    HTMLElement: window.HTMLElement,
    Event: window.Event,
    FormData: window.FormData,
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
      error={null}
      onRetry={() => {}}
      online
      onMove={(from, to) => setDraft((now) => moveDraft(now, from, to))}
      onFocus={(name, on) => setDraft((now) => focusDraft(now, name, on))}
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

async function click(element: HTMLElement | null) {
  if (!element) throw new Error(`nothing to click`)
  await act(() => element.click())
}

describe(`PrioritiesScreen`, () => {
  it(`opened with nothing changed shows the saved order, no footer and no "was" marks`, async () => {
    await show()
    expect(names()).toEqual([`ringmaster-next`, `seed`, `financy`])
    expect(footer()).toBe(false)
    expect(was()).toEqual([])
    expect($(`[data-e2e="page-title"]`)?.textContent).toBe(`Priorities`)
  })

  it(`moves row 3 up by its button, marks it "was 3", counts one change and keeps focus on Move up`, async () => {
    await show()
    const up = byId(moveId(`financy`, true))
    up?.focus()
    await click(up)
    expect(names()).toEqual([`ringmaster-next`, `financy`, `seed`])
    expect(was()).toEqual([`was 3`, `was 2`])
    expect(unsaved()).toBe(`1 unsaved change`)
    expect(document.activeElement?.id).toBe(moveId(`financy`, true))
  })

  it(`moves row 2 up to first, where Move up is gone and focus moves to its Move down`, async () => {
    await show()
    await click(byId(moveId(`seed`, true)))
    expect(names()).toEqual([`seed`, `ringmaster-next`, `financy`])
    expect(hasId(moveId(`seed`, true))).toBe(false)
    expect(document.activeElement?.id).toBe(moveId(`seed`, false))
  })

  it(`gives the last row no Move down and the first no Move up, each an empty slot instead`, async () => {
    await show()
    expect(hasId(moveId(`financy`, false))).toBe(false)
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

  it(`counts two changes in the plural, and Discard puts the saved priorities back`, async () => {
    await show()
    await click(byId(moveId(`financy`, true)))
    await click(byId(focusId(`seed`)))
    expect(unsaved()).toBe(`2 unsaved changes`)
    await click($(`[data-e2e="priorities-discard"]`))
    expect(names()).toEqual([`ringmaster-next`, `seed`, `financy`])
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
    expect(all(`[data-e2e="priorities-row"] button`)).toHaveLength(1)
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
    await show({ saved: undefined, draft: null, error: null })
    // Harness falls back to SAVED for `saved`; the screen waits on the draft.
    expect(has(`[data-e2e="priorities-loading"]`)).toBe(true)
    await act(() =>
      render(<Harness draft={null} error={`Couldn't load.`} onRetry={() => retries++} />, root!)
    )
    expect($(`[data-e2e="priorities-read-error"]`)?.textContent).toContain(`Couldn't load.`)
    await click($(`[data-e2e="priorities-read-error"] button`))
    expect(retries).toBe(1)
  })

  it(`shows a new read in place of the old one`, async () => {
    await show()
    const later = { ...SAVED, order: [`financy`, `seed`, `ringmaster-next`] }
    await act(() => render(<Harness key="later" saved={later} />, root!))
    expect(names()).toEqual([`financy`, `seed`, `ringmaster-next`])
    expect(footer()).toBe(false)
  })
})
