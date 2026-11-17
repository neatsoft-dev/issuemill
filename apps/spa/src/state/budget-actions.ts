/**
 * How a page changes the daily budget (spy4x/ringmaster#273, #288): set in place with the budget the
 * page showed, then said in a toast with Undo. Spend and Limits each make their own, with their own
 * {@link BudgetDependencies}.
 *
 * @module
 */
import { type BudgetChange, overBudget } from "@domain/engine"
import { BUDGET_TEXT as T } from "@ui/budget-field.tsx"
import { usd, usdMicros } from "@ui/engine-overview-text.ts"
import { apiFetch } from "./api.ts"
import { engineSpendStore } from "./engine-spend.ts"
import { type Answer, json } from "./project-actions.ts"
import { toasts } from "./toasts.ts"

/** The toast after a budget change; a later change replaces it. */
export const BUDGET_TOAST = `budget-set`

type Toasts = Pick<typeof toasts, `success` | `error` | `remove`>

export interface BudgetDependencies {
  /** `PUT /api/engine/budget`. */
  putBudget: (body: { value: number; expected: number }) => Promise<Answer<BudgetChange>>
  /** The budget the API confirmed, for the page's meter and chart to show at once. */
  applied: (budgetUsd: number) => void
  toasts: Toasts
  /** Moves focus back to the budget's field when Undo is pressed, if the page wants that. */
  focus?: () => void
}

export const budgetHttp: BudgetDependencies = {
  putBudget: (body) => apiFetch<BudgetChange>(`/api/engine/budget`, json(`PUT`, body)),
  applied: (budgetUsd) => {
    const spend = engineSpendStore.spend.peek()
    if (spend) engineSpendStore.spend.value = { ...spend, budgetUsd }
  },
  toasts,
}

/**
 * The daily budget of one open page, made when the page opens and disposed when it closes, so a
 * save that lands after the page closed raises no toast.
 *
 * `change` saves `next` over `known`, the budget the page shows, and resolves with the words of a
 * refusal (for the field to show) or `null` once it landed. A landed change shows a toast with
 * Undo, which sets the budget back the same way with the two numbers swapped, so its own toast
 * offers to undo again; a refused Undo says why in an error toast. A budget that was `next`
 * already, set elsewhere, gets no Undo: undoing would put back a number this page never confirmed.
 * A 409 shows the budget now and the API's words.
 */
export function createBudget(dependencies: BudgetDependencies = budgetHttp) {
  let disposed = false

  async function change(next: number, known: number): Promise<string | null> {
    let answer: Answer<BudgetChange>
    try {
      answer = await dependencies.putBudget({ value: next, expected: known })
    } catch {
      return T.budgetFailed
    }
    if (!answer.ok) {
      const current = (answer.error.details as { current?: unknown } | undefined)?.current
      if (answer.status === 409 && typeof current === `number`) dependencies.applied(current)
      return answer.error.message || T.budgetFailed
    }
    const { budgetUsd, previous, todayMicros } = answer.data
    dependencies.applied(budgetUsd)
    if (disposed) return null
    const body = (overBudget(todayMicros, budgetUsd) ? T.budgetOver : T.budgetToday)(
      usdMicros(todayMicros),
    )
    if (previous === budgetUsd) {
      dependencies.toasts.success({
        id: BUDGET_TOAST,
        title: T.budgetIs(usd(budgetUsd)),
        body: T.budgetAlready,
        dataE2E: `budget-toast`,
      })
      return null
    }
    dependencies.toasts.success({
      id: BUDGET_TOAST,
      title: T.budgetSet(usd(budgetUsd)),
      body,
      dataE2E: `budget-toast`,
      action: {
        label: T.undo,
        dataE2E: `budget-undo`,
        onAction: () => {
          dependencies.focus?.()
          void undo(known, budgetUsd)
        },
      },
    })
    return null
  }

  async function undo(next: number, known: number): Promise<void> {
    const refused = await change(next, known)
    if (refused && !disposed) {
      dependencies.toasts.error({ id: BUDGET_TOAST, body: refused, dataE2E: `budget-toast` })
    }
  }

  /** Closes the page's budget: a save still on its way raises no toast, and its toast goes. */
  function dispose(): void {
    disposed = true
    dependencies.toasts.remove(BUDGET_TOAST)
  }

  return { change, dispose }
}

export type Budget = ReturnType<typeof createBudget>
