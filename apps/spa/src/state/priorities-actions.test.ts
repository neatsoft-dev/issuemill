/**
 * The Priorities page's draft and its one save against fake API answers: what counts as a change,
 * what a save sends as `value` and `expected`, Undo, a 409 and other refusals, and live reads.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { Priorities, PrioritiesChange } from "@domain/engine"
import { draftOf, draftValue } from "@ui/priorities-draft.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  createPrioritiesPage,
  PRIORITIES_TOAST,
  type PrioritiesDependencies,
  prioritiesHttp,
} from "./priorities-actions.ts"
import type { LimitsToast } from "./limits-actions.ts"

const OPENED: Priorities = {
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 3, seed: 2, shop: 0 },
  focus: [`ringmaster-next`],
  mode: `strict`,
  waitHours: 12,
}

type Body = { value: Priorities; expected: Priorities }
type Page = ReturnType<typeof createPrioritiesPage>

/** A page whose API answers each body with `answer`, recording bodies, toasts and what landed. */
function pageWith(answer: (body: Body) => Promise<PrioritiesChange>) {
  const bodies: Body[] = []
  const toasts: LimitsToast[] = []
  const applied: Priorities[] = []
  let focused = 0
  const engine: PrioritiesDependencies = {
    setPriorities: (body) => {
      bodies.push(structuredClone(body))
      return answer(body)
    },
    applied: (priorities) => applied.push(priorities),
  }
  const page = createPrioritiesPage({
    engine,
    toast: (toast) => toasts.push(toast),
    focusList: () => focused++,
  })
  return { page, bodies, toasts, applied, focused: () => focused }
}

/** The API's answer when the set landed: `value` now, `expected` before. */
const landed = (body: Body): Promise<PrioritiesChange> =>
  Promise.resolve({ priorities: body.value, previous: body.expected })

const conflict = (current: unknown) =>
  new RealtimeRequestError(`conflict`, `The priorities changed since you opened this page.`, {
    code: `PRIORITIES_CHANGED`,
    current,
  })

