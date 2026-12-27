/**
 * A daily dollar amount's field (spy4x/ringmaster-prototype#273, #288): a group's daily limit on Limits
 * (spy4x/ringmaster#452), with the words the page passes. Pressing the amount opens a field with it selected; Enter or blur saves the typed number once,
 * Escape cancels. Offline the amount is plain text: no button that cannot act (ui-layout rule 3).
 *
 * @module
 */
import type { JSX } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { InlineEdit } from "@spy4x/preact-ui/inline-edit"
import { MAX_DAILY_LIMIT_USD } from "@domain/engine"
import { usd } from "./engine-overview-text.ts"

/** Every fixed string of a daily limit's field and its toasts, in the spec's words. */
export const BUDGET_TEXT = {
  /** The API's own words for a limit it refuses (`GROUP_LIMIT_INVALID`). */
  budgetInvalid: `Choose a whole number of dollars, 0 or more. Nothing was saved.`,
  budgetFailed: `Couldn't change the daily limit. Check your connection, then try again.`,
  budgetAlready: `It was set elsewhere already, so there is nothing to undo.`,
  budgetToday: (today: string) => `${today} spent today.`,
  undo: `Undo`,
} as const

/**
 * The whole dollars a typed limit means, 0 or more up to {@link MAX_DAILY_LIMIT_USD}: digits, with
 * an optional leading `$`, thousands commas and a zero fraction, as the page writes the limit
 * (`$1,000`). `null` for anything else.
 */
export function parseBudget(text: string): number | null {
  const digits = text.trim().replace(/^\$\s*/, ``).replaceAll(`,`, ``)
  if (!/^\d+(\.0*)?$/.test(digits)) return null
  const value = Number(digits)
  return value <= MAX_DAILY_LIMIT_USD ? value : null
}

export interface BudgetFieldProps {
  /** The limit the page shows, in whole dollars. */
  budgetUsd: number
  /** Whether the browser has a network; offline the amount is plain text. */
  online: boolean
  /**
   * Saves `next` as the daily limit over the one shown. Resolves with the words of a refusal, which
   * keep the field open, or `null` once it landed.
   */
  onBudget: (next: number, opened: number) => Promise<string | null>
  /** `data-e2e` of the inline field, around its edit button and its text field. */
  dataE2E: string
  /** The edit button's name for the amount shown. */
  editLabel: (amount: string) => string
  /** The open field's label. */
  inputLabel: string
}

/**
 * The amount, or the field that changes it. A text that is no limit is refused here and never
 * sent; the amount shown closes the field without a save. When a save is refused and the limit
 * changed meanwhile (another page set it first: a 409), the open field takes the limit now, so
 * Enter on it keeps that limit and nothing is overwritten unseen.
 */
export function BudgetField(
  {
    budgetUsd,
    online,
    onBudget,
    dataE2E,
    editLabel,
    inputLabel,
  }: BudgetFieldProps,
): JSX.Element {
  const amount = usd(budgetUsd)
  const box = useRef<HTMLSpanElement>(null)
  /** The budget of the latest render, which a refusal compares with the one it saved over. */
  const latest = useRef(budgetUsd)
  latest.current = budgetUsd
  // InlineEdit keeps its opening text after rejection. A replacement belongs to this input only.
  const refused = useRef<{ field: HTMLInputElement; expected: number; waiting: boolean }>()

  /** Puts `budget` into the open field, as if typed, so the field's own state takes it. */
  function show(budget: number): void {
    const edit = refused.current
    if (!edit?.waiting || !box.current?.contains(edit.field)) return
    const { field } = edit
    edit.expected = budget
    edit.waiting = false
    field.value = usd(budget)
    field.dispatchEvent(new Event(`input`, { bubbles: true }))
  }

  // A refusal whose new budget renders only after the save settled.
  useEffect(() => {
    show(budgetUsd)
  }, [budgetUsd])

  async function save(text: string, opened: string): Promise<void> {
    const next = parseBudget(text)
    const field = box.current!.querySelector(`input`)!
    const edit = refused.current
    const expected = edit?.field === field ? edit.expected : parseBudget(opened)
    if (next === null || expected === null) throw new Error(BUDGET_TEXT.budgetInvalid)
    if (next === expected) return
    refused.current = undefined
    const refusal = await onBudget(next, expected)
    if (refusal === null) return
    refused.current = { field, expected, waiting: true }
    if (latest.current !== expected) show(latest.current)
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
        // `TOUCH_HEIGHT` cannot reach the child: Tailwind reads only literal class names.
        class={`min-w-0 font-medium has-[input]:w-32 [&>button]:min-h-11 sm:[&>button]:min-h-9`}
      />
    </span>
  )
}
