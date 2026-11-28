import { type } from "arktype"
import { MAX_DAILY_BUDGET_USD } from "./overview.ts"

/** The audit kind of a daily budget set from the API; its details are `{ old, new }`. */
export const BUDGET_SET_EVENT = `engine.budget_set`

/**
 * The payload of `engine.budget.set` (docs/engine-budget.md): the new
 * `value` in whole dollars from 0 to {@link MAX_DAILY_BUDGET_USD}, and the budget the page showed
 * as `expected`, any whole number from 0. Any other key is refused.
 */
export const BudgetBody = type({
  "+": `reject`,
  value: type(`number.integer`).atLeast(0).atMost(MAX_DAILY_BUDGET_USD),
  expected: type(`number.integer`).atLeast(0),
})

/** Micros, millionths of a dollar, in one dollar. */
export const MICROS_PER_USD = 1_000_000

/**
 * Whole dollars in micros, so money in both units compares as integers: summed float dollars drift
 * (`0.1` added 3,000 times stays below 300), summed micros do not.
 */
export const usdToMicros = (usd: number): number => usd * MICROS_PER_USD

/** True once today's spend, in micros, has reached the daily budget in whole dollars. */
export const overBudget = (todayMicros: number, budgetUsd: number): boolean =>
  todayMicros >= usdToMicros(budgetUsd)

/** What a budget set answers: the budget now, the one before, and today's spend. */
export interface BudgetChange {
  /** The daily budget now, in whole dollars. */
  budgetUsd: number
  /** The budget before this call; the same as `budgetUsd` when the call changed nothing. */
  previous: number
  /**
   * Today's spend in micros, millionths of a dollar; at or above `budgetUsd`, no new run starts
   * today ({@link overBudget}).
   */
  todayMicros: number
}

/**
 * Why a budget set was refused: a body that is no {@link BudgetBody}, or a budget that is not the
 * `expected` one any more (`details.current` holds it).
 */
export type BudgetErrorCode = `BUDGET_INVALID` | `BUDGET_CHANGED` | GroupLimitErrorCode

/** The audit kind of a group's daily limit set from the API; details `{ group, old, new }`. */
export const GROUP_LIMIT_SET_EVENT = `group.limit_set`

/**
 * The payload of `engine.group.limit` (docs/engine-budget.md, "A group's daily limit"): the group
 * by id, its new limit `value` in whole dollars from 0 to {@link MAX_DAILY_BUDGET_USD}, and the
 * limit the page showed as `expected`, any whole number from 0. Any other key is refused.
 */
export const GroupLimitBody = type({
  "+": `reject`,
  group: `string.uuid`,
  value: type(`number.integer`).atLeast(0).atMost(MAX_DAILY_BUDGET_USD),
  expected: type(`number.integer`).atLeast(0),
})

/** One group's daily limit and what its projects' runs spent today, as Limits shows it. */
export interface GroupLimit {
  id: string
  name: string
  /** The daily limit in whole dollars; 0 (a new group's) starts nothing. */
  limitUsd: number
  /** What the runs of the group's projects that started today cost, in micros. */
  todayMicros: number
}

/** What a group limit set answers: the limit now, the one before, and the group's spend today. */
export interface GroupLimitChange {
  /** The group's id. */
  group: string
  /** The limit now, in whole dollars. */
  limitUsd: number
  /** The limit before this call; the same as `limitUsd` when the call changed nothing. */
  previous: number
  /** The group's spend today in micros; at or above `limitUsd`, its projects start no new run. */
  todayMicros: number
}

/**
 * Why a group limit set was refused: a body that is no {@link GroupLimitBody}, or a limit that is
 * not the `expected` one any more (`details.current` holds it). A group the writer does not see is
 * `GROUP_NOT_FOUND`, as for every group write.
 */
export type GroupLimitErrorCode = `GROUP_LIMIT_INVALID` | `GROUP_LIMIT_CHANGED`

/**
 * Why nothing of group `name`'s projects starts while its spend today, `todayMicros`, has reached
 * its daily limit `limitUsd` ({@link overBudget}); `null` while it has not. A limit of 0 is one never
 * set: a new group starts nothing until an administrator sets it.
 */
export function groupLimitStop(name: string, todayMicros: number, limitUsd: number): string | null {
  if (!overBudget(todayMicros, limitUsd)) return null
  if (limitUsd === 0) return `group ${name} has no daily limit set yet`
  const today = (todayMicros / MICROS_PER_USD).toFixed(2)
  return `group ${name} spent $${today} today, its $${limitUsd} daily limit`
}
