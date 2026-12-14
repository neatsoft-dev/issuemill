import { type } from "arktype"
import { ProjectName } from "./project.ts"

/** The audit kind of priorities set from the API; its details are `{ old, new }`. */
export const PRIORITIES_SET_EVENT = `engine.priorities_set`

/** A project's weight when nothing sets one, as in the old engine. */
export const DEFAULT_WEIGHT = 1
/** The highest weight, as the old engine's Priorities page takes it. */
export const MAX_WEIGHT = 10
/** The longest wait in hours when nothing sets one, as in the old engine. */
export const DEFAULT_WAIT_HOURS = 6
/** The highest longest wait in hours, as the old engine's Priorities page takes it. */
export const MAX_WAIT_HOURS = 48

/** How free runs are shared: by weight over the last 24 hours, or strictly by the order. */
export type ShareMode = `share` | `strict`

/** The share mode when nothing sets one, as in the old engine. */
export const DEFAULT_SHARE_MODE: ShareMode = `share`

/** The project priorities in force, as the old engine's Priorities page sets them. */
export interface Priorities {
  /** Every registered project's name, first first. */
  order: string[]
  /** Each registered project's weight, 0 to {@link MAX_WEIGHT}. */
  weights: Record<string, number>
  /** The projects with "Focus today" on, in the order's order. */
  focus: string[]
  mode: ShareMode
  /** The longest wait in hours, 0 for off. */
  waitHours: number
}

const weight = type(`number.integer`).atLeast(0).atMost(MAX_WEIGHT)
const wait = type(`number.integer`).atLeast(0).atMost(MAX_WAIT_HOURS)
const seen = type(`number.integer`).atLeast(0)
const mode = type(`'share' | 'strict'`)

/**
 * The payload of `engine.priorities.set` (docs/engine-queue.md, "Set the priorities"): the new
 * priorities as `value`, with weights from 0 to {@link MAX_WEIGHT} and a longest wait from 0 to
 * {@link MAX_WAIT_HOURS}, and the priorities the caller last saw as `expected`. Every key is
 * required; any other key, at either level, is refused. That `value.order` lists every project the
 * writer sees once, `weights` has exactly those keys and `focus` names each of them at most once is
 * checked by the set, against the projects in the writer's groups then.
 */
export const PrioritiesBody = type({
  "+": `reject`,
  value: {
    "+": `reject`,
    order: ProjectName.array(),
    weights: type.Record(`string`, weight),
    focus: ProjectName.array(),
    mode,
    waitHours: wait,
  },
  expected: {
    "+": `reject`,
    order: type(`string`).array(),
    weights: type.Record(`string`, seen),
    focus: type(`string`).array(),
    mode,
    waitHours: seen,
  },
})

/** What a priorities set answers: the priorities now and the ones before. */
export interface PrioritiesChange {
  /** The priorities in force after this call. */
  priorities: Priorities
  /** The priorities before this call; the same as `priorities` when the call changed nothing. */
  previous: Priorities
}

/**
 * Why a priorities set was refused: a body that is no {@link PrioritiesBody} or does not fit the
 * projects the writer sees, or priorities that are neither `expected` nor `value` any more
 * (`details.current` holds them).
 */
export type PrioritiesErrorCode = `PRIORITIES_INVALID` | `PRIORITIES_CHANGED`
