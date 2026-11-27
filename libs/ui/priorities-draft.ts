/**
 * The Priorities page's draft (spy4x/ringmaster-next#338): the order and "Focus today" the owner
 * edits before one Save, compared with the saved priorities it started from. Pure functions, so the
 * screen and the page's state agree on what counts as a change.
 *
 * @module
 */
import { DEFAULT_WEIGHT, type Priorities } from "@domain/engine"

/** The part of the priorities the page edits. */
export interface PrioritiesDraft {
  /** Every project's name, first first. */
  order: readonly string[]
  /** The projects with "Focus today" on, in the order's order. */
  focus: readonly string[]
}

/** The draft that changes nothing in `saved`. */
export const draftOf = (saved: Priorities): PrioritiesDraft => ({
  order: saved.order,
  focus: saved.focus,
})

/** `focus` in `order`'s order, without names `order` lacks. */
const inOrder = (order: readonly string[], focus: Iterable<string>): string[] => {
  const on = new Set(focus)
  return order.filter((name) => on.has(name))
}

/** `draft` with the project at index `from` moved to index `to`, as `SortableList` reports it. */
export function moveDraft(draft: PrioritiesDraft, from: number, to: number): PrioritiesDraft {
  const order = [...draft.order]
  order.splice(to, 0, ...order.splice(from, 1))
  return { order, focus: inOrder(order, draft.focus) }
}

/** `draft` with `name`'s "Focus today" turned `on` or off. */
export function focusDraft(draft: PrioritiesDraft, name: string, on: boolean): PrioritiesDraft {
  const focus = new Set(draft.focus)
  if (on) focus.add(name)
  else focus.delete(name)
  return { order: draft.order, focus: inOrder(draft.order, focus) }
}

/** `name`'s saved position, counted from 1, when the draft shows it elsewhere; else `null`. */
export function savedPosition(
  saved: Priorities,
  draft: PrioritiesDraft,
  name: string,
): number | null {
  const was = saved.order.indexOf(name)
  return was < 0 || was === draft.order.indexOf(name) ? null : was + 1
}

/** The length of the longest increasing run, not necessarily adjacent, in `values`. */
function longestRising(values: readonly number[]): number {
  // tails[k] is the smallest last value of a rising run of length k + 1 seen so far.
  const tails: number[] = []
  for (const value of values) {
    let low = 0
    let high = tails.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (tails[middle] < value) low = middle + 1
      else high = middle
    }
    tails[low] = value
  }
  return tails.length
}

/**
 * How many changes the draft holds over `saved`: the fewest projects that must move to turn the
 * saved order into the draft's (so moving one project from 12th to 1st is one change, and moving it
 * back is none), plus each switch that differs, plus each project only one of them lists.
 */
export function unsavedChanges(saved: Priorities, draft: PrioritiesDraft): number {
  const place = new Map(saved.order.map((name, index) => [name, index]))
  const known = draft.order.filter((name) => place.has(name))
  const kept = new Set(known)
  const moved = known.length - longestRising(known.map((name) => place.get(name)!))
  const listedOnce = draft.order.length - known.length +
    saved.order.filter((name) => !kept.has(name)).length
  const on = new Set(saved.focus)
  const draftOn = new Set(draft.focus)
  const flipped = known.filter((name) => on.has(name) !== draftOn.has(name)).length
  return moved + listedOnce + flipped
}

/**
 * `draft` carried onto `current`, the priorities a 409 named: the draft's order and switches for
 * the projects both know, a project `current` no longer lists dropped, and each one only `current`
 * lists added at the end, in its order, with its focus there.
 */
export function rebaseDraft(draft: PrioritiesDraft, current: Priorities): PrioritiesDraft {
  const registered = new Set(current.order)
  const known = new Set(draft.order)
  const added = current.order.filter((name) => !known.has(name))
  const order = [...draft.order.filter((name) => registered.has(name)), ...added]
  const addedOn = inOrder(added, current.focus)
  return { order, focus: inOrder(order, [...draft.focus, ...addedOn]) }
}

/**
 * What a save sends as `value`: the draft's order and focus, with `saved`'s weights (the default for
 * a project it lacks), share mode and longest wait unchanged.
 */
export function draftValue(saved: Priorities, draft: PrioritiesDraft): Priorities {
  return {
    order: [...draft.order],
    weights: Object.fromEntries(
      draft.order.map((name) => [name, saved.weights[name] ?? DEFAULT_WEIGHT]),
    ),
    focus: inOrder(draft.order, draft.focus),
    mode: saved.mode,
    waitHours: saved.waitHours,
  }
}

/** Whether `a` and `b` hold the same order, weights, focus (in any order), mode and wait. */
export function samePriorities(a: Priorities, b: Priorities): boolean {
  const keys = (weights: Record<string, number>) => Object.keys(weights).sort()
  return JSON.stringify(a.order) === JSON.stringify(b.order) &&
    JSON.stringify(keys(a.weights)) === JSON.stringify(keys(b.weights)) &&
    keys(a.weights).every((name) => a.weights[name] === b.weights[name]) &&
    JSON.stringify([...a.focus].sort()) === JSON.stringify([...b.focus].sort()) &&
    a.mode === b.mode && a.waitHours === b.waitHours
}
