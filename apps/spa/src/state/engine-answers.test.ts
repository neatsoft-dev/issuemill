import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineOverview, WaitingAnswer, WaitingRow } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import {
  type AnswerCall,
  answerCall,
  type AnswerRequest,
  createEngineAnswers,
  withAnswer,
} from "./engine-answers.ts"

const ASK_ID = `01900000-0000-7000-8000-0000000000a1`
const SINCE = `2026-11-12T08:00:00.000Z`

const row = (over: Partial<WaitingRow> = {}): WaitingRow => ({
  project: `seed`,
  kind: `decision`,
  title: `Ship v2?`,
  url: null,
  issue: `spy4x/seed#12`,
  runId: null,
  reason: ``,
  options: [{ label: `Ship today`, detail: `` }],
  context: ``,
  since: SINCE,
  ask: true,
  pushedAt: null,
  askId: ASK_ID,
  answer: null,
  ...over,
})

const BLOCKED = row({ kind: `blocked`, askId: null, options: [], ask: false })

const SAVED: WaitingAnswer = {
  id: `01900000-0000-7000-8000-0000000000b1`,
  kind: `answer`,
  option: `Ship today`,
  note: null,
  at: `2026-11-12T09:32:00.000Z`,
}

/** The answers state over fake calls that answer with `post` and `remove`, recording each call. */
function answers(
  post: AnswerCall<WaitingAnswer> = { ok: true, data: SAVED },
  remove: AnswerCall<{ id: string }> = { ok: true, data: { id: SAVED.id } },
) {
  const calls = {
    posted: [] as AnswerRequest[],
    removed: [] as string[],
    patched: [] as [string, WaitingAnswer | null][],
    refreshed: 0,
  }
  const state = createEngineAnswers({
    post: (body) => {
      calls.posted.push(body)
      return Promise.resolve(post)
    },
    remove: (id) => {
      calls.removed.push(id)
      return Promise.resolve(remove)
    },
    patch: (key, answer) => calls.patched.push([key, answer]),
    refresh: () => calls.refreshed++,
  })
  return { state, calls }
}

describe(`answers to Now's rows`, () => {
  it(`posts an ask's id, option with the label it showed and note, and a blocked item's issue and since without an option`, async () => {
    const { state, calls } = answers()
    const options = [{ label: `A. Ship today`, detail: `` }, { label: `B. Wait`, detail: `` }]
    await state.answer(row({ options }), { option: 1, note: `Go` })
    await state.answer(row(), {})
    await state.answer(row(), { note: `Neither` })
    await state.answer(BLOCKED, { note: `Looked at it` })
    expect(calls.posted).toEqual([
      { askId: ASK_ID, option: 1, optionLabel: `B. Wait`, note: `Go` },
      { askId: ASK_ID },
      { askId: ASK_ID, note: `Neither` },
      { issue: `spy4x/seed#12`, since: SINCE, note: `Looked at it` },
    ])
  })

  it(`puts a saved answer on its row at once and offers its Undo`, async () => {
    const { state, calls } = answers()
    expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `saved`, answer: SAVED })
    expect(calls.patched).toEqual([[ASK_ID, SAVED]])
    expect(state.offer.value).toEqual({ id: SAVED.id, key: ASK_ID, done: false })
    expect(state.answering.value).toBeNull()
  })

  it(`reads again, with no error in the panel, when the row was answered or closed meanwhile`, async () => {
    for (const code of [`ASK_NOT_WAITING`, `ASK_ANSWERED`]) {
      const { state, calls } = answers({ ok: false, code, message: `Conflict` })
      expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `handled` })
      expect([calls.refreshed, calls.patched, state.answering.value]).toEqual([1, [], null])
    }
  })

  it(`keeps any other refusal for the panel, with the API's words`, async () => {
    const message = `Pick an option or write a note. Nothing changed.`
    const { state, calls } = answers({ ok: false, code: `ANSWER_EMPTY`, message })
    expect(await state.answer(row(), {})).toEqual({ kind: `failed` })
    expect(state.answering.value).toEqual({ key: ASK_ID, pending: false, error: message })
    expect([calls.refreshed, state.offer.value]).toEqual([0, null])
  })

  it(`keeps the panel's error and reads again when the option moved since the page loaded`, async () => {
    const message = `This option isn't one of the choices here. Nothing changed.`
    const { state, calls } = answers({ ok: false, code: `ANSWER_OPTION_INVALID`, message })
    expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `failed` })
    expect(state.answering.value).toEqual({ key: ASK_ID, pending: false, error: message })
    expect([calls.refreshed, calls.patched, state.offer.value]).toEqual([1, [], null])
  })

  it(`says the connection failed when the call itself throws`, async () => {
    const state = createEngineAnswers({
      post: () => Promise.reject(new TypeError(`Failed to fetch`)),
      remove: () => Promise.reject(new TypeError(`Failed to fetch`)),
      patch: () => {},
      refresh: () => {},
    })
    await state.answer(row(), { option: 0 })
    expect(state.answering.value?.error).toBe(
      `Couldn't save the answer. Check your connection, then try again.`,
    )
  })

  it(`says the connection failed when the Undo call itself throws`, async () => {
    const state = createEngineAnswers({
      post: () => Promise.resolve({ ok: true, data: SAVED }),
      remove: () => Promise.reject(new TypeError(`Failed to fetch`)),
      patch: () => {},
      refresh: () => {},
    })
    await state.answer(row(), { option: 0 })
    expect(await state.undo()).toEqual({
      kind: `failed`,
      message: `Couldn't undo the answer. Check your connection, then try again.`,
    })
  })

  it(`is pending while it saves, and refuses a second answer then`, async () => {
    let settle: (call: AnswerCall<WaitingAnswer>) => void = () => {}
    const posted: AnswerRequest[] = []
    const state = createEngineAnswers({
      post: (body) => {
        posted.push(body)
        return new Promise((resolve) => settle = resolve)
      },
      remove: () => Promise.resolve({ ok: true, data: { id: `` } }),
      patch: () => {},
      refresh: () => {},
    })
    const first = state.answer(row(), { option: 0 })
    expect(state.answering.value).toEqual({ key: ASK_ID, pending: true, error: null })
    expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `failed` })
    settle({ ok: true, data: SAVED })
    await first
    expect(posted.length).toBe(1)
  })
})

