/**
 * The Priorities page's draft functions: what counts as a change, the "was" marks, what a save
 * sends as `value`, and how a draft is carried onto new saved priorities (a 409's or Undo's).
 */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { Priorities } from "@domain/engine"
import {
  draftOf,
  draftValue,
  type PrioritiesDraft,
  rebaseDraft,
  savedWeight,
  unsavedChanges,
  weightDraft,
} from "./priorities-draft.ts"

const OPENED: Priorities = {
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 3, seed: 1, shop: 0 },
  waitHours: 0,
}

/** The priorities a 409 names: `OPENED` with every weight and the wait changed elsewhere. */
const CURRENT: Priorities = {
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 5, seed: 7, shop: 2 },
  waitHours: 12,
}

describe(`The Priorities draft`, () => {
  it(`counts nothing and marks no row when nothing changed`, () => {
    const draft = draftOf(OPENED)
    expect(unsavedChanges(OPENED, draft)).toBe(0)
    expect(OPENED.order.map((name) => savedWeight(OPENED, draft, name))).toEqual([
      null,
      null,
      null,
    ])
  })

  it(`counts a weight changed from 1 to 3 as one change, marks it "weight was 1", and sends 3`, () => {
    const draft = weightDraft(draftOf(OPENED), `seed`, 3)
    expect(unsavedChanges(OPENED, draft)).toBe(1)
    expect(savedWeight(OPENED, draft, `seed`)).toBe(1)
    expect(savedWeight(OPENED, draft, `shop`)).toBeNull()
    expect(draftValue(draft).weights.seed).toBe(3)
  })

  it(`is clean again when a weight goes back from 3 to 1`, () => {
    const draft = weightDraft(weightDraft(draftOf(OPENED), `seed`, 3), `seed`, 1)
    expect(unsavedChanges(OPENED, draft)).toBe(0)
    expect(savedWeight(OPENED, draft, `seed`)).toBeNull()
  })

  it(`counts the longest wait set from off to 6 hours as one change, and back as none`, () => {
    const wait = { ...draftOf(OPENED), waitHours: 6 }
    expect(unsavedChanges(OPENED, wait)).toBe(1)
    expect(unsavedChanges(OPENED, { ...wait, waitHours: 0 })).toBe(0)
  })

  it(`keeps the scheduling order when a new weight changes the display order`, () => {
    const draft = {
      ...weightDraft(draftOf(OPENED), `shop`, 4),
      waitHours: 6,
    }
    expect(draftValue(draft)).toEqual({
      order: [`ringmaster-next`, `seed`, `shop`],
      weights: { seed: 1, shop: 4, "ringmaster-next": 3 },
      waitHours: 6,
    })
  })

  it(`sends the default weight for a project the draft has none for`, () => {
    const draft: PrioritiesDraft = { ...draftOf(OPENED), weights: { seed: 2 } }
    expect(draftValue(draft).weights).toEqual({ "ringmaster-next": 1, seed: 2, shop: 1 })
  })
})

/** Priorities listing one project per letter of `letters`. */
const of = (letters: string): Priorities => ({
  order: [...letters],
  weights: Object.fromEntries([...letters].map((name) => [name, 1])),
  waitHours: 0,
})

describe(`A Priorities draft carried onto new saved priorities`, () => {
  it(`equals the new priorities in every field when the draft held no edit`, () => {
    const current = { ...CURRENT, order: [`shop`, `ringmaster-next`, `seed`] }
    expect(rebaseDraft(draftOf(OPENED), OPENED, current)).toEqual(draftOf(current))
  })

  it(`carries an empty order and a one-project order`, () => {
    for (const letters of [``, `A`]) {
      const carried = rebaseDraft(draftOf(of(letters)), of(letters), of(letters))
      expect(carried).toEqual(draftOf(of(letters)))
    }
  })

  it(`keeps a weight the owner changed, even when someone else changed it too`, () => {
    const draft = weightDraft(draftOf(OPENED), `ringmaster-next`, 9)
    expect(rebaseDraft(draft, OPENED, CURRENT).weights[`ringmaster-next`]).toBe(9)
  })

  it(`takes someone else's weight for a project whose weight the owner left alone`, () => {
    const draft = weightDraft(draftOf(OPENED), `ringmaster-next`, 9)
    expect(rebaseDraft(draft, OPENED, CURRENT).weights.seed).toBe(7)
  })

  it(`takes someone else's wait when the owner left it alone, and keeps the one they changed`, () => {
    const draft = weightDraft(draftOf(OPENED), `seed`, 9)
    expect(rebaseDraft(draft, OPENED, CURRENT).waitHours).toBe(12)
    expect(rebaseDraft({ ...draft, waitHours: 24 }, OPENED, CURRENT).waitHours).toBe(24)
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
    const draft = weightDraft(draftOf(OPENED), `shop`, 8)
    const current = {
      ...CURRENT,
      order: [`ringmaster-next`, `seed`],
      weights: { "ringmaster-next": 5, seed: 7 },
    }
    const carried = rebaseDraft(draft, OPENED, current)
    expect(carried.order).toEqual([`ringmaster-next`, `seed`])
    expect(`shop` in carried.weights).toBe(false)
    expect(draftValue(carried).weights).toEqual({ "ringmaster-next": 5, seed: 7 })
  })
})
