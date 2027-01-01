/**
 * The shared answer and Undo controller: where the Undo offer stands, on the open line (the
 * expanded dock) or in the one toast, as the line opens and closes and the page
 * changes.
 */
import { expect } from "@std/expect"
import { afterEach, describe, it } from "@std/testing/bdd"
import { FakeTime } from "@std/testing/time"
import { effect, signal } from "@preact/signals"
import { createToastStore } from "@spy4x/preact-signals/toast"
import { Toastr } from "@spy4x/preact-ui/toastr"
import { Window } from "happy-dom"
import { h, render } from "preact"
import { act } from "preact/test-utils"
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
  const toast = () =>
    toasts.list.value.find((entry) => String(entry.id).startsWith(ANSWER_UNDO_TOAST))
  return { answers, toasts, undo, toast }
}

const FAILED = `Couldn't undo the answer. Check your connection, then try again.`

/** A controller whose Undo calls wait until `fail` settles the oldest one. */
function failing() {
  time = new FakeTime(Date.parse(`2026-11-12T10:00:00.000Z`))
  const removes: string[] = []
  const held: ((code?: string) => void)[] = []
  let saves = 0
  const answers = createEngineAnswers({
    post: () => {
      const id = ++saves === 1 ? SAVED.id : `${SAVED.id}-${saves}`
      return Promise.resolve({ ok: true, data: { ...SAVED, id } })
    },
    remove: (id) => {
      removes.push(id)
      return new Promise((resolve, reject) =>
        held.push((code) =>
          code ? resolve({ ok: false, code, message: `Gone` }) : reject(new TypeError(`offline`))
        )
      )
    },
    patch: () => {},
    refresh: () => {},
  })
  const toasts = createToastStore()
  const undo = createAnswerUndo(answers, toasts)
  const offers = () => toasts.list.value.filter((toast) => toast.action !== undefined)
  const fail = (code?: string) => held.shift()!(code)
  return { answers, toasts, undo, offers, removes, fail }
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
      expect(toasts.list.value).toEqual([])
      // Once the offer ends, the dock goes.
      time.tick(ANSWER_UNDO_MS)
      expect(shown.at(-1)).toBe(false)
    } finally {
      stop()
    }
  })

  it(`offers Undo on the line for 10 s more after it fails, and a second press sends it again`, async () => {
    const { answers, undo, removes, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    time!.tick(9_000)
    const first = undo.undo()
    fail()
    await first
    expect(undo.lineStatus()).toMatchObject({ text: FAILED, undo: true, failed: true })
    time!.tick(ANSWER_UNDO_MS - 1)
    expect(undo.lineStatus()?.undo).toBe(true)
    void undo.undo()
    expect(removes.length).toBe(2)
    expect(answers.offer.value?.id).toBe(SAVED.id)
  })

  it(`ends the offer 10 s after a failed Undo`, async () => {
    const { answers, undo, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    fail()
    await first
    time!.tick(ANSWER_UNDO_MS)
    expect(answers.offer.value).toBeNull()
  })

  it(`offers Undo in an error toast after it fails with the line closed`, async () => {
    const { undo, offers, fail } = failing()
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    fail()
    await first
    expect(offers()).toMatchObject([{ type: `error`, title: FAILED }])
    expect(offers()[0].action).toBeDefined()
  })

  it(`keeps a run page's failed Undo in the toast while the dock's line is open`, async () => {
    const { undo, offers, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 }, { toast: true })
    const first = undo.undo()
    fail()
    await first
    expect(undo.lineStatus()).toBeNull()
    expect(offers()).toMatchObject([{ type: `error`, title: FAILED }])
  })

  it(`says why an Undo was refused for good, and offers it no more`, async () => {
    const { answers, undo, offers, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    fail(`ANSWER_UNDONE`)
    await first
    expect(undo.lineStatus()).toEqual({ text: `Gone`, undo: false })
    expect([answers.offer.value, offers().length]).toEqual([null, 0])
  })

  it(`moves a refusal the line can no longer show into a toast`, async () => {
    const { undo, toasts, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    fail(`ANSWER_UNDONE`)
    await first
    // The last row left already, so the dock goes and takes its line with it.
    undo.lineChanged(false)
    expect(toasts.list.value.map((toast) => toast.body)).toEqual([`Gone`])
  })

  it(`holds the offer while its Undo is in flight, past its 10 s, with no second offer`, async () => {
    const { answers, undo, offers, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    time!.tick(ANSWER_UNDO_MS * 2)
    expect(undo.lineStatus()).toMatchObject({ text: `Answer saved.`, undo: true, busy: true })
    undo.offerInToast()
    undo.lineChanged(false)
    undo.lineChanged(true)
    undo.lineChanged(false)
    expect(offers()).toEqual([])
    expect(answers.offer.value?.id).toBe(SAVED.id)
    fail()
    await first
    expect(offers()).toMatchObject([{ type: `error`, title: FAILED }])
  })

  it(`keeps a newer offer when the older Undo fails, and says so in a toast`, async () => {
    const { answers, undo, toasts, fail } = failing()
    undo.lineChanged(true)
    await undo.answer(ROW, { option: 0 })
    const first = undo.undo()
    await undo.answer({ ...ROW, askId: `b` }, { option: 0 })
    fail()
    await first
    expect(answers.offer.value?.id).toBe(`${SAVED.id}-2`)
    expect(undo.lineStatus()).toMatchObject({ text: `Answer saved.`, undo: true })
    expect(toasts.list.value.map((toast) => [toast.type, toast.body])).toEqual([
      [`error`, FAILED],
    ])
  })

  it(`holds the line until both of two answers settle`, async () => {
    time = new FakeTime(Date.parse(`2026-11-12T10:00:00.000Z`))
    const settle: ((data: WaitingAnswer) => void)[] = []
    const answers = createEngineAnswers({
      post: () => new Promise((resolve) => settle.push((data) => resolve({ ok: true, data }))),
      remove: (id) => Promise.resolve({ ok: true, data: { id } }),
      patch: () => {},
      refresh: () => {},
    })
    const undo = createAnswerUndo(answers, createToastStore())
    undo.lineChanged(true)
    const first = undo.answer(ROW, { option: 0 })
    const second = undo.answer({ ...ROW, askId: `b` }, { option: 0 })
    settle[1]({ ...SAVED, id: `second` })
    await second
    expect(undo.lineSaving()).toBe(true)
    settle[0](SAVED)
    await first
    expect(undo.lineSaving()).toBe(false)
    expect(answers.offer.value?.id).toBe(`second`)
  })

  it(`keeps the toast's Undo button working after a call that fails at once`, async () => {
    const window = new Window({ url: `http://app.localhost/` })
    const own = { document: globalThis.document, HTMLElement: globalThis.HTMLElement }
    Object.assign(globalThis, { document: window.document, HTMLElement: window.HTMLElement })
    const root = window.document.createElement(`div`)
    window.document.body.appendChild(root)
    const removes: string[] = []
    const answers = createEngineAnswers({
      post: () => Promise.resolve({ ok: true, data: SAVED }),
      remove: (id) => {
        removes.push(id)
        return Promise.reject(new TypeError(`Failed to fetch`))
      },
      patch: () => {},
      refresh: () => {},
    })
    const toasts = createToastStore()
    const undo = createAnswerUndo(answers, toasts)
    const Host = () =>
      h(Toastr, { toasts: toasts.list.value, onDismiss: toasts.remove, corner: `bottom-right` })
    const press = async () => {
      await act(async () => {
        const button = root.querySelector(`[data-e2e=now-answer-undo]`)
        ;(button as unknown as HTMLElement).click()
        // The call fails within a few microtasks, before the list is drawn again.
        for (let tick = 0; tick < 20; tick++) await Promise.resolve()
      })
    }
    try {
      await act(() => render(h(Host, {}), root as unknown as Element))
      await act(() => undo.answer(ROW, { option: 0 }))
      await press()
      await press()
      expect(removes.length).toBe(2)
    } finally {
      await act(() => render(null, root as unknown as Element))
      Object.assign(globalThis, own)
      await window.happyDOM.close()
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
