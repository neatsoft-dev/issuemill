import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { stub } from "@std/testing/mock"
import type { DigestPage, DigestRow } from "@domain/engine"
import {
  createDigestsStore,
  createDigestStore,
  type DigestRead,
  type DigestsRead,
  engineDigestsPath,
} from "./engine-digests.ts"
import { memoryDevice } from "./memory-reads.ts"
import { READ_KEYS } from "./read-keys.ts"

const id = (n: number) => `01a1cd00-0000-7000-8000-${String(n).padStart(12, `0`)}`
const row = (n: number): DigestRow => ({ id: id(n), at: ``, since: ``, done: null })
const PAGE = {
  ...row(1),
  text: `x`,
  summary: null,
  previousId: null,
  previousAt: null,
  nextId: null,
  nextAt: null,
}

/** Stores whose reads wait until the test settles them, in any order. */
function stores(device = memoryDevice().device) {
  const lists: { before: string | null; settle: (read: DigestsRead) => void }[] = []
  const reads: { id: string; settle: (read: DigestRead) => void }[] = []
  const dependencies = {
    list: (before: string | null) =>
      new Promise<DigestsRead>((settle) => lists.push({ before, settle })),
    read: (id: string) => new Promise<DigestRead>((settle) => reads.push({ id, settle })),
  }
  return {
    list: createDigestsStore(dependencies, device),
    one: createDigestStore(dependencies, device),
    lists,
    reads,
  }
}

