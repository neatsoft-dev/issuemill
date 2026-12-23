import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { EnginePushStatus, TestPushRequest } from "@domain/engine"
import {
  createEnginePushesStore,
  type EnginePushesDependencies,
  type EnginePushesRead,
} from "./engine-pushes.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

const STATUS: EnginePushStatus = {
  state: {
    on: true,
    host: `ntfy.example.com`,
    topic: `owner-alerts`,
    live: true,
    reason: null,
    recordedAt: `2026-12-15T10:00:00.000Z`,
  },
  test: null,
}

const WAITING: TestPushRequest = {
  id: `01a1cd00-0000-7000-8000-000000000001`,
  requestedAt: `2026-12-15T10:01:00.000Z`,
  doneAt: null,
  sent: null,
  detail: null,
}

/** A store whose reads and test asks wait until the test settles them, in any order. */
function fake() {
  const reads: ((read: EnginePushesRead) => void)[] = []
  const tests: { settle: (request: TestPushRequest) => void; fail: (cause: unknown) => void }[] = []
  const dependencies: EnginePushesDependencies = {
    read: () => new Promise((settle) => reads.push(settle)),
    test: () => new Promise((settle, fail) => tests.push({ settle, fail })),
  }
  return { store: createEnginePushesStore(dependencies), reads, tests }
}

const settled = () => new Promise((done) => setTimeout(done))

describe(`engine pushes store`, () => {
  it(`reads nothing while the page is closed, and reads once the page opens`, async () => {
    const { store, reads } = fake()
    await Promise.race([store.refresh(), settled()])
    expect(reads.length).toBe(0)
    const close = store.open()
    expect(reads.length).toBe(1)
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value).toEqual(STATUS)
    close()
    void store.refresh()
    expect(reads.length).toBe(1)
  })

  it(`reads again on a change hint while open, keeping only the newest answer`, async () => {
    const { store, reads } = fake()
    store.open()
    void store.refresh()
    expect(reads.length).toBe(2)
    const newer = { ...STATUS, test: WAITING }
    reads[1]({ ok: true, status: newer })
    await settled()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value?.test?.id).toBe(WAITING.id)
  })

  it(`drops an answer that arrives after the page closed`, async () => {
    const { store, reads } = fake()
    const close = store.open()
    close()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value).toBeNull()
  })

  it(`says the read was refused and drops what it showed on a 403`, async () => {
    const { store, reads } = fake()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    void store.refresh()
    reads[1]({ ok: false, error: `Only an administrator.`, status: 403, code: `ENGINE_ADMIN_ONLY` })
    await settled()
    expect(store.failure.value).toBe(`refused`)
    expect(store.status.value).toBeNull()
  })

  it(`keeps what it showed and says the server was unreachable when a read fails otherwise`, async () => {
    const { store, reads } = fake()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    void store.refresh()
    reads[1]({ ok: false, error: `Bad gateway`, status: 502 })
    await settled()
    expect(store.failure.value).toBe(`unreachable`)
    expect(store.status.value).toEqual(STATUS)
    void store.refresh()
    reads[2]({ ok: true, status: STATUS })
    await settled()
    expect(store.failure.value).toBeNull()
  })

  it(`says the server was unreachable when a read throws`, async () => {
    const store = createEnginePushesStore({
      read: () => Promise.reject(new TypeError(`fetch failed`)),
      test: () => Promise.reject(new Error(`unused`)),
    })
    store.open()
    await settled()
    expect(store.failure.value).toBe(`unreachable`)
  })

  it(`asks for one test push at a time and shows the request it answered at once`, async () => {
    const { store, reads, tests } = fake()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    void store.sendTestPush()
    void store.sendTestPush()
    expect(tests.length).toBe(1)
    expect(store.testPending.value).toBe(true)
    tests[0].settle(WAITING)
    await settled()
    expect(store.testPending.value).toBe(false)
    expect(store.status.value?.test).toEqual(WAITING)
    expect(store.testMessage.value).toBeNull()
  })

  it(`shows the refusal's words when the ask is refused, and clears them on the next ask`, async () => {
    const { store, reads, tests } = fake()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    void store.sendTestPush()
    tests[0].fail(
      new RealtimeRequestError(`forbidden`, `Only an administrator can steer the engine.`),
    )
    await settled()
    expect(store.testMessage.value).toBe(`Only an administrator can steer the engine.`)
    expect(store.testPending.value).toBe(false)
    void store.sendTestPush()
    expect(store.testMessage.value).toBeNull()
  })

  it(`words a server fault on a test push as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const { store, tests } = fake()
      void store.sendTestPush()
      tests[0].fail(new RealtimeRequestError(code, `internal error`))
      await settled()
      expect(store.testMessage.value).toBe(
        `The server couldn't save this change. Try again in a minute.`,
      )
    }
  })

  it(`says to check the connection when the ask failed without the server's words`, async () => {
    const { store, reads, tests } = fake()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    void store.sendTestPush()
    tests[0].fail(new TypeError(`fetch failed`))
    await settled()
    expect(store.testMessage.value).toBe(
      `Couldn't ask for a test push. Check your connection, then try again.`,
    )
  })

  it(`forgets everything on reset, and an answer in flight is dropped`, async () => {
    const { store, reads } = fake()
    store.open()
    store.reset()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value).toBeNull()
    expect(store.failure.value).toBeNull()
  })
})

