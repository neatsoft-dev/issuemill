import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineRunPage } from "@domain/engine"
import { createEngineRunStore, type EngineRunRead } from "./engine-run.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

/** Lets a settled read, and the device's copy, reach the store. */
const tick = () => new Promise((settle) => setTimeout(settle, 0))

const A = `01a1cd00-0000-7000-8000-00000000000a`
const B = `01a1cd00-0000-7000-8000-00000000000b`
const RUN = { id: A, now: `2026-11-12T10:00:00.000Z`, activity: `Claiming #49.` } as EngineRunPage

/** A store whose reads wait until the test settles them, in any order. */
function store() {
  const pending: { id: string; settle: (read: EngineRunRead) => void }[] = []
  const data = createEngineRunStore({
    read: (id) => new Promise((settle) => pending.push({ id, settle })),
  })
  return { data, pending }
}

describe(`engine run store`, () => {
  it(`reads nothing while no run's page is open, and reads the run when it opens`, async () => {
    const { data, pending } = store()
    await data.refresh()
    expect(pending).toHaveLength(0)
    data.open(A)
    expect(pending.map((p) => p.id)).toEqual([A])
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    expect(data.run.value).toBe(RUN)
  })

  it(`reads again on a refresh while open, and stops once the page closes`, () => {
    const { data, pending } = store()
    const close = data.open(A)
    void data.refresh()
    expect(pending).toHaveLength(2)
    close()
    close()
    void data.refresh()
    expect(pending).toHaveLength(2)
  })

  it(`shows the newer read after a refresh, so a changed activity line replaces the old one`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    void data.refresh()
    const later = { ...RUN, activity: `Opening the PR.` }
    pending[1].settle({ ok: true, run: later })
    await tick()
    expect(data.run.value?.activity).toBe(`Opening the PR.`)
  })

  it(`keeps the last run and records an unreachable server when a read fails`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    void data.refresh()
    pending[1].settle({ ok: false, error: `Server error` })
    await tick()
    expect(data.run.value).toBe(RUN)
    expect(data.failure.value).toBe(`unreachable`)
  })

  it(`clears the run shown and records a refusal when the server refuses`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    void data.refresh()
    pending[1].settle({ ok: false, status: 403, code: `forbidden`, error: `Forbidden` })
    await tick()
    expect(data.run.value).toBeNull()
    expect(data.failure.value).toBe(`refused`)
    expect(data.missing.value).toBeNull()
  })

  it(`records the id of a run the mirror does not hold and shows no run`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    void data.refresh()
    pending[1].settle({ ok: false, missing: true })
    await tick()
    expect(data.missing.value).toBe(A)
    expect(data.run.value).toBeNull()
  })

  it(`drops an answer that a later read overtook`, async () => {
    const { data, pending } = store()
    data.open(A)
    void data.refresh()
    const newer = { ...RUN, now: `2026-11-12T10:05:00.000Z` }
    pending[1].settle({ ok: true, run: newer })
    await tick()
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    expect(data.run.value).toBe(newer)
  })

  it(`clears the last run when another run's page opens, and drops the first run's answer`, async () => {
    const { data, pending } = store()
    const close = data.open(A)
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    void data.refresh()
    close()
    data.open(B)
    expect(data.run.value).toBeNull()
    expect(pending.map((p) => p.id)).toEqual([A, A, B])
    pending[1].settle({ ok: true, run: RUN })
    await tick()
    expect(data.run.value).toBeNull()
  })

  it(`drops an answer that arrives after a sign-out reset`, async () => {
    const { data, pending } = store()
    data.open(A)
    data.reset()
    pending[0].settle({ ok: true, run: RUN })
    await tick()
    expect(data.run.value).toBeNull()
  })

  it(`records a read that threw with no copy as an unreachable server`, async () => {
    const data = createEngineRunStore({ read: () => Promise.reject(new TypeError(`offline`)) })
    data.open(A)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(data.failure.value).toBe(`unreachable`)
    expect(data.readAt.value).toBeNull()
  })

  it(`shows a confirmed stop at once and drops a read that started before it`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: { ...RUN, stop: null } })
    await tick()
    void data.refresh()
    const stop = { askedAt: RUN.now, deadline: `2026-11-12T10:10:00.000Z`, now: false }
    data.applyStop(A, stop)
    expect(data.run.value?.stop).toEqual(stop)
    pending[1].settle({ ok: true, run: { ...RUN, stop: null } })
    await tick()
    expect(data.run.value?.stop).toEqual(stop)
  })

  it(`ignores a stop of a run whose page is not the one shown`, async () => {
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: { ...RUN, stop: null } })
    await tick()
    data.applyStop(B, { askedAt: RUN.now, deadline: null, now: true })
    expect(data.run.value?.stop).toBeNull()
  })

  it(`shows an answer given on the page at once and drops a read that started before it`, async () => {
    const row = { askId: `ask-1`, issue: null, since: RUN.now, answer: null }
    const needsYou = [row] as unknown as EngineRunPage[`needsYou`]
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: { ...RUN, needsYou } })
    await tick()
    void data.refresh()
    const answer = { id: `a`, kind: `answer` as const, option: `Ship`, note: null, at: RUN.now }
    data.applyAnswer(`ask-1`, answer)
    expect(data.run.value?.needsYou[0].answer).toEqual(answer)
    pending[1].settle({ ok: true, run: { ...RUN, needsYou } })
    await tick()
    expect(data.run.value?.needsYou[0].answer).toEqual(answer)
  })

  it(`leaves the page alone for an answer to an ask that is not its own`, async () => {
    const needsYou = [{ askId: `ask-1`, answer: null }] as unknown as EngineRunPage[`needsYou`]
    const { data, pending } = store()
    data.open(A)
    pending[0].settle({ ok: true, run: { ...RUN, needsYou } })
    await tick()
    void data.refresh()
    data.applyAnswer(`ask-2`, { id: `a`, kind: `answer`, option: `Ship`, note: null, at: RUN.now })
    expect(data.run.value?.needsYou[0].answer).toBeNull()
    pending[1].settle({ ok: true, run: { ...RUN, activity: `Later.`, needsYou } })
    await tick()
    expect(data.run.value?.activity).toBe(`Later.`)
  })
})