describe(`Undo of an answer`, () => {
  it(`deletes the last saved answer and takes it off its row, once`, async () => {
    const { state, calls } = answers()
    await state.answer(row(), { option: 0 })
    expect(await state.undo()).toEqual({ kind: `undone` })
    expect(calls.removed).toEqual([SAVED.id])
    expect(calls.patched.at(-1)).toEqual([ASK_ID, null])
    expect(await state.undo()).toEqual({ kind: `none` })
    expect(calls.removed.length).toBe(1)
  })

  it(`does nothing once the offer is dismissed`, async () => {
    const { state, calls } = answers()
    await state.answer(row(), { option: 0 })
    state.dismiss(`another answer`)
    expect(state.offer.value).not.toBeNull()
    state.dismiss(SAVED.id)
    expect(await state.undo()).toEqual({ kind: `none` })
    expect(calls.removed).toEqual([])
  })

  it(`says why an Undo failed, and reads again`, async () => {
    const message = `This answer is undone already. Nothing changed.`
    const { state, calls } = answers(undefined, {
      ok: false,
      code: `ANSWER_UNDONE`,
      message,
    })
    await state.answer(row(), { option: 0 })
    expect(await state.undo()).toEqual({ kind: `failed`, message })
    expect(calls.refreshed).toBe(1)
  })
})

describe(`withAnswer`, () => {
  it(`puts the answer on the matching row only, and leaves an overview without it alone`, () => {
    const overview = {
      waiting: { rows: [row(), BLOCKED], checkedAt: null, failures: [] },
    } as unknown as EngineOverview
    const next = withAnswer(overview, `blocked:spy4x/seed#12:${SINCE}`, SAVED)
    expect(next.waiting.rows.map((each) => each.answer)).toEqual([null, SAVED])
    expect(withAnswer(overview, `no such row`, SAVED)).toBe(overview)
  })
})

describe(`answerCall`, () => {
  it(`gives a command's result as its data`, async () => {
    expect(await answerCall(Promise.resolve(SAVED))).toEqual({ ok: true, data: SAVED })
  })

  it(`gives the API's refusal as its reason and its words`, async () => {
    const message = `This no longer needs you. Nothing changed.`
    const refusal = new RealtimeRequestError(`conflict`, message, { code: `ASK_NOT_WAITING` }, {
      reason: `ASK_NOT_WAITING`,
    })
    expect(await answerCall(Promise.reject(refusal))).toEqual({
      ok: false,
      code: `ASK_NOT_WAITING`,
      message,
    })
  })

  it(`passes on a failure that is no refusal as it is`, async () => {
    const lost = new TypeError(`Failed to fetch`)
    await expect(answerCall(Promise.reject(lost))).rejects.toBe(lost)
  })
})
