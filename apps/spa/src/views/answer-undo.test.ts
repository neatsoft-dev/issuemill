/**
 * The shared answer and Undo controller: where the Undo offer stands, on the open line (Now's
 * panel or the expanded dock) or in the one toast, as the line opens and closes and the page
 * changes.
 */
import { expect } from "@std/expect"
import { afterEach, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { effect, signal } from "@preact/signals"
import { createToastStore } from "@spy4x/preact-signals/toast"
import type { WaitingAnswer, WaitingRow } from "@domain/engine"
import { dockVisible } from "@ui/decision-dock.tsx"
import { createEngineAnswers } from "../state/engine-answers.ts"
import { ANSWER_UNDO_MS, ANSWER_UNDO_TOAST, createAnswerUndo } from "./answer-undo.ts"

const ROW: WaitingRow = {
  project: `seed`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `spy4x/seed#12`,
  runId: null,
  reason: ``,
  options: [{ label: `Ship today`, detail: `` }],
  context: ``,
  since: `2026-11-12T08:00:00.000Z`,
  ask: true,
  pushedAt: null,
  askId: `01900000-0000-7000-8000-0000000000a1`,
  answer: null,
}

const SAVED: WaitingAnswer = {
  id: `01900000-0000-7000-8000-0000000000b1`,
  kind: `answer`,
  option: `Ship today`,
  note: null,
  at: `2026-11-12T09:32:00.000Z`,
}

let time: FakeTime | null = null

afterEach(() => {
  time?.restore()
  time = null
})

/** A controller over answers that always save, and a toast list of its own. */
function controller() {
  time = new FakeTime(Date.parse(`2026-11-12T10:00:00.000Z`))
  const answers = createEngineAnswers({
    post: () => Promise.resolve({ ok: true, data: SAVED }),
    remove: (id) => Promise.resolve({ ok: true, data: { id } }),
    patch: () => {},
    refresh: () => {},
  })
  const toasts = createToastStore()
  const undo = createAnswerUndo(answers, toasts)
  const toast = () => toasts.list.value.find((entry) => entry.id === ANSWER_UNDO_TOAST)
  return { answers, toasts, undo, toast }
}

describe(`the answer and Undo controller`, () => {
  it(`offers Undo on the open line, with no toast`, async () => {
    const { undo, toast } = controller()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    expect(undo.lineStatus()).toMatchObject({ text: `Answer saved.`, undo: true })
    expect(toast()).toBeUndefined()
  })

  it(`moves the offer to the toast when the dock collapses`, async () => {
    const { answers, undo, toast } = controller()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    undo.lineChanged(false)
    expect(toast()?.title).toBe(`Answer saved.`)
    expect(undo.lineStatus()).toBeNull()
    expect(answers.offer.value?.id).toBe(SAVED.id)
  })

  it(`moves the offer to the toast when the page changes under an expanded dock`, async () => {
    const { answers, undo, toast } = controller()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    undo.offerInToast()
    expect(toast()?.title).toBe(`Answer saved.`)
    // The line stays open for the next answer, but no longer shows this one.
    expect(undo.lineStatus()).toBeNull()
    expect(answers.offer.value?.id).toBe(SAVED.id)
  })

  it(`puts a run page's answer in the toast even while the dock's line is open`, async () => {
    const { undo, toast } = controller()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 }, { toast: true })
    expect(toast()?.title).toBe(`Answer saved.`)
    expect(undo.lineStatus()).toBeNull()
  })

  it(`takes a standing toast offer onto a line that opens, and ends it when its time is up`, async () => {
    const { answers, undo, toast } = controller()
    await undo.answer(ROW, { option: 0 })
    expect(toast()).toBeDefined()
    undo.lineChanged(true)
    expect(toast()).toBeUndefined()
    expect(undo.lineStatus()?.undo).toBe(true)
    expect(answers.offer.value?.id).toBe(SAVED.id)
    time!.tick(ANSWER_UNDO_MS)
    expect(answers.offer.value).toBeNull()
    expect(undo.lineStatus()).toBeNull()
  })

  it(`keeps a run page's offer in the toast when the dock's line opens`, async () => {
    const { answers, undo, toast } = controller()
    await undo.answer(ROW, { option: 0 }, { toast: true })
    undo.lineChanged(true)
    expect(toast()?.title).toBe(`Answer saved.`)
    expect(undo.lineStatus()).toBeNull()
    expect(answers.offer.value?.id).toBe(SAVED.id)
  })

  it(`keeps the expanded dock shown while its last answer saves, then offers Undo on its line`, async () => {
    time = new FakeTime(Date.parse(`2026-11-12T10:00:00.000Z`))
    // The dock's rows, which the saved answer patches away before the answer call returns.
    const rows = signal<WaitingRow[]>([ROW])
    let saved = (_: WaitingAnswer) => {}
    const answers = createEngineAnswers({
      post: () => new Promise((resolve) => saved = (data) => resolve({ ok: true, data })),
      remove: (id) => Promise.resolve({ ok: true, data: { id } }),
      patch: () => rows.value = [],
      refresh: () => {},
    })
    const toasts = createToastStore()
    const undo = createAnswerUndo(answers, toasts)
    // What `DecisionDockView` does: the expanded dock's visibility opens and closes its line.
    const shown: boolean[] = []
    let was = false
    const stop = effect(() => {
      const open = dockVisible(rows.value, true, undo.lineStatus(), undo.lineSaving())
      shown.push(open)
      if (open === was) return
      was = open
      undo.lineChanged(open)
    })
    try {
      const answering = undo.answer(ROW, { option: 0 })
      saved(SAVED)
      await answering
      expect(shown).not.toContain(false)
      expect(undo.lineStatus()).toMatchObject({ text: `Answer saved.`, undo: true })
      expect(toasts.list.value.find((entry) => entry.id === ANSWER_UNDO_TOAST)).toBeUndefined()
      // Once the offer ends, the dock goes.
      time.tick(ANSWER_UNDO_MS)
      expect(shown.at(-1)).toBe(false)
    } finally {
      stop()
    }
  })

  it(`undoes the offered answer and says so on the line`, async () => {
    const { answers, undo } = controller()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    await undo.undo()
    expect(answers.offer.value).toBeNull()
    expect(undo.lineStatus()).toEqual({ text: `Undone. It needs you again.`, undo: false })
  })
})
