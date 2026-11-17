/** Spend's daily budget against fake API answers: the save, its toast with Undo, and refusals. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { BudgetChange, EngineSpend } from "@domain/engine"
import { BUDGET_TEXT } from "@ui/budget-field.tsx"
import {
  BUDGET_TOAST,
  type BudgetDependencies,
  budgetHttp,
  createBudget,
} from "./budget-actions.ts"
import { engineSpendStore } from "./engine-spend.ts"
import type { Answer } from "./project-actions.ts"

type Put = { value: number; expected: number }
type Shown = { tone: string; title?: string; body?: string; undo?: () => void; id?: string }

const landed = (
  put: Put,
  todayMicros = 42_000_000,
  previous = put.expected,
): Answer<BudgetChange> => ({
  ok: true,
  data: { budgetUsd: put.value, previous, todayMicros },
})

/** A fake API that keeps every PUT and answers each from `answer`; records applied and toasts. */
function fake(answer: (put: Put) => Promise<Answer<BudgetChange>>, focus?: () => void) {
  const puts: Put[] = []
  const applied: number[] = []
  const shown: Shown[] = []
  const removed: string[] = []
  const dependencies: BudgetDependencies = {
    putBudget: (body) => {
      puts.push(body)
      return answer(body)
    },
    applied: (value) => applied.push(value),
    toasts: {
      success: (toast) => {
        shown.push({
          tone: `success`,
          id: toast.id,
          title: toast.title,
          body: toast.body,
          undo: toast.action?.onAction,
        })
        return toast.id ?? ``
      },
      error: (toast) => {
        shown.push({ tone: `error`, id: toast.id, body: toast.body })
        return toast.id ?? ``
      },
      remove: (id) => void removed.push(String(id)),
    } as BudgetDependencies[`toasts`],
    focus,
  }
  return { puts, applied, shown, removed, budget: createBudget(dependencies) }
}

/** Lets the promises an Undo starts settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`Spend's daily budget over HTTP`, () => {
  it(`puts the confirmed budget into the shown spend at once, and leaves no read alone`, () => {
    engineSpendStore.spend.value = null
    budgetHttp.applied(150)
    expect(engineSpendStore.spend.value).toBeNull()
    engineSpendStore.spend.value = { todayMicros: 42_000_000, budgetUsd: 200 } as EngineSpend
    budgetHttp.applied(150)
    expect(engineSpendStore.spend.value).toEqual({ todayMicros: 42_000_000, budgetUsd: 150 })
    engineSpendStore.reset()
  })
})

describe(`Spend's daily budget`, () => {
  it(`moves focus back to the page's field when Undo is pressed, before Undo saves`, async () => {
    const order: string[] = []
    const { shown, budget } = fake((put) => {
      order.push(`put ${put.value}`)
      return Promise.resolve(landed(put))
    }, () => order.push(`focus`))
    await budget.change(150, 200)
    shown[0].undo!()
    await settle()
    expect(order).toEqual([`put 150`, `focus`, `put 200`])
  })

  it(`saves with the budget shown as expected, applies it and offers Undo`, async () => {
    const { puts, applied, shown, budget } = fake((put) => Promise.resolve(landed(put)))
    expect(await budget.change(150, 200)).toBeNull()
    expect(puts).toEqual([{ value: 150, expected: 200 }])
    expect(applied).toEqual([150])
    expect(shown).toHaveLength(1)
    expect(shown[0]).toMatchObject({
      tone: `success`,
      id: BUDGET_TOAST,
      title: `Daily budget set to $150.`,
    })
    expect(shown[0].body).toBe(`$42 spent today.`)
    expect(shown[0].undo).toBeInstanceOf(Function)
  })

  it(`says no new run starts today when today's spend is at or over the new budget`, async () => {
    const { shown, budget } = fake((put) => Promise.resolve(landed(put, 40_000_000)))
    await budget.change(40, 200)
    expect(shown[0].body).toBe(`Today's spend, $40, is at or over it: no new run starts today.`)
  })

  it(`Undo sets the budget back with the numbers swapped, and offers Undo again`, async () => {
    const { puts, applied, shown, budget } = fake((put) => Promise.resolve(landed(put)))
    await budget.change(150, 200)
    shown[0].undo!()
    await settle()
    expect(puts).toEqual([{ value: 150, expected: 200 }, { value: 200, expected: 150 }])
    expect(applied).toEqual([150, 200])
    expect(shown[1]).toMatchObject({ tone: `success`, title: `Daily budget set to $200.` })
    expect(shown[1].undo).toBeInstanceOf(Function)
  })

  it(`offers no Undo when the budget was that number already, set elsewhere`, async () => {
    const { shown, budget } = fake((put) => Promise.resolve(landed(put, 42_000_000, put.value)))
    expect(await budget.change(250, 200)).toBeNull()
    expect(shown[0]).toMatchObject({
      tone: `success`,
      title: `Daily budget is $250.`,
      body: BUDGET_TEXT.budgetAlready,
    })
    expect(shown[0].undo).toBeUndefined()
  })

  it(`answers a 409 with the API's words and applies the budget now`, async () => {
    const message = `The daily budget changed since you opened this page. It's now $250.`
    const { applied, shown, budget } = fake(() =>
      Promise.resolve({
        ok: false,
        status: 409,
        error: { message, reason: `BUDGET_CHANGED`, details: { current: 250 } },
      })
    )
    expect(await budget.change(150, 200)).toBe(message)
    expect(applied).toEqual([250])
    expect(shown).toEqual([])
  })

  it(`answers any other refusal with the API's words and applies nothing`, async () => {
    const { applied, budget } = fake(() =>
      Promise.resolve({ ok: false, status: 400, error: { message: `Bad budget.` } })
    )
    expect(await budget.change(150, 200)).toBe(`Bad budget.`)
    expect(applied).toEqual([])
  })

  it(`says the change failed when the request throws or the API gives no words`, async () => {
    const thrown = fake(() => Promise.reject(new Error(`network`)))
    expect(await thrown.budget.change(150, 200)).toBe(BUDGET_TEXT.budgetFailed)
    const silent = fake(() => Promise.resolve({ ok: false, status: 500, error: { message: `` } }))
    expect(await silent.budget.change(150, 200)).toBe(BUDGET_TEXT.budgetFailed)
  })

  it(`says a refused Undo in an error toast`, async () => {
    let refuse = false
    const { shown, budget } = fake((put) =>
      Promise.resolve(
        refuse ? { ok: false, status: 409, error: { message: `Changed.` } } : landed(put),
      )
    )
    await budget.change(150, 200)
    refuse = true
    shown[0].undo!()
    await settle()
    expect(shown[1]).toEqual({ tone: `error`, id: BUDGET_TOAST, body: `Changed.` })
  })

  it(`raises no toast for a save that lands after the page closed, and removes its toast`, async () => {
    let answer!: (value: Answer<BudgetChange>) => void
    const { applied, shown, removed, budget } = fake(() =>
      new Promise((resolve) => (answer = resolve))
    )
    const saving = budget.change(150, 200)
    budget.dispose()
    expect(removed).toEqual([BUDGET_TOAST])
    answer(landed({ value: 150, expected: 200 }))
    expect(await saving).toBeNull()
    expect(applied).toEqual([150])
    expect(shown).toEqual([])
  })
})