describe(`engine run store on the device`, () => {
  const LATER = { ...RUN, activity: `Later.` }

  /** A store over a device in memory, whose reads wait until the test settles them. */
  function onDevice() {
    const device = memoryDevice()
    const pending: ((read: EngineRunRead) => void)[] = []
    const data = createEngineRunStore(
      { read: () => new Promise((settle) => pending.push(settle)) },
      device.device,
    )
    return { ...device, data, pending }
  }

  const COPIED = Date.parse(`2026-11-12T09:00:00.000Z`)
  const BAD_GATEWAY: EngineRunRead = { ok: false, status: 502, error: `Bad gateway` }

  it(`deletes the copy of a run the mirror no longer holds and records it missing`, async () => {
    const { data, pending, copies } = onDevice()
    data.open(A)
    pending[0]({ ok: true, run: RUN })
    await tick()
    expect(copies.has(READ_KEYS.engineRun(A))).toBe(true)
    void data.refresh()
    pending[1]({ ok: false, missing: true, status: 404, code: `not_found` })
    await tick()
    expect(data.missing.value).toBe(A)
    expect(data.run.value).toBeNull()
    expect(data.failure.value).toBeNull()
    expect(copies.has(READ_KEYS.engineRun(A))).toBe(false)
  })

  it(`shows the copy with the time it was taken when a proxy answers instead of the server`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineRun(A), RUN, COPIED)
    data.open(A)
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.run.value).toEqual(RUN)
    expect(data.readAt.value).toBe(`2026-11-12T09:00:00.000Z`)
    expect(data.failure.value).toBeNull()
  })

  it(`stops calling the run a copy once the server answers again`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineRun(A), RUN, COPIED)
    data.open(A)
    pending[0](BAD_GATEWAY)
    await tick()
    expect(data.readAt.value).not.toBeNull()
    void data.refresh()
    pending[1]({ ok: true, run: LATER })
    await tick()
    expect(data.run.value).toEqual(LATER)
    expect(data.readAt.value).toBeNull()
    expect(data.failure.value).toBeNull()
  })

  it(`shows the device's copy of the run before the server answers`, async () => {
    const { data, save } = onDevice()
    save(READ_KEYS.engineRun(A), RUN)
    data.open(A)
    await tick()
    expect(data.run.value).toEqual(RUN)
  })

  it(`replaces the copy with the server's answer, and keeps that answer for the next visit`, async () => {
    const { data, pending, save, copies } = onDevice()
    save(READ_KEYS.engineRun(A), RUN)
    data.open(A)
    await tick()
    pending[0]({ ok: true, run: LATER })
    await tick()
    expect(data.run.value).toEqual(LATER)
    expect(copies.get(READ_KEYS.engineRun(A))?.value).toEqual(LATER)
  })

  it(`drops an answer older than a later read`, async () => {
    const { data, pending } = onDevice()
    data.open(A)
    void data.refresh()
    pending[1]({ ok: true, run: LATER })
    await tick()
    pending[0]({ ok: true, run: RUN })
    await tick()
    expect(data.run.value).toEqual(LATER)
  })

  it(`shows each run's own copy`, async () => {
    const { data, pending, save } = onDevice()
    save(READ_KEYS.engineRun(B), { ...RUN, id: B })
    data.open(A)
    pending[0]({ ok: true, run: RUN })
    await tick()
    data.open(B)
    await tick()
    expect(data.run.value?.id).toBe(B)
  })

  it(`shows no copy after a sign-out`, async () => {
    const { data, pending, signOut, copies } = onDevice()
    const close = data.open(A)
    pending[0]({ ok: true, run: RUN })
    await tick()
    expect(copies.has(READ_KEYS.engineRun(A))).toBe(true)
    close()
    data.reset()
    await signOut()
    data.open(A)
    await tick()
    expect(data.run.value).toBeNull()
    expect(copies.size).toBe(0)
  })

  it(`keeps the fresher run on screen when a failed read returns an older saved copy`, async () => {
    const stale = { ...RUN, activity: `Old activity.` }
    let calls = 0
    let resolveSecond!: () => void
    const device = {
      through: async <T>(_key: string, fn: () => Promise<T>) => {
        calls++
        if (calls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
        await new Promise<void>((r) => resolveSecond = r)
        return { value: stale as T, fresh: false, savedAt: 1 }
      },
      clear: () => Promise.resolve(),
    } as unknown as Parameters<typeof createEngineRunStore>[1]
    const data = createEngineRunStore(
      { read: () => Promise.resolve({ ok: true, run: RUN }) },
      device,
    )
    data.open(A)
    await tick()
    expect(data.run.value).toEqual(RUN)
    expect(data.refreshing.value).toBe(false)

    const second = data.refresh()
    expect(data.refreshing.value).toBe(true)
    resolveSecond()
    await second
    expect(data.refreshing.value).toBe(false)
    expect(data.run.value).toEqual(RUN)
    expect(data.readAt.value).toBeNull()
  })
})
