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
  it(`keeps the draft after a refusal or changed options and drops an empty edit`, async () => {
    for (const code of [`ANSWER_EMPTY`, `ANSWER_OPTION_INVALID`]) {
      const { state } = answers({ ok: false, code, message: `Try again` })
      state.notes.set(ASK_ID, `  Keep this  `)
      await state.answer(row(), { option: 0 })
      expect(state.notes.get(ASK_ID)).toBe(`  Keep this  `)
      state.notes.set(ASK_ID, ``)
      expect(state.notes.get(ASK_ID)).toBeUndefined()
    }
  })

  it(`clears only the saved or handled draft and leaves Undo blank`, async () => {
    for (const code of [`ASK_NOT_WAITING`, `ASK_ANSWERED`, undefined]) {
      const { state } = answers(code ? { ok: false, code, message: `Conflict` } : undefined)
      state.notes.set(ASK_ID, `First`)
      state.notes.set(ASK_B, `Second`)
      await state.answer(row(), { note: `First` })
      expect(state.notes.get(ASK_ID)).toBeUndefined()
      expect(state.notes.get(ASK_B)).toBe(`Second`)
      if (!code) {
        await state.undo()
        expect(state.notes.get(ASK_ID)).toBeUndefined()
      }
    }
  })

  it(`ignores late saves across a session reset`, async () => {
    const { state, give, settle } = held()
    state.notes.set(ASK_ID, `First`)
    const pending = give(ASK_ID)
    state.reset()
    expect(state.notes.get(ASK_ID)).toBeUndefined()
    state.notes.set(ASK_ID, `New session`)
    settle[ASK_ID]!({ ok: true, data: SAVED })
    await pending
    expect(state.notes.get(ASK_ID)).toBe(`New session`)
  })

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
    expect(state.answering.value.size).toBe(0)
  })

  it(`reads again, with no error in the panel, when the row was answered or closed meanwhile`, async () => {
    for (const code of [`ASK_NOT_WAITING`, `ASK_ANSWERED`]) {
      const { state, calls } = answers({ ok: false, code, message: `Conflict` })
      expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `handled` })
      expect([calls.refreshed, calls.patched, state.answering.value.size]).toEqual([1, [], 0])
    }
  })

  it(`keeps any other refusal for the panel, with the API's words`, async () => {
    const message = `Pick an option or write a note. Nothing changed.`
    const { state, calls } = answers({ ok: false, code: `ANSWER_EMPTY`, message })
    expect(await state.answer(row(), {})).toEqual({ kind: `failed` })
    expect(state.answering.value.get(ASK_ID)).toEqual({
      row: row(),
      pending: false,
      error: message,
    })
    expect([calls.refreshed, state.offer.value]).toEqual([0, null])
  })

  it(`keeps the panel's error and reads again when the option moved since the page loaded`, async () => {
    const message = `This option isn't one of the choices here. Nothing changed.`
    const { state, calls } = answers({ ok: false, code: `ANSWER_OPTION_INVALID`, message })
    expect(await state.answer(row(), { option: 0 })).toEqual({ kind: `failed` })
    expect(state.answering.value.get(ASK_ID)).toEqual({
      row: row(),
      pending: false,
      error: message,
    })
    expect([calls.refreshed, calls.patched, state.offer.value]).toEqual([1, [], null])
  })

  it(`says the connection failed when the call itself throws`, async () => {
    const state = createEngineAnswers({
      post: () => Promise.reject(new TypeError(`Failed to fetch`)),
      remove: () => Promise.reject(new TypeError(`Failed to fetch`)),
      patch: () => {},
      refresh: () => {},
    })
    state.notes.set(ASK_ID, `Try again`)
    await state.answer(row(), { option: 0 })
    expect(state.notes.get(ASK_ID)).toBe(`Try again`)
    expect(state.answering.value.get(ASK_ID)?.error).toBe(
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
      retry: true,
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
    state.notes.set(ASK_ID, `Draft`)
    const first = state.answer(row(), { option: 0 })
    expect(state.answering.value.get(ASK_ID)).toEqual({ row: row(), pending: true, error: null })
    const second = state.answer(row(), { option: 0 })
    // Counted before any await, so a second post fails here and never leaves the test waiting.
    expect(posted.length).toBe(1)
    expect(state.notes.get(ASK_ID)).toBe(`Draft`)
    settle({ ok: true, data: SAVED })
    expect(await second).toEqual({ kind: `failed` })
    await first
  })
})

describe(`Undo of an answer`, () => {
  it(`ignores an Undo that finishes after sign-out`, async () => {
    const { state, calls } = answers()
    await state.answer(row(), { option: 0 })
    const pending = state.undo()
    state.reset()
    expect(await pending).toEqual({ kind: `none` })
    expect(calls.patched).toEqual([[ASK_ID, SAVED]])
  })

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
    expect(await state.undo()).toEqual({ kind: `failed`, message, retry: false })
    expect(calls.refreshed).toBe(1)
  })
})

const ASK_B = `01900000-0000-7000-8000-0000000000a2`
const SAVED_B = { ...SAVED, id: `01900000-0000-7000-8000-0000000000b2` }

