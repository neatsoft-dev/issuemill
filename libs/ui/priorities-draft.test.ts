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
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 3, seed: 1, shop: 0 },
  focus: [`ringmaster-next`],
  mode: `share`,
  waitHours: 0,
}

/** The priorities a 409 names: `OPENED` with every weight, the mode and the wait changed elsewhere. */
const CURRENT: Priorities = {
  order: [`ringmaster-next`, `seed`, `shop`],
  weights: { "ringmaster-next": 5, seed: 7, shop: 2 },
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
    expect(draft.order).toEqual([`ringmaster-next`, `shop`, `seed`])
    expect(unsavedChanges(OPENED, draft)).toBe(1)
    expect(savedPosition(OPENED, draft, `shop`)).toBe(3)
    expect(savedPosition(OPENED, draft, `seed`)).toBe(2)
    expect(savedPosition(OPENED, draft, `ringmaster-next`)).toBeNull()
  })

  it(`counts moving the last project to the top as one change, and moving it back as none`, () => {
    const moved = moveDraft(draftOf(OPENED), 2, 0)
    expect(unsavedChanges(OPENED, moved)).toBe(1)
    expect(unsavedChanges(OPENED, moveDraft(moved, 0, 2))).toBe(0)
  })

  it(`counts each flipped switch once, and a switch flipped back as none`, () => {
    const flipped = focusDraft(draftOf(OPENED), `shop`, true)
    expect(flipped.focus).toEqual([`ringmaster-next`, `shop`])
    expect(unsavedChanges(OPENED, flipped)).toBe(1)
    expect(unsavedChanges(OPENED, focusDraft(flipped, `shop`, false))).toBe(0)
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
    const draft = { ...weightDraft(moved, `shop`, 4), mode: `strict`, waitHours: 6 } as const
    expect(draftValue(draft)).toEqual({
      order: [`seed`, `shop`, `ringmaster-next`],
      weights: { seed: 1, shop: 4, "ringmaster-next": 3 },
      focus: [`seed`, `ringmaster-next`],
      mode: `strict`,
      waitHours: 6,
    })
  })

  it(`sends the default weight for a project the draft has none for`, () => {
    const draft: PrioritiesDraft = { ...draftOf(OPENED), weights: { seed: 2 } }
    expect(draftValue(draft).weights).toEqual({ "ringmaster-next": 1, seed: 2, shop: 1 })
  })
})

/** Priorities listing one project per letter of `letters`, those in `on` with "Focus today". */
const of = (letters: string, on = ``): Priorities => ({
  order: [...letters],
  weights: Object.fromEntries([...letters].map((name) => [name, 1])),
  focus: [...on],
  mode: `share`,
  waitHours: 0,
})