describe(`engine pushes store on the device`, () => {
  const OLD: EnginePushStatus = { ...STATUS, state: { ...STATUS.state!, live: false } }

  /** A store over a device in memory, whose reads wait until the test settles them. */
  function onDevice() {
    const device = memoryDevice()
    const reads: ((read: EnginePushesRead) => void)[] = []
    const store = createEnginePushesStore({
      read: () => new Promise((settle) => reads.push(settle)),
      test: () => Promise.reject(new Error(`unused`)),
    }, device.device)
    return { ...device, store, reads }
  }

  it(`shows the device's copy at once, before the server answers`, async () => {
    const { store, save } = onDevice()
    save(READ_KEYS.enginePushes, OLD)
    store.open()
    await settled()
    expect(store.status.value).toEqual(OLD)
  })

  it(`replaces the copy with the server's answer and keeps that answer on the device`, async () => {
    const { store, reads, save, copies } = onDevice()
    save(READ_KEYS.enginePushes, OLD)
    store.open()
    await settled()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value).toEqual(STATUS)
    expect(copies.get(READ_KEYS.enginePushes)?.value).toEqual(STATUS)
  })

  it(`keeps the answer on the device when there was no copy`, async () => {
    const { store, reads, copies } = onDevice()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    expect(store.status.value).toEqual(STATUS)
    expect(copies.get(READ_KEYS.enginePushes)?.value).toEqual(STATUS)
  })

  it(`keeps the copy shown and says the server was unreachable when the read fails`, async () => {
    const { store, reads, save } = onDevice()
    save(READ_KEYS.enginePushes, OLD)
    store.open()
    await settled()
    reads[0]({ ok: false, error: `Bad gateway`, status: 502 })
    await settled()
    expect(store.status.value).toEqual(OLD)
    expect(store.failure.value).toBe(`unreachable`)
  })

  it(`drops the copy shown, and the copy on the device, when the server refuses this person`, async () => {
    const { store, reads, save, copies } = onDevice()
    save(READ_KEYS.enginePushes, OLD)
    store.open()
    await settled()
    reads[0]({ ok: false, error: `Only an administrator.`, status: 403, code: `ENGINE_ADMIN_ONLY` })
    await settled()
    expect(store.status.value).toBeNull()
    expect(store.failure.value).toBe(`refused`)
    expect(copies.has(READ_KEYS.enginePushes)).toBe(false)
  })

  it(`never lets the copy replace an answer already shown`, async () => {
    const { store, reads, save } = onDevice()
    store.open()
    reads[0]({ ok: true, status: STATUS })
    await settled()
    save(READ_KEYS.enginePushes, OLD)
    void store.refresh()
    await settled()
    expect(store.status.value).toEqual(STATUS)
  })

  it(`drops a copy that arrives after the page closed or the store reset`, async () => {
    const { store, save } = onDevice()
    save(READ_KEYS.enginePushes, OLD)
    store.open()()
    await settled()
    expect(store.status.value).toBeNull()
    store.open()
    store.reset()
    await settled()
    expect(store.status.value).toBeNull()
  })
})
