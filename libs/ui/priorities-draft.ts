/**
 * The Priorities page's draft (spy4x/ringmaster-next#338 and #407): the order, "Focus today", the
 * weights, the share mode and the longest wait the owner edits before one Save, compared with the
 * saved priorities it started from. Pure functions, so the screen and the page's state agree on
 * what counts as a change.
 *
 * @module
 */
import { DEFAULT_WEIGHT, type Priorities, type ShareMode } from "@domain/engine"

/** Everything of the priorities the page edits. */
export interface PrioritiesDraft {
  /** Every project's name, first first. */
  order: readonly string[]
  /** The projects with "Focus today" on, in the order's order. */
  focus: readonly string[]
  /** Each project's weight; a project it lacks has {@link DEFAULT_WEIGHT}. */
  weights: Readonly<Record<string, number>>
  mode: ShareMode
  /** The longest wait in hours, 0 for off. */
  waitHours: number
}

/** `name`'s weight in `weights`, or the default when it has none. */
export const weightOf = (weights: Readonly<Record<string, number>>, name: string): number =>
  weights[name] ?? DEFAULT_WEIGHT

/** The draft that changes nothing in `saved`. */
export const draftOf = (saved: Priorities): PrioritiesDraft => ({
  order: saved.order,
  focus: saved.focus,
  weights: saved.weights,
  mode: saved.mode,
  waitHours: saved.waitHours,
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
  return { ...draft, order, focus: inOrder(order, draft.focus) }
}

/** `draft` with `name`'s "Focus today" turned `on` or off. */
export function focusDraft(draft: PrioritiesDraft, name: string, on: boolean): PrioritiesDraft {
  const focus = new Set(draft.focus)
  if (on) focus.add(name)
  else focus.delete(name)
  return { ...draft, focus: inOrder(draft.order, focus) }
}

/** `draft` with `name`'s weight set to `weight`. */
export function weightDraft(draft: PrioritiesDraft, name: string, weight: number): PrioritiesDraft {
  return { ...draft, weights: { ...draft.weights, [name]: weight } }
}

/** `name`'s saved weight when the draft gives it another one; else `null`. */
export function savedWeight(
  saved: Priorities,
  draft: PrioritiesDraft,
  name: string,
): number | null {
  const was = weightOf(saved.weights, name)
  return was === weightOf(draft.weights, name) ? null : was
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
 * back is none), plus each switch and each weight that differs, plus each project only one of them
 * lists, plus one for the share mode and one for the longest wait when they differ.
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
  const weighed =
    known.filter((name) => weightOf(saved.weights, name) !== weightOf(draft.weights, name)).length
  return moved + listedOnce + flipped + weighed + Number(saved.mode !== draft.mode) +
    Number(saved.waitHours !== draft.waitHours)
}

/**
 * `draft`, edited over `old`, carried onto `current`, the priorities a 409 named: the draft's order
 * and switches for the projects both know, a project `current` no longer lists dropped with its
 * weight, and each one only `current` lists added at the end, in its order, with its focus and
 * weight there. A weight, the share mode and the longest wait keep the draft's value only where the
 * owner changed it from `old`; else they take `current`'s.
 */
export function rebaseDraft(
  draft: PrioritiesDraft,
  old: Priorities,
  current: Priorities,
): PrioritiesDraft {
  const registered = new Set(current.order)
  const known = new Set(draft.order)
  const added = current.order.filter((name) => !known.has(name))
  const order = [...draft.order.filter((name) => registered.has(name)), ...added]
  const addedOn = inOrder(added, current.focus)
  const weights = Object.fromEntries(order.map((name) => {
    const mine = weightOf(draft.weights, name)
    const edited = known.has(name) && mine !== weightOf(old.weights, name)
    return [name, edited ? mine : weightOf(current.weights, name)]
  }))
  return {
    order,
    focus: inOrder(order, [...draft.focus, ...addedOn]),
    weights,
    mode: draft.mode !== old.mode ? draft.mode : current.mode,
    waitHours: draft.waitHours !== old.waitHours ? draft.waitHours : current.waitHours,
  }
}

/**
 * What a save sends as `value`: the whole draft, with a weight for every project in its order (the
 * default for one it lacks) and its focus in that order.
 */
export function draftValue(draft: PrioritiesDraft): Priorities {
  return {
    order: [...draft.order],
    weights: Object.fromEntries(draft.order.map((name) => [name, weightOf(draft.weights, name)])),
    focus: inOrder(draft.order, draft.focus),
    mode: draft.mode,
    waitHours: draft.waitHours,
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
