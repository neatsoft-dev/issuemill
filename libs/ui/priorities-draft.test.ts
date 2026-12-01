/**
 * The Priorities page's draft functions: what counts as a change, the "was" marks, what a save
 * sends as `value`, and how a draft is carried onto the priorities a 409 named.
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { Priorities } from "@domain/engine"
import {
  draftOf,
  draftValue,
  focusDraft,
  moveDraft,
  type PrioritiesDraft,
  rebaseDraft,
  savedPosition,
  savedWeight,
  unsavedChanges,
  weightDraft,
} from "./priorities-draft.ts"

const OPENED: Priorities = {
  order: [`ringmaster-next`, `seed`, `pursekin`],
  weights: { "ringmaster-next": 3, seed: 1, pursekin: 0 },
  focus: [`ringmaster-next`],
  mode: `share`,
  waitHours: 0,
}

/** The priorities a 409 names: `OPENED` with every weight, the mode and the wait changed elsewhere. */
const CURRENT: Priorities = {
  order: [`ringmaster-next`, `seed`, `pursekin`],
  weights: { "ringmaster-next": 5, seed: 7, pursekin: 2 },
  focus: [`ringmaster-next`],
  mode: `strict`,
  waitHours: 12,
}

describe(`The Priorities draft`, () => {
  it(`counts nothing and marks no row when nothing changed`, () => {
    const draft = draftOf(OPENED)
    expect(unsavedChanges(OPENED, draft)).toBe(0)
    expect(OPENED.order.map((name) => savedPosition(OPENED, draft, name))).toEqual([
      null,
      null,
      null,
    ])
    expect(OPENED.order.map((name) => savedWeight(OPENED, draft, name))).toEqual([
      null,
      null,
      null,
    ])
  })

  it(`counts moving row 3 up one place as one change, and marks both rows that moved`, () => {
    const draft = moveDraft(draftOf(OPENED), 2, 1)
    expect(draft.order).toEqual([`ringmaster-next`, `pursekin`, `seed`])
    expect(unsavedChanges(OPENED, draft)).toBe(1)
    expect(savedPosition(OPENED, draft, `pursekin`)).toBe(3)
    expect(savedPosition(OPENED, draft, `seed`)).toBe(2)
    expect(savedPosition(OPENED, draft, `ringmaster-next`)).toBeNull()
  })

  it(`counts moving the last project to the top as one change, and moving it back as none`, () => {
    const moved = moveDraft(draftOf(OPENED), 2, 0)
    expect(unsavedChanges(OPENED, moved)).toBe(1)
    expect(unsavedChanges(OPENED, moveDraft(moved, 0, 2))).toBe(0)
  })

  it(`counts each flipped switch once, and a switch flipped back as none`, () => {
    const flipped = focusDraft(draftOf(OPENED), `pursekin`, true)
    expect(flipped.focus).toEqual([`ringmaster-next`, `pursekin`])
    expect(unsavedChanges(OPENED, flipped)).toBe(1)
    expect(unsavedChanges(OPENED, focusDraft(flipped, `pursekin`, false))).toBe(0)
  })

  it(`counts a weight changed from 1 to 3 as one change, marks it "weight was 1", and sends 3`, () => {
    const draft = weightDraft(draftOf(OPENED), `seed`, 3)
    expect(unsavedChanges(OPENED, draft)).toBe(1)
    expect(savedWeight(OPENED, draft, `seed`)).toBe(1)
    expect(savedWeight(OPENED, draft, `pursekin`)).toBeNull()
    expect(draftValue(draft).weights.seed).toBe(3)
  })

  it(`is clean again when a weight goes back from 3 to 1`, () => {
    const draft = weightDraft(weightDraft(draftOf(OPENED), `seed`, 3), `seed`, 1)
    expect(unsavedChanges(OPENED, draft)).toBe(0)
    expect(savedWeight(OPENED, draft, `seed`)).toBeNull()
  })

  it(`counts the share mode switched to strict as one change, and back as none`, () => {
    const strict = { ...draftOf(OPENED), mode: `strict` } as const
    expect(unsavedChanges(OPENED, strict)).toBe(1)
    expect(unsavedChanges(OPENED, { ...strict, mode: `share` })).toBe(0)
  })

  it(`counts the longest wait set from off to 6 hours as one change, and back as none`, () => {
    const wait = { ...draftOf(OPENED), waitHours: 6 }
    expect(unsavedChanges(OPENED, wait)).toBe(1)
    expect(unsavedChanges(OPENED, { ...wait, waitHours: 0 })).toBe(0)
  })

  it(`sends the whole draft: its order, focus, weights, mode and wait`, () => {
    const moved = focusDraft(moveDraft(draftOf(OPENED), 0, 2), `seed`, true)
    const draft = { ...weightDraft(moved, `pursekin`, 4), mode: `strict`, waitHours: 6 } as const
    expect(draftValue(draft)).toEqual({
      order: [`seed`, `pursekin`, `ringmaster-next`],
      weights: { seed: 1, pursekin: 4, "ringmaster-next": 3 },
      focus: [`seed`, `ringmaster-next`],
      mode: `strict`,
      waitHours: 6,
    })
  })

  it(`sends the default weight for a project the draft has none for`, () => {
    const draft: PrioritiesDraft = { ...draftOf(OPENED), weights: { seed: 2 } }
    expect(draftValue(draft).weights).toEqual({ "ringmaster-next": 1, seed: 2, pursekin: 1 })
  })
})