describe(`A Priorities page`, () => {
  it(`saves once with the opened priorities as expected, takes the answer as saved, and toasts with Undo`, async () => {
    const { page, bodies, toasts, applied } = pageWith(landed)
    page.read(OPENED)
    page.move(2, 1)
    page.setFocus(`seed`, true)
    expect(page.unsaved.value).toBe(2)
    // A read with a change made elsewhere arrives while the draft is dirty: it must not be sent.
    page.read({ ...OPENED, focus: [] })

    await page.save()

    const value = draftValue({
      ...draftOf(OPENED),
      order: [`ringmaster-next`, `shop`, `seed`],
      focus: [`ringmaster-next`, `seed`],
    })
    expect(bodies).toEqual([{ value, expected: OPENED }])
    expect(page.saved.value).toEqual(value)
    expect(page.unsaved.value).toBe(0)
    expect(applied).toEqual([value])
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({
      id: PRIORITIES_TOAST,
      title: `Priorities saved.`,
      body: `ringmaster-next gets the next free run.`,
      action: { label: `Undo` },
    })
  })

  it(`Undo sends the previous priorities over the saved ones, and focuses the list`, async () => {
    const { page, bodies, toasts, focused } = pageWith(landed)
    page.read(OPENED)
    page.move(0, 2)
    await page.save()
    const saved = page.saved.value!

    toasts[0].action!.onAction()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(bodies[1]).toEqual({ value: OPENED, expected: saved })
    expect(page.saved.value).toEqual(OPENED)
    expect(page.draft.value).toEqual(draftOf(OPENED))
    expect(focused()).toBe(1)
  })

  it(`Undo after a later read still sends what the save landed as expected, never the later read`, async () => {
    const { page, bodies, toasts } = pageWith(landed)
    page.read(OPENED)
    page.move(0, 2)
    await page.save()
    const saved = page.saved.value!
    // Someone else changes the priorities; the clean page takes the new read.
    page.read({ ...saved, focus: [] })

    toasts[0].action!.onAction()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(bodies[1]).toEqual({ value: OPENED, expected: saved })
  })

  it(`sends nothing for a clean draft, and refuses a second save while one is on its way`, async () => {
    let finish: (change: PrioritiesChange) => void = () => {}
    const { page, bodies } = pageWith((body) =>
      new Promise((resolve) => finish = () => resolve({ priorities: body.value, previous: OPENED }))
    )
    page.read(OPENED)
    await page.save()
    expect(bodies).toHaveLength(0)

    page.move(1, 0)
    const first = page.save()
    expect(page.pending.value).toBe(true)
    await page.save()
    page.move(0, 2)
    page.setFocus(`shop`, true)
    page.setWeight(`seed`, 9)
    page.setMode(`share`)
    page.setWait(0)
    page.discard()
    expect(bodies).toHaveLength(1)
    expect(page.draft.value).toEqual({
      ...draftOf(OPENED),
      order: [`seed`, `ringmaster-next`, `shop`],
      moved: [`seed`],
    })
    finish({ priorities: OPENED, previous: OPENED })
    await first
    expect(page.pending.value).toBe(false)
  })

  it(`on a 409 shows the notice, takes details.current as the next expected, and carries the draft onto it`, async () => {
    const current: Priorities = {
      order: [`seed`, `ringmaster-next`, `zond`],
      weights: { seed: 2, "ringmaster-next": 3, zond: 1 },
      focus: [`zond`],
      mode: `strict`,
      waitHours: 12,
    }
    let calls = 0
    const { page, bodies, toasts, applied } = pageWith((body) =>
      calls++ === 0 ? Promise.reject(conflict(current)) : landed(body)
    )
    page.read(OPENED)
    page.move(2, 0) // shop, ringmaster-next, seed

    await page.save()

    expect(page.conflict.value).toBe(true)
    expect(page.saved.value).toEqual(current)
    expect(applied).toEqual([current])
    // shop is no longer registered; zond is new, at the end. The owner moved only shop, so the
    // rest take their new order and focus.
    expect(page.draft.value).toMatchObject({
      order: [`seed`, `ringmaster-next`, `zond`],
      focus: [`zond`],
    })
    expect(toasts).toHaveLength(0)

    // Their only move was of the removed project, so a further edit makes something to save.
    page.setWeight(`seed`, 5)
    await page.save()
    expect(bodies[1].expected).toEqual(current)
    expect(page.conflict.value).toBe(false)
  })

  it(`on a 409 keeps the weight the owner changed against the priorities it opened with, and takes the rest from details.current`, async () => {
    const current: Priorities = {
      ...OPENED,
      weights: { "ringmaster-next": 7, seed: 5, shop: 4 },
      mode: `share`,
      waitHours: 24,
    }
    const { page } = pageWith(() => Promise.reject(conflict(current)))
    page.read(OPENED)
    page.setWeight(`seed`, 9)

    await page.save()

    expect(page.draft.value).toEqual({
      ...draftOf(current),
      weights: { "ringmaster-next": 7, seed: 9, shop: 4 },
    })
    expect(page.unsaved.value).toBe(1)
  })

  it(`saves the weights, the share mode and the longest wait it edited`, async () => {
    const { page, bodies } = pageWith(landed)
    page.read(OPENED)
    page.setWeight(`seed`, 3)
    page.setMode(`share`)
    page.setWait(6)
    expect(page.unsaved.value).toBe(3)

    await page.save()

    expect(bodies[0].value).toEqual({
      ...OPENED,
      weights: { "ringmaster-next": 3, seed: 3, shop: 0 },
      mode: `share`,
      waitHours: 6,
    })
  })

  it(`Undo after a weight save sends the previous weights as value`, async () => {
    const { page, bodies, toasts } = pageWith(landed)
    page.read(OPENED)
    page.setWeight(`shop`, 2)
    await page.save()

    toasts[0].action!.onAction()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(bodies[1].value.weights).toEqual(OPENED.weights)
    expect(page.draft.value!.weights).toEqual(OPENED.weights)
  })

  /** Presses the last toast's Undo and waits for its answer. */
  async function pressUndo(toasts: LimitsToast[]): Promise<void> {
    toasts.at(-1)!.action!.onAction()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const overEdits = [
    {
      name: `Undo keeps a later weight edit and takes the restored order`,
      change: (page: Page) => page.move(0, 2),
      edit: (page: Page) => page.setWeight(`seed`, 9),
      result: { ...OPENED, weights: { "ringmaster-next": 3, seed: 9, shop: 0 } },
      moved: [],
    },
    {
      name: `Undo keeps a later move of another project and takes the undone move back`,
      change: (page: Page) => page.move(0, 2),
      edit: (page: Page) => page.move(1, 0),
      result: { ...OPENED, order: [`ringmaster-next`, `shop`, `seed`] },
      moved: [`shop`],
    },
    {
      // B up, save, C up: the neighbour C passed is the one the undone move put first.
      name: `Undo after two moves of neighbours takes back only the saved one`,
      change: (page: Page) => page.move(1, 0),
      edit: (page: Page) => page.move(2, 1),
      result: { ...OPENED, order: [`shop`, `ringmaster-next`, `seed`] },
      moved: [`shop`],
    },
    {
      name: `Undo takes a saved focus change back and keeps a later wait edit`,
      change: (page: Page) => page.setFocus(`seed`, true),
      edit: (page: Page) => page.setWait(0),
      result: { ...OPENED, waitHours: 0 },
      moved: [],
    },
  ]
  for (const { name, change, edit, result, moved } of overEdits) {
    it(name, async () => {
      const { page, bodies, toasts } = pageWith(landed)
      page.read(OPENED)
      change(page)
      await page.save()
      edit(page)

      await pressUndo(toasts)

      expect(page.draft.value).toEqual({ ...draftOf(result), moved })
      expect(page.unsaved.value).toBe(1)
      await page.save()
      expect(bodies[2]).toEqual({ value: result, expected: OPENED })
    })
  }

  it(`Undo, then Undo of that, still replays the move made after the save`, async () => {
    const { page, toasts } = pageWith(landed)
    page.read(OPENED)
    page.move(0, 2) // seed, shop, ringmaster-next
    await page.save()
    page.move(1, 0) // shop before seed

    await pressUndo(toasts)
    await pressUndo(toasts)

    expect(page.draft.value!.order).toEqual([`shop`, `seed`, `ringmaster-next`])
  })

  it(`Undo refused with a 409 over a clean draft shows details.current`, async () => {
    const current: Priorities = { ...OPENED, order: [`shop`, `ringmaster-next`, `seed`], focus: [] }
    let calls = 0
    const { page, toasts } = pageWith((body) =>
      calls++ === 0 ? landed(body) : Promise.reject(conflict(current))
    )
    page.read(OPENED)
    page.move(0, 2)
    await page.save()

    await pressUndo(toasts)

    expect(page.draft.value).toEqual(draftOf(current))
    expect(page.unsaved.value).toBe(0)
  })

  it(`Undo refused for another reason keeps the draft and the saved priorities`, async () => {
    let calls = 0
    const { page, toasts } = pageWith((body) =>
      calls++ === 0
        ? landed(body)
        : Promise.reject(new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`))
    )
    page.read(OPENED)
    page.move(0, 2)
    await page.save()
    const saved = page.saved.value
    page.setWeight(`seed`, 9)
    const draft = page.draft.value

    await pressUndo(toasts)

    expect(page.message.value).toBe(`Only an admin changes the engine.`)
    expect(page.draft.value).toEqual(draft)
    expect(page.saved.value).toEqual(saved)
  })

  it(`on any other refusal shows its words under the form and keeps the draft`, async () => {
    const { page } = pageWith(() =>
      Promise.reject(new RealtimeRequestError(`forbidden`, `Only an admin changes the engine.`))
    )
    page.read(OPENED)
    page.move(1, 0)
    const draft = page.draft.value

    await page.save()

    expect(page.message.value).toBe(`Only an admin changes the engine.`)
    expect(page.draft.value).toEqual(draft)
    expect(page.saved.value).toEqual(OPENED)
    expect(page.conflict.value).toBe(false)
  })

  it(`falls back to its own words when the API never answered`, async () => {
    const { page } = pageWith(() => Promise.reject(new Error(`socket closed`)))
    page.read(OPENED)
    page.move(1, 0)
    await page.save()
    expect(page.message.value).toBe(
      `Couldn't save the priorities. Check your connection, then try again.`,
    )
  })

  it(`takes a live read while the draft is clean, and keeps the draft and expected while it is dirty`, () => {
    const { page } = pageWith(landed)
    page.read(OPENED)
    const later = { ...OPENED, focus: [] }
    page.read(later)
    expect(page.saved.value).toEqual(later)
    expect(page.draft.value).toEqual(draftOf(later))

    page.move(1, 0)
    const draft = page.draft.value
    page.read(OPENED)
    expect(page.saved.value).toEqual(later)
    expect(page.draft.value).toEqual(draft)
  })

  it(`discards the draft and the notice`, async () => {
    const { page } = pageWith(() => Promise.reject(conflict(OPENED)))
    page.read(OPENED)
    page.move(1, 0)
    await page.save()
    expect(page.conflict.value).toBe(true)

    page.discard()

    expect(page.draft.value).toEqual(draftOf(OPENED))
    expect(page.unsaved.value).toBe(0)
    expect(page.conflict.value).toBe(false)
  })

  it(`toasts without Undo when the API found the priorities set already`, async () => {
    const { page, toasts } = pageWith((body) =>
      Promise.resolve({ priorities: body.value, previous: body.value })
    )
    page.read(OPENED)
    page.move(1, 0)
    await page.save()
    expect(toasts).toEqual([{
      id: PRIORITIES_TOAST,
      title: `The priorities are already set.`,
      body: `Nothing changed.`,
      dataE2E: `priorities-toast`,
    }])
  })

  it(`reports nothing once disposed`, async () => {
    let finish: () => void = () => {}
    const { page, toasts } = pageWith((body) =>
      new Promise((resolve) => finish = () => resolve({ priorities: body.value, previous: OPENED }))
    )
    page.read(OPENED)
    page.move(1, 0)
    const saving = page.save()
    page.dispose()
    finish()
    await saving
    expect(toasts).toHaveLength(0)
    expect(page.saved.value).toEqual(OPENED)
  })

  it(`puts what landed into the projects read`, () => {
    engineProjectsStore.engine.value = { pause: null, ceiling: 0 }
    try {
      prioritiesHttp.applied(OPENED)
      expect(engineProjectsStore.engine.value).toEqual({
        pause: null,
        ceiling: 0,
        priorities: OPENED,
      })
    } finally {
      engineProjectsStore.reset()
    }
  })
})
