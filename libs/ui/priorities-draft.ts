/**
 * The Priorities page's draft (spy4x/ringmaster#338 and #407): the weights
 * and the longest wait the owner edits before one Save, compared with the saved priorities it
 * started from. Pure functions, so the screen and the page's state agree on what counts as a
 * change.
 *
 * @module
 */
import { DEFAULT_WEIGHT, type Priorities } from "@domain/engine"

/** Everything of the priorities the page edits. */
export interface PrioritiesDraft {
  /** Saved tie order. Display order never changes it. */
  order: readonly string[]
  /** Each project's weight; a project it lacks has {@link DEFAULT_WEIGHT}. */
  weights: Readonly<Record<string, number>>
  /** The longest wait in hours, 0 for off. */
  waitHours: number
}

/** `name`'s weight in `weights`, or the default when it has none. */
export const weightOf = (weights: Readonly<Record<string, number>>, name: string): number =>
  weights[name] ?? DEFAULT_WEIGHT

/** The draft that changes nothing in `saved`. */
export const draftOf = (saved: Priorities): PrioritiesDraft => ({
  order: saved.order,
  weights: saved.weights,
  waitHours: saved.waitHours,
})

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

/** Count each changed weight once and the wait once if it changed. */
export function unsavedChanges(saved: Priorities, draft: PrioritiesDraft): number {
  return draft.order.filter((name) => savedWeight(saved, draft, name) !== null).length +
    Number(saved.waitHours !== draft.waitHours)
}

/**
 * `draft`, edited over `old`, carried onto `current`, new saved priorities (a 409's, or the ones an
 * Undo restored). Every field keeps the draft's value only where the owner changed it from `old`,
 * else takes `current`'s. Always use the latest saved tie order. A project
 * `current` no longer lists is dropped with its weight.
 */
export function rebaseDraft(
  draft: PrioritiesDraft,
  old: Priorities,
  current: Priorities,
): PrioritiesDraft {
  const known = new Set(draft.order)
  const order = current.order
  const weights = Object.fromEntries(order.map((name) => {
    const mine = weightOf(draft.weights, name)
    const edited = known.has(name) && mine !== weightOf(old.weights, name)
    return [name, edited ? mine : weightOf(current.weights, name)]
  }))
  return {
    order,
    weights,
    waitHours: draft.waitHours !== old.waitHours ? draft.waitHours : current.waitHours,
  }
}

/**
 * What a save sends as `value`: the whole draft, with a weight for every project in its order (the
 * default for one it lacks).
 */
export function draftValue(draft: PrioritiesDraft): Priorities {
  return {
    order: [...draft.order],
    weights: Object.fromEntries(draft.order.map((name) => [name, weightOf(draft.weights, name)])),
    waitHours: draft.waitHours,
  }
}

/** Whether `a` and `b` hold the same order, weights and wait. */
export function samePriorities(a: Priorities, b: Priorities): boolean {
  const keys = (weights: Record<string, number>) => Object.keys(weights).sort()
  return JSON.stringify(a.order) === JSON.stringify(b.order) &&
    JSON.stringify(keys(a.weights)) === JSON.stringify(keys(b.weights)) &&
    keys(a.weights).every((name) => a.weights[name] === b.weights[name]) &&
    a.waitHours === b.waitHours
}
