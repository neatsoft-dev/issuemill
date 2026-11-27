/**
 * The Priorities page's draft and its one save against fake API answers: what counts as a change,
 * what a save sends as `value` and `expected`, Undo, a 409 and other refusals, and live reads.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { Priorities, PrioritiesChange } from "@domain/engine"
import {
  draftOf,
  draftValue,
  focusDraft,
  moveDraft,
  rebaseDraft,
  savedPosition,
  unsavedChanges,
} from "@ui/priorities-draft.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  createPrioritiesPage,
  PRIORITIES_TOAST,
  type PrioritiesDependencies,
  prioritiesHttp,
} from "./priorities-actions.ts"
import type { LimitsToast } from "./limits-actions.ts"

const OPENED: Priorities = {
  order: [`ringmaster-next`, `seed`, `financy`],
  weights: { "ringmaster-next": 3, seed: 2, financy: 0 },
  focus: [`ringmaster-next`],
  mode: `strict`,
  waitHours: 12,
}

type Body = { value: Priorities; expected: Priorities }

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

describe(`The Priorities draft`, () => {
  it(`counts nothing and marks no row when nothing changed`, () => {
    const draft = draftOf(OPENED)
    expect(unsavedChanges(OPENED, draft)).toBe(0)
    expect(OPENED.order.map((name) => savedPosition(OPENED, draft, name))).toEqual([
      null,
      null,
      null,
    ])
  })

  it(`counts moving row 3 up one place as one change, and marks both rows that moved`, () => {
    const draft = moveDraft(draftOf(OPENED), 2, 1)
    expect(draft.order).toEqual([`ringmaster-next`, `financy`, `seed`])
    expect(unsavedChanges(OPENED, draft)).toBe(1)
    expect(savedPosition(OPENED, draft, `financy`)).toBe(3)
    expect(savedPosition(OPENED, draft, `seed`)).toBe(2)
    expect(savedPosition(OPENED, draft, `ringmaster-next`)).toBeNull()
  })

  it(`counts moving the last project to the top as one change, and moving it back as none`, () => {
    const moved = moveDraft(draftOf(OPENED), 2, 0)
    expect(unsavedChanges(OPENED, moved)).toBe(1)
    expect(unsavedChanges(OPENED, moveDraft(moved, 0, 2))).toBe(0)
  })

  it(`counts each flipped switch once, and a switch flipped back as none`, () => {
    const flipped = focusDraft(draftOf(OPENED), `financy`, true)
    expect(flipped.focus).toEqual([`ringmaster-next`, `financy`])
    expect(unsavedChanges(OPENED, flipped)).toBe(1)
    expect(unsavedChanges(OPENED, focusDraft(flipped, `financy`, false))).toBe(0)
  })

  it(`sends the draft's order and focus with the saved weights, mode and wait unchanged`, () => {
    const draft = focusDraft(moveDraft(draftOf(OPENED), 0, 2), `seed`, true)
    expect(draftValue(OPENED, draft)).toEqual({
      order: [`seed`, `financy`, `ringmaster-next`],
      weights: { seed: 2, financy: 0, "ringmaster-next": 3 },
      focus: [`seed`, `ringmaster-next`],
      mode: `strict`,
      waitHours: 12,
    })
  })

  it(`carried onto new priorities keeps its order for known projects, drops a removed one, and appends a new one with its focus`, () => {
    const draft = moveDraft(draftOf(OPENED), 2, 0) // financy, ringmaster-next, seed
    const current: Priorities = {
      order: [`zond`, `ringmaster-next`, `financy`, `oko`],
      weights: { zond: 1, "ringmaster-next": 1, financy: 1, oko: 1 },
      focus: [`zond`, `financy`],
      mode: `share`,
      waitHours: 6,
    }
    expect(rebaseDraft(draft, current)).toEqual({
      order: [`financy`, `ringmaster-next`, `zond`, `oko`],
      focus: [`ringmaster-next`, `zond`],
    })
  })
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

    const value = draftValue(OPENED, {
      order: [`ringmaster-next`, `financy`, `seed`],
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
    page.setFocus(`financy`, true)
    page.discard()
    expect(bodies).toHaveLength(1)
    expect(page.draft.value!.order).toEqual([`seed`, `ringmaster-next`, `financy`])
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
    page.move(2, 0) // financy, ringmaster-next, seed

    await page.save()

    expect(page.conflict.value).toBe(true)
    expect(page.saved.value).toEqual(current)
    expect(applied).toEqual([current])
    // financy is no longer registered; zond is new, at the end, with its focus.
    expect(page.draft.value).toEqual({
      order: [`ringmaster-next`, `seed`, `zond`],
      focus: [`ringmaster-next`, `zond`],
    })
    expect(toasts).toHaveLength(0)

    await page.save()
    expect(bodies[1].expected).toEqual(current)
    expect(page.conflict.value).toBe(false)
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