describe(`A Priorities draft carried onto new saved priorities`, () => {
  /** The owner's `moveDraft` calls, as `[from, to]`, over `old`, carried onto `current`. */
  const orders: [string, string, [number, number][], string, string][] = [
    [`takes the new order when nothing was moved`, `ABCD`, [], `BCDA`, `BCDA`],
    [`replays their move over a swap elsewhere in the list`, `ABCD`, [[2, 1]], `BCDA`, `CBDA`],
    [
      `moves only the project they moved, not the neighbour it passed`,
      `BAC`,
      [[2, 1]],
      `ABC`,
      `CAB`,
    ],
    [
      `takes the new place of a project already past the one they passed`,
      `CAB`,
      [[1, 0]],
      `ABC`,
      `ABC`,
    ],
    [`puts a project moved on both sides past the one they passed`, `ABC`, [[0, 1]], `BCA`, `BCA`],
    [`keeps a project they sent to the end after both it passed`, `ABC`, [[0, 2]], `BAC`, `BCA`],
    [`replays their swap over another swap`, `ABCD`, [[3, 2]], `BACD`, `BADC`],
    [`keeps their move when nothing moved elsewhere`, `ABC`, [[2, 0]], `ABC`, `CAB`],
    [`stands a project past only the ones they moved it past`, `CABDE`, [[4, 2]], `ABCDE`, `AEBCD`],
    [`takes the new order for a move they put back`, `ABC`, [[2, 0], [0, 2]], `BCA`, `BCA`],
    [`weighs a passed pair over every other pair`, `ABCD`, [[0, 1]], `ACDB`, `CDBA`],
  ]
  for (const [name, old, moves, current, result] of orders) {
    it(name, () => {
      const draft = moves.reduce((now, move) => moveDraft(now, ...move), draftOf(of(old)))
      expect(rebaseDraft(draft, of(old), of(current)).order).toEqual([...result])
    })
  }

  it(`after Undo, orders every pair as before the save, except the ones the later move flipped`, () => {
    const original = `ABCD`
    const moves = [0, 1, 2, 3].flatMap((from) =>
      [0, 1, 2, 3].map((to): [number, number] => [from, to])
    )
    const before = (order: readonly string[], a: string, b: string) =>
      order.indexOf(a) < order.indexOf(b)
    const wrong: string[] = []
    for (const saving of moves) {
      const saved = of(moveDraft(draftOf(of(original)), ...saving).order.join(``))
      for (const later of moves) {
        const draft = moveDraft(draftOf(saved), ...later)
        const { order } = rebaseDraft(draft, saved, of(original))
        const run = `saved ${saved.order.join(``)}, then ${draft.order.join(``)}: ${order.join(``)}`
        if ([...order].sort().join(``) !== original) wrong.push(`${run} lost a project`)
        const moved = later[0] === later[1] ? undefined : saved.order[later[0]]
        for (const a of original) {
          for (const b of original) {
            if (a >= b) continue
            const flipped = before(saved.order, a, b) !== before(draft.order, a, b)
            if (flipped && before(order, a, b) !== before(draft.order, a, b)) {
              wrong.push(`${run} dropped the later move of ${a}${b}`)
            }
            if (a !== moved && b !== moved && before(order, a, b) !== before([...original], a, b)) {
              wrong.push(`${run} kept the undone order of ${a}${b}`)
            }
          }
        }
      }
    }
    expect(wrong).toEqual([])
  })

  const switches = [
    [`turns off a switch the owner left on, now off`, `A`, `A`, ``, ``],
    [`turns on a switch the owner left off, now on`, ``, ``, `A`, `A`],
    [`keeps a switch the owner turned on`, ``, `A`, ``, `A`],
    [`keeps a switch the owner turned off`, `A`, ``, `A`, ``],
  ]
  for (const [name, old, draft, current, result] of switches) {
    it(name, () => {
      const carried = rebaseDraft(draftOf(of(`AB`, draft)), of(`AB`, old), of(`AB`, current))
      expect(carried.focus).toEqual([...result])
    })
  }

  it(`equals the new priorities in every field when the draft held no edit`, () => {
    const current = { ...CURRENT, order: [`shop`, `ringmaster-next`, `seed`], focus: [`seed`] }
    expect(rebaseDraft(draftOf(OPENED), OPENED, current)).toEqual(draftOf(current))
  })

  it(`carries an empty order and a one-project order`, () => {
    for (const letters of [``, `A`]) {
      const carried = rebaseDraft(draftOf(of(letters)), of(letters), of(letters))
      expect(carried).toEqual(draftOf(of(letters)))
    }
  })

  it(`keeps their move, drops a removed project, and puts new ones where the new order has them`, () => {
    const draft = moveDraft(draftOf(OPENED), 2, 0) // shop, ringmaster-next, seed
    const current: Priorities = {
      order: [`zond`, `ringmaster-next`, `shop`, `oko`],
      weights: { zond: 1, "ringmaster-next": 1, shop: 1, oko: 1 },
      focus: [`zond`, `shop`],
      mode: `share`,
      waitHours: 6,
    }
    const carried = rebaseDraft(draft, OPENED, current)
    expect(carried.order).toEqual([`zond`, `shop`, `ringmaster-next`, `oko`])
    expect(carried.focus).toEqual([`zond`, `shop`])
  })

  it(`records each moved project once, while it is listed, and none for a move onto its place`, () => {
    const still = moveDraft(draftOf(OPENED), 1, 1)
    expect(still.moved).toEqual([])
    const twice = moveDraft(moveDraft(still, 2, 0), 0, 1) // shop up, then down one
    expect(twice.moved).toEqual([`shop`])
    const without = { ...OPENED, order: [`ringmaster-next`, `seed`] }
    expect(rebaseDraft(twice, OPENED, without).moved).toEqual([])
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