/** An answers state whose posts wait until the test settles them, by ask id. */
function held(remove: () => Promise<AnswerCall<{ id: string }>> = removed) {
  const posted: string[] = []
  const removes: string[] = []
  const settle: Record<string, (call: AnswerCall<WaitingAnswer>) => void> = {}
  const state = createEngineAnswers({
    post: (body) => {
      const id = `askId` in body ? body.askId : body.issue
      posted.push(id)
      return new Promise((resolve) => settle[id] = resolve)
    },
    remove: (id) => {
      removes.push(id)
      return remove()
    },
    patch: () => {},
    refresh: () => {},
  })
  const give = (askId: string) => state.answer(row({ askId }), { option: 0 })
  return { state, posted, removes, settle, give }
}

const removed = () => Promise.resolve({ ok: true as const, data: { id: `` } })

describe(`two answers at once`, () => {
  it(`posts a second row's answer while the first is pending, each pending under its row`, () => {
    const { state, posted, give } = held()
    void give(ASK_ID)
    void give(ASK_B)
    expect(posted).toEqual([ASK_ID, ASK_B])
    expect([...state.answering.value.keys()]).toEqual([ASK_ID, ASK_B])
  })

  it(`keeps the offer of the answer given last when the earlier one settles after it`, async () => {
    const { state, settle, give } = held()
    state.notes.set(ASK_ID, `First`)
    state.notes.set(ASK_B, `Second`)
    const first = give(ASK_ID)
    const second = give(ASK_B)
    settle[ASK_B]?.({ ok: true, data: SAVED_B })
    await second
    expect(state.notes.get(ASK_ID)).toBe(`First`)
    expect(state.notes.get(ASK_B)).toBeUndefined()
    settle[ASK_ID]?.({ ok: true, data: SAVED })
    await first
    expect(state.notes.get(ASK_ID)).toBeUndefined()
    expect(state.offer.value?.id).toBe(SAVED_B.id)
    expect([...state.answeredHere.value]).toEqual([ASK_B, ASK_ID])
  })

  it(`moves the offer on to the later answer when it settles second`, async () => {
    const { state, settle, give } = held()
    const first = give(ASK_ID)
    const second = give(ASK_B)
    settle[ASK_ID]?.({ ok: true, data: SAVED })
    await first
    settle[ASK_B]?.({ ok: true, data: SAVED_B })
    await second
    expect(state.offer.value?.id).toBe(SAVED_B.id)
  })
})

describe(`a failed Undo`, () => {
  it(`keeps the offer during the call and after it, so Undo can be pressed again`, async () => {
    const { state, settle, give, removes } = held(() => Promise.reject(new TypeError(`offline`)))
    const first = give(ASK_ID)
    settle[ASK_ID]?.({ ok: true, data: SAVED })
    await first
    const undone = state.undo()
    expect(state.offer.value?.id).toBe(SAVED.id)
    expect(await undone).toMatchObject({ kind: `failed`, retry: true })
    expect(state.offer.value?.id).toBe(SAVED.id)
    await state.undo()
    expect(removes).toEqual([SAVED.id, SAVED.id])
  })

  it(`ends the offer when the API refuses the Undo for good`, async () => {
    for (const code of [`ANSWER_UNDONE`, `ANSWER_NOT_FOUND`]) {
      const { state, settle, give } = held(() =>
        Promise.resolve({ ok: false, code, message: `Gone` })
      )
      const first = give(ASK_ID)
      settle[ASK_ID]?.({ ok: true, data: SAVED })
      await first
      expect(await state.undo()).toMatchObject({ kind: `failed`, retry: false })
      expect(state.offer.value).toBeNull()
    }
  })

  it(`sends one call when Undo is pressed twice at once`, async () => {
    const { state, settle, give, removes } = held()
    const first = give(ASK_ID)
    settle[ASK_ID]?.({ ok: true, data: SAVED })
    await first
    const both = [state.undo(), state.undo()]
    expect((await both[1]).kind).toBe(`none`)
    await both[0]
    expect(removes.length).toBe(1)
    expect(state.answeredHere.value.has(ASK_ID)).toBe(false)
  })

  it(`undoes an earlier answer by id even after another item is answered`, async () => {
    const idA = `01900000-0000-7000-8000-0000000000b1`
    const idB = `01900000-0000-7000-8000-0000000000b2`
    const askB = `01900000-0000-7000-8000-0000000000a2`
    const removed: string[] = []
    const patched: [string, WaitingAnswer | null][] = []
    const state = createEngineAnswers({
      post: (body) => {
        const askId = `askId` in body ? body.askId : ``
        return Promise.resolve({
          ok: true,
          data: { ...SAVED, id: askId === ASK_ID ? idA : idB },
        })
      },
      remove: (id) => {
        removed.push(id)
        return Promise.resolve({ ok: true, data: { id } })
      },
      patch: (key, answer) => patched.push([key, answer]),
      refresh: () => {},
    })
    await state.answer(row({ askId: ASK_ID }), { option: 0 })
    await state.answer(row({ askId: askB }), { option: 0 })
    expect(state.offer.value?.id).toBe(idB)

    const outcome = await state.undo(idA)
    expect(outcome.kind).toBe(`undone`)
    expect(removed).toEqual([idA])
    expect(state.answeredHere.value.has(ASK_ID)).toBe(false)
    expect(state.answeredHere.value.has(askB)).toBe(true)
    expect(state.offer.value?.id).toBe(idB)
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
