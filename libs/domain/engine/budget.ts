import { type } from "arktype"
import { MAX_DAILY_BUDGET_USD } from "./overview.ts"

/** The audit kind of a daily budget set from the API; its details are `{ old, new }`. */
export const BUDGET_SET_EVENT = `engine.budget_set`

/**
 * The body of `PUT /api/engine/budget` (docs/engine-budget.md): the new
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
export type BudgetErrorCode = `BUDGET_INVALID` | `BUDGET_CHANGED`
