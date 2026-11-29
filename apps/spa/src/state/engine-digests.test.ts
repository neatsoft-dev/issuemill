import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { DigestPage, DigestRow } from "@domain/engine"
import {
  createDigestsStore,
  createDigestStore,
  type DigestRead,
  type DigestsRead,
  engineDigestsPath,
} from "./engine-digests.ts"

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
function stores() {
  const lists: { before: string | null; settle: (read: DigestsRead) => void }[] = []
  const reads: { id: string; settle: (read: DigestRead) => void }[] = []
  const dependencies = {
    list: (before: string | null) =>
      new Promise<DigestsRead>((settle) => lists.push({ before, settle })),
    read: (id: string) => new Promise<DigestRead>((settle) => reads.push({ id, settle })),
  }
  return {
    list: createDigestsStore(dependencies),
    one: createDigestStore(dependencies),
    lists,
    reads,
  }
}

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
    void list.refresh()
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
    void list.refresh()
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
    void list.refresh()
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
    reads[1].settle({ ok: false, missing: true })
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
})