describe(`saved digests`, () => {
  const first = { digests: [row(1)], next: id(1) }
  const at = new Date(0).toISOString()

  it(`keeps the saved digest on a proxy 404 and offers retry without a copy`, async () => {
    using _fetch = stub(
      globalThis,
      "fetch",
      () => Promise.resolve(new Response(`proxy`, { status: 404 })),
    )
    const { device, copies, save } = memoryDevice()
    save(READ_KEYS.engineDigest(id(1)), PAGE)
    const one = createDigestStore(undefined, device)
    await one.open(id(1))
    expect(one.digest.value).toEqual(PAGE)
    expect(one.readAt.value).toBe(at)
    expect(copies.size).toBe(1)
    await one.open(id(2))
    expect(one.missing.value).toBeNull()
    expect(one.error.value).toBeTruthy()
  })

  it(`deletes the saved digest when the API reports not_found`, async () => {
    const body = { error: { code: `not_found`, message: `missing` } }
    using _fetch = stub(
      globalThis,
      "fetch",
      () => Promise.resolve(Response.json(body, { status: 404 })),
    )
    const { device, copies, save } = memoryDevice()
    save(READ_KEYS.engineDigest(id(1)), PAGE)
    const one = createDigestStore(undefined, device)
    await one.open(id(1))
    expect(one.missing.value).toBe(id(1))
    expect(copies.size).toBe(0)
  })

  it(`clears visible and saved rows when Show more is refused despite a pending hint`, async () => {
    const { device, copies } = memoryDevice()
    const { list, lists } = stores(device)
    const initial = list.open()
    lists[0].settle({ ok: true, list: first })
    await initial
    const hint = list.refresh()
    const more = list.loadMore()
    lists[2].settle({ ok: false, status: 403, error: `denied` })
    await more
    lists[1].settle({ ok: true, list: first })
    await hint
    expect(list.digests.value).toBeNull()
    expect(list.next.value).toBeNull()
    expect(list.readAt.value).toBeNull()
    expect(list.error.value).toBe(`denied`)
    expect(copies.size).toBe(0)
  })

  it(`keeps Show more in progress across hints without another cursor request`, async () => {
    const { list, lists } = stores()
    const initial = list.open()
    lists[0].settle({ ok: true, list: first })
    await initial
    const more = list.loadMore()
    const hint = list.refresh()
    lists[2].settle({ ok: true, list: { digests: [row(0)], next: id(0) } })
    await hint
    expect(list.more.value).toBe(`loading`)
    await list.loadMore()
    expect(lists).toHaveLength(3)
    lists[1].settle({ ok: true, list: { digests: [row(2)], next: null } })
    await more
    expect(list.digests.value).toEqual([row(0), row(1), row(2)])
    expect(list.next.value).toBeNull()
  })

  it(`ignores a late cursor answer after a refusal or reset`, async () => {
    const { device, copies } = memoryDevice()
    const { list, lists } = stores(device)
    const initial = list.open()
    lists[0].settle({ ok: true, list: first })
    await initial
    const more = list.loadMore()
    const hint = list.refresh()
    lists[2].settle({ ok: false, status: 403, error: `denied` })
    await hint
    lists[1].settle({ ok: true, list: first })
    await more
    expect(list.digests.value).toBeNull()
    expect(copies.size).toBe(0)
    const reopen = list.open()
    lists[3].settle({ ok: true, list: first })
    await reopen
    const late = list.loadMore()
    list.reset()
    lists[4].settle({ ok: true, list: first })
    await late
    expect(list.digests.value).toBeNull()
  })

  it(`shows both copies before the server answers, dates them offline and replaces them online`, async () => {
    const { device, copies } = memoryDevice()
    const { list, one, lists, reads } = stores(device)
    const initial = Promise.all([list.open(), one.open(id(1))])
    lists[0].settle({ ok: true, list: first })
    reads[0].settle({ ok: true, digest: PAGE })
    await initial
    expect(copies.get(READ_KEYS.engineDigests)?.value).toEqual(first)
    expect(copies.get(READ_KEYS.engineDigest(id(1)))?.value).toEqual(PAGE)
    list.reset()
    one.reset()
    const offline = Promise.all([list.open(), one.open(id(1))])
    await settled()
    expect(list.digests.value).toEqual(first.digests)
    expect(one.digest.value).toEqual(PAGE)
    expect([list.readAt.value, one.readAt.value]).toEqual([at, at])
    lists[1].settle({ ok: false, status: 502, error: `proxy` })
    reads[1].settle({ ok: false, status: 502, error: `proxy` })
    await offline
    expect([list.readAt.value, one.readAt.value]).toEqual([at, at])
    expect([list.error.value, one.error.value]).toEqual([null, null])
    const online = Promise.all([list.refresh(), one.refresh()])
    lists[2].settle({ ok: true, list: { digests: [], next: null } })
    reads[2].settle({ ok: true, digest: { ...PAGE, text: `new` } })
    await online
    expect(list.digests.value).toEqual([])
    expect(one.digest.value?.text).toBe(`new`)
    expect([list.readAt.value, one.readAt.value]).toEqual([null, null])
  })

  it(`keeps an empty list and a digest on network loss and allows retry without a copy`, async () => {
    const { device, save } = memoryDevice()
    const offline = () => Promise.reject(new TypeError(`offline`))
    const list = createDigestsStore({ list: offline, read: offline }, device)
    const one = createDigestStore({ list: offline, read: offline }, device)
    await Promise.all([list.open(), one.open(id(1))])
    expect([list.error.value, one.error.value]).toEqual([`offline`, `offline`])
    save(READ_KEYS.engineDigests, { digests: [], next: null })
    save(READ_KEYS.engineDigest(id(1)), PAGE)
    await Promise.all([list.refresh(), one.refresh()])
    expect(list.digests.value).toEqual([])
    expect(one.digest.value).toEqual(PAGE)
    expect([list.readAt.value, one.readAt.value]).toEqual([at, at])
    expect([list.error.value, one.error.value]).toEqual([null, null])
  })

  it(`drops refused and missing copies, and never borrows another id's copy`, async () => {
    const { device, save, copies } = memoryDevice()
    save(READ_KEYS.engineDigests, first)
    save(READ_KEYS.engineDigest(id(1)), PAGE)
    const { list, one, lists, reads } = stores(device)
    const denied = Promise.all([list.open(), one.open(id(1))])
    await settled()
    lists[0].settle({ ok: false, status: 403, error: `denied` })
    reads[0].settle({ ok: false, status: 404, code: `not_found`, error: `missing` })
    await denied
    expect(list.error.value).toBe(`denied`)
    expect(one.missing.value).toBe(id(1))
    expect([list.digests.value, one.digest.value, list.readAt.value, one.readAt.value])
      .toEqual([null, null, null, null])
    expect(copies.size).toBe(0)
    save(READ_KEYS.engineDigest(id(1)), PAGE)
    const old = one.open(id(1))
    await settled()
    expect(one.readAt.value).toBe(at)
    const other = one.open(id(2))
    reads[2].settle({ ok: false, status: 502, error: `offline` })
    reads[1].settle({ ok: true, digest: PAGE })
    await Promise.all([old, other])
    expect(one.digest.value).toBeNull()
    expect(one.readAt.value).toBeNull()
    expect(one.error.value).toBe(`offline`)
  })

  it(`refreshes the newest rows without losing older pages or saving cursor reads`, async () => {
    const { device, copies } = memoryDevice()
    const { list, lists } = stores(device)
    const initial = list.open()
    lists[0].settle({ ok: true, list: first })
    await initial
    const more = list.loadMore()
    lists[1].settle({ ok: true, list: { digests: [row(2)], next: id(2) } })
    await more
    expect(copies.size).toBe(1)
    expect(copies.get(READ_KEYS.engineDigests)?.value).toEqual(first)
    const hint = list.refresh()
    lists[2].settle({ ok: true, list: { digests: [row(0)], next: id(0) } })
    await hint
    expect(list.digests.value).toEqual([row(0), row(1), row(2)])
    expect(list.next.value).toBe(id(2))
  })
})

const settled = () => new Promise((done) => setTimeout(done))