describe(`A Priorities draft carried onto a 409's priorities`, () => {
  it(`keeps its order for known projects, drops a removed one, and appends a new one with its focus`, () => {
    const draft = moveDraft(draftOf(OPENED), 2, 0) // pursekin, ringmaster-next, seed
    const current: Priorities = {
      order: [`zond`, `ringmaster-next`, `pursekin`, `oko`],
      weights: { zond: 1, "ringmaster-next": 1, pursekin: 1, oko: 1 },
      focus: [`zond`, `pursekin`],
      mode: `share`,
      waitHours: 6,
    }
    const carried = rebaseDraft(draft, OPENED, current)
    expect(carried.order).toEqual([`pursekin`, `ringmaster-next`, `zond`, `oko`])
    expect(carried.focus).toEqual([`ringmaster-next`, `zond`])
  })

  it(`keeps a weight the owner changed, even when someone else changed it too`, () => {
    const draft = weightDraft(draftOf(OPENED), `ringmaster-next`, 9)
    expect(rebaseDraft(draft, OPENED, CURRENT).weights[`ringmaster-next`]).toBe(9)
  })

  it(`takes someone else's weight for a project whose weight the owner left alone`, () => {
    const draft = weightDraft(draftOf(OPENED), `ringmaster-next`, 9)
    expect(rebaseDraft(draft, OPENED, CURRENT).weights.seed).toBe(7)
  })

  it(`takes someone else's mode and wait when the owner left them alone`, () => {
    const carried = rebaseDraft(moveDraft(draftOf(OPENED), 2, 0), OPENED, CURRENT)
    expect(carried.mode).toBe(`strict`)
    expect(carried.waitHours).toBe(12)
  })

  it(`keeps the mode and the wait the owner changed`, () => {
    const draft = { ...draftOf(OPENED), mode: `strict`, waitHours: 24 } as const
    const current = { ...CURRENT, mode: `share`, waitHours: 12 } as const
    const carried = rebaseDraft(draft, OPENED, current)
    expect(carried.mode).toBe(`strict`)
    expect(carried.waitHours).toBe(24)
  })

  it(`appends a project only the new priorities list, with their weight for it`, () => {
    const current = {
      ...CURRENT,
      order: [...CURRENT.order, `zond`],
      weights: { ...CURRENT.weights, zond: 4 },
    }
    const carried = rebaseDraft(draftOf(OPENED), OPENED, current)
    expect(carried.order.at(-1)).toBe(`zond`)
    expect(carried.weights.zond).toBe(4)
  })

  it(`drops a project the new priorities no longer list, with its weight`, () => {
    const draft = weightDraft(draftOf(OPENED), `pursekin`, 8)
    const current = {
      ...CURRENT,
      order: [`ringmaster-next`, `seed`],
      weights: { "ringmaster-next": 5, seed: 7 },
    }
    const carried = rebaseDraft(draft, OPENED, current)
    expect(carried.order).toEqual([`ringmaster-next`, `seed`])
    expect(`pursekin` in carried.weights).toBe(false)
    expect(draftValue(carried).weights).toEqual({ "ringmaster-next": 5, seed: 7 })
  })
})
