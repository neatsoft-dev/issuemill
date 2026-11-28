/**
 * The daily budget's field (spy4x/ringmaster#273, #288): one control for every page that sets the
 * budget, Spend and Limits, with its words, and for a group's daily limit on Limits with its own.
 * Pressing the amount opens a field with it selected; Enter or blur saves the typed number once,
 * Escape cancels. Offline the amount is plain text: no button that cannot act (ui-layout rule 3).
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { InlineEdit } from "@spy4x/preact-ui/inline-edit"
import { MAX_DAILY_BUDGET_USD } from "@domain/engine"
import { usd } from "./engine-overview-text.ts"

/** Every fixed string of the daily budget, its field and its toasts, in the spec's words. */
export const BUDGET_TEXT = {
  dailyBudget: `Daily budget`,
  budgetEdit: (amount: string) => `Change daily budget, now ${amount}`,
  budgetInput: `Daily budget in dollars`,
  /** The API's own words for a budget it refuses (`BUDGET_INVALID`). */
  budgetInvalid:
    `Choose a whole number of dollars from 0 to ${MAX_DAILY_BUDGET_USD}. Nothing was saved.`,
  budgetFailed: `Couldn't change the daily budget. Check your connection, then try again.`,
  budgetOffline: `Connect to change the daily budget.`,
  budgetSet: (amount: string) => `Daily budget set to ${amount}.`,
  budgetIs: (amount: string) => `Daily budget is ${amount}.`,
  budgetAlready: `It was set elsewhere already, so there is nothing to undo.`,
  budgetToday: (today: string) => `${today} spent today.`,
  budgetOver: (today: string) =>
    `Today's spend, ${today}, is at or over it: no new run starts today.`,
  undo: `Undo`,
} as const

/**
 * The whole dollars a typed budget means, from 0 to {@link MAX_DAILY_BUDGET_USD}: digits, with an
 * optional leading `$`, thousands commas and a zero fraction, as the page writes the budget
 * (`$1,000`). `null` for anything else.
 */
export function parseBudget(text: string): number | null {
  const digits = text.trim().replace(/^\$\s*/, ``).replaceAll(`,`, ``)
  if (!/^\d+(\.0*)?$/.test(digits)) return null
  const value = Number(digits)
  return value <= MAX_DAILY_BUDGET_USD ? value : null
}

export interface BudgetFieldProps {
  /** The budget the page shows, in whole dollars. */
  budgetUsd: number
  /** Whether the browser has a network; offline the amount is plain text. */
  online: boolean
  /**
   * Saves `next` as the daily budget over the one shown. Resolves with the words of a refusal, which
   * keep the field open, or `null` once it landed.
   */
  onBudget: (next: number) => Promise<string | null>
  /** `data-e2e` of the inline field, around its edit button and its text field. */
  dataE2E: string
  /** The edit button's name for the amount shown; the daily budget's by default. */
  editLabel?: (amount: string) => string
  /** The open field's label; the daily budget's by default. */
  inputLabel?: string
}

/**
 * The amount, or the field that changes it. A text that is no budget is refused here and never
 * sent; the amount shown closes the field without a save. When a save is refused and the budget
 * changed meanwhile (another page set it first: a 409), the open field takes the budget now, so
 * Enter on it keeps that budget and nothing is overwritten unseen.
 */
export function BudgetField(
  {
    budgetUsd,
    online,
    onBudget,
    dataE2E,
    editLabel = BUDGET_TEXT.budgetEdit,
    inputLabel = BUDGET_TEXT.budgetInput,
  }: BudgetFieldProps,
): JSX.Element {
  const amount = usd(budgetUsd)
  const box = useRef<HTMLSpanElement>(null)
  /** The budget of the latest render, which a refusal compares with the one it saved over. */
  const latest = useRef(budgetUsd)
  latest.current = budgetUsd
  /** Set by a refusal until the open field shows the budget that arrived after it. */
  const refused = useRef(false)

  /** Puts `budget` into the open field, as if typed, so the field's own state takes it. */
  function show(budget: number): void {
    const field = box.current?.querySelector(`input`)
    if (!field) return
    field.value = usd(budget)
    field.dispatchEvent(new Event(`input`, { bubbles: true }))
    refused.current = false
  }

  // A refusal whose new budget renders only after the save settled.
  useEffect(() => {
    if (refused.current) show(budgetUsd)
  }, [budgetUsd])

  async function save(text: string): Promise<void> {
    const next = parseBudget(text)
    if (next === null) throw new Error(BUDGET_TEXT.budgetInvalid)
    if (next === budgetUsd) return
    refused.current = false
    const refusal = await onBudget(next)
    if (refusal === null) return
    if (latest.current !== budgetUsd) show(latest.current)
    else refused.current = true
    throw new Error(refusal)
  }

  if (!online) return <span class="font-medium" data-e2e={`${dataE2E}-text`}>{amount}</span>
  return (
    <span ref={box} class="inline-flex min-w-0">
      <InlineEdit
        value={amount}
        onSave={save}
        editLabel={editLabel}
        inputLabel={inputLabel}
        errorMessage={(error) => error instanceof Error ? error.message : BUDGET_TEXT.budgetFailed}
        dataE2E={dataE2E}
        // The button's own padding lines its amount up with the label; 44 px on a phone. The open
        // field is as wide as a four-digit budget needs, never the row's width (ui-layout rule 6),
        // and its error wraps under it instead of crushing the label beside it.
        class={`min-w-0 font-medium has-[input]:w-32 [&>button]:min-h-11 sm:[&>button]:min-h-9`}
      />
    </span>
  )
}