describe(`digests path`, () => {
  it(`asks for the newest page, or the page before an id`, () => {
    expect(engineDigestsPath(null)).toBe(`/api/engine/digests`)
    expect(engineDigestsPath(id(1))).toBe(`/api/engine/digests?before=${id(1)}`)
  })
})

describe(`digest list store`, () => {
  it(`appends the next page after the last id, dropping a row it already shows`, async () => {
    const { list, lists } = stores()
    void list.open()
    lists[0].settle({ ok: true, list: { digests: [row(1), row(2)], next: id(2) } })
    await settled()
    void list.loadMore()
    expect(list.more.value).toBe(`loading`)
    void list.loadMore()
    expect(lists.map((read) => read.before)).toEqual([null, id(2)])
    lists[1].settle({ ok: true, list: { digests: [row(2), row(3)], next: null } })
    await settled()
    expect(list.digests.value?.map((digest) => digest.id)).toEqual([id(1), id(2), id(3)])
    expect(list.next.value).toBeNull()
    expect(list.more.value).toBe(`idle`)
    void list.loadMore()
    expect(lists).toHaveLength(2)
  })

  it(`keeps the rows when Show more fails, and the rows when a refresh fails`, async () => {
    const { list, lists } = stores()
    void list.open()
    lists[0].settle({ ok: true, list: { digests: [row(1)], next: id(1) } })
    await settled()
    void list.loadMore()
    lists[1].settle({ ok: false, error: `offline` })
    await settled()
    expect(list.more.value).toBe(`failed`)
    void list.refresh()
    lists[2].settle({ ok: false, error: `offline` })
    await settled()
    expect(list.digests.value).toEqual([row(1)])
    expect(list.error.value).toBe(`offline`)
  })

  it(`drops an answer that arrives after a reset`, async () => {
    const { list, lists } = stores()
    void list.open()
    list.reset()
    lists[0].settle({ ok: true, list: { digests: [row(1)], next: null } })
    await settled()
    expect(list.digests.value).toBeNull()
  })
})

describe(`digest page store`, () => {
  it(`shows the digest, or the id no digest has`, async () => {
    const { one, reads } = stores()
    void one.open(id(1))
    reads[0].settle({ ok: true, digest: PAGE as DigestPage })
    await settled()
    expect(one.digest.value).toBe(PAGE)
    void one.open(id(9))
    expect(one.digest.value).toBeNull()
    reads[1].settle({ ok: false, status: 404, code: `not_found`, error: `missing` })
    await settled()
    expect(one.missing.value).toBe(id(9))
  })

  it(`drops the answer for a digest no longer open`, async () => {
    const { one, reads } = stores()
    void one.open(id(1))
    void one.open(id(2))
    reads[0].settle({ ok: true, digest: PAGE as DigestPage })
    await settled()
    expect(one.digest.value).toBeNull()
  })

  it(`keeps the fresher digest list and page when a failed read returns an older saved copy`, async () => {
    const freshList = { digests: [row(2)], next: null }
    const staleList = { digests: [row(1)], next: null }
    const stalePage = { ...PAGE, text: `old` }
    let listCalls = 0
    let pageCalls = 0
    let resolveList!: () => void
    let resolvePage!: () => void
    const device = {
      through: async <T>(_key: string, fn: () => Promise<T>) => {
        const isList = _key === READ_KEYS.engineDigests
        if (isList) {
          listCalls++
          if (listCalls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
          await new Promise<void>((r) => resolveList = r)
          return { value: staleList as T, fresh: false, savedAt: 1 }
        }
        pageCalls++
        if (pageCalls === 1) return { value: await fn(), fresh: true, savedAt: 100 }
        await new Promise<void>((r) => resolvePage = r)
        return { value: stalePage as T, fresh: false, savedAt: 1 }
      },
      clear: () => Promise.resolve(),
    } as unknown as Parameters<typeof createDigestsStore>[1]
    const deps = {
      list: () => Promise.resolve({ ok: true as const, list: freshList }),
      read: () => Promise.resolve({ ok: true as const, digest: PAGE as DigestPage }),
    }
    const list = createDigestsStore(deps, device)
    const one = createDigestStore(deps, device)
    await list.open()
    await one.open(id(1))
    expect(list.digests.value).toEqual([row(2)])
    expect(one.digest.value).toEqual(PAGE)

    const p1 = list.refresh()
    const p2 = one.refresh()
    expect(list.refreshing.value).toBe(true)
    expect(one.refreshing.value).toBe(true)
    resolveList()
    resolvePage()
    await Promise.all([p1, p2])
    expect(list.refreshing.value).toBe(false)
    expect(one.refreshing.value).toBe(false)
    expect(list.digests.value).toEqual([row(2)])
    expect(one.digest.value).toEqual(PAGE)
    expect(list.readAt.value).toBeNull()
    expect(one.readAt.value).toBeNull()
  })
})
