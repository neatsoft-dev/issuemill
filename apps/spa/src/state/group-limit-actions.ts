/**
 * How Limits changes a group's daily limit (spy4x/ringmaster-next#399): set in place with the limit
 * the page showed, then said in a toast with Undo, as the daily budget is (`createBudget`).
 *
 * @module
 */
import { type GroupLimitChange, overBudget } from "@domain/engine"
import { BUDGET_TEXT } from "@ui/budget-field.tsx"
import { usd, usdMicros } from "@ui/engine-overview-text.ts"
import { LIMITS_TEXT as T } from "@ui/limits-text.ts"
import { callCommand } from "../modules.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import { refusal } from "./project-actions.ts"
import { toasts } from "./toasts.ts"

/** The toast after a group limit change; a later change replaces it. */
export const GROUP_LIMIT_TOAST = `group-limit-set`

type Toasts = Pick<typeof toasts, `success` | `error` | `remove`>

export interface GroupLimitDependencies {
  /** The command `engine.group.limit`; a refusal rejects with `RealtimeRequestError`. */
  setGroupLimit: (
    body: { group: string; value: number; expected: number },
  ) => Promise<GroupLimitChange>
  /** The limit the API confirmed (with the spend it read), for the row to show at once. */
  applied: (group: string, limitUsd: number, todayMicros?: number) => void
  toasts: Toasts
  /** Moves focus back to `group`'s field when Undo is pressed, if the page wants that. */
  focus?: (group: string) => void
}

export const groupLimitHttp: GroupLimitDependencies = {
  setGroupLimit: (body) => callCommand(`engine.group.limit`, body),
  applied: (group, limitUsd, todayMicros) => {
    const store = engineProjectsStore.groupLimits
    store.value = store.peek().map((row) =>
      row.id === group ? { ...row, limitUsd, todayMicros: todayMicros ?? row.todayMicros } : row
    )
  },
  toasts,
}

/**
 * The group limits of one open Limits page, made when it opens and disposed when it closes, so a
 * save that lands after the page closed raises no toast.
 *
 * `change` saves `next` over `known`, the limit the page shows for `group` (named `name` in the
 * toast), and resolves with the words of a refusal (for the field to show) or `null` once it
 * landed. A landed change shows a toast with Undo, which sets the limit back the same way with the
 * two numbers swapped; a refused Undo says why in an error toast. A limit that was `next` already,
 * set elsewhere, gets no Undo. A 409 shows the limit now and the API's words.
 */
export function createGroupLimits(dependencies: GroupLimitDependencies = groupLimitHttp) {
  let disposed = false

  async function change(
    group: string,
    name: string,
    next: number,
    known: number,
  ): Promise<string | null> {
    let answer: GroupLimitChange
    try {
      answer = await dependencies.setGroupLimit({ group, value: next, expected: known })
    } catch (cause) {
      const refused = refusal(cause, T.groupLimitFailed)
      if (refused.current !== undefined) dependencies.applied(group, refused.current)
      return refused.message
    }
    const { limitUsd, previous, todayMicros } = answer
    dependencies.applied(group, limitUsd, todayMicros)
    if (disposed) return null
    const amount = usd(limitUsd)
    if (previous === limitUsd) {
      dependencies.toasts.success({
        id: GROUP_LIMIT_TOAST,
        title: T.groupLimitIs(name, amount),
        body: BUDGET_TEXT.budgetAlready,
        dataE2E: `group-limit-toast`,
      })
      return null
    }
    dependencies.toasts.success({
      id: GROUP_LIMIT_TOAST,
      title: T.groupLimitSet(name, amount),
      body: limitUsd === 0
        ? T.groupLimitUnset
        : overBudget(todayMicros, limitUsd)
        ? T.groupLimitAt
        : BUDGET_TEXT.budgetToday(usdMicros(todayMicros)),
      dataE2E: `group-limit-toast`,
      action: {
        label: BUDGET_TEXT.undo,
        dataE2E: `group-limit-undo`,
        onAction: () => {
          dependencies.focus?.(group)
          void undo(group, name, known, limitUsd)
        },
      },
    })
    return null
  }

  async function undo(group: string, name: string, next: number, known: number): Promise<void> {
    const refused = await change(group, name, next, known)
    if (refused && !disposed) {
      dependencies.toasts.error({
        id: GROUP_LIMIT_TOAST,
        body: refused,
        dataE2E: `group-limit-toast`,
      })
    }
  }

  /** Closes the page's group limits: a save still on its way raises no toast, and its toast goes. */
  function dispose(): void {
    disposed = true
    dependencies.toasts.remove(GROUP_LIMIT_TOAST)
  }

  return { change, dispose }
}

/** What {@link createGroupLimits} makes, beside the budget's `createBudget`. */
export type GroupLimits = ReturnType<typeof createGroupLimits>
