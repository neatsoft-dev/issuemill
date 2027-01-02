import type { DigestList, DigestPage, DigestRow } from "@domain/engine"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { createHistoryListStore, createHistoryPageStore } from "./engine-history.ts"
import { type EngineReadFailure, readFailure } from "./engine-read.ts"
import { READ_KEYS } from "./read-keys.ts"
import { apiFetch } from "./api.ts"

/** The API path of the digest list, from the newest or after the digest `before`. */
export const engineDigestsPath = (before: string | null): string =>
  before === null ? `/api/engine/digests` : `/api/engine/digests?${new URLSearchParams({ before })}`

/** The API path of one digest's page. */
export const engineDigestPath = (id: string): string =>
  `/api/engine/digests/${encodeURIComponent(id)}`

/** One read of a page of the list: the page, or why it could not be read. */
export type DigestsRead = { ok: true; list: DigestList } | EngineReadFailure

/** One read of a digest, including the API code that distinguishes a missing digest from a proxy. */
export type DigestRead = { ok: true; digest: DigestPage } | EngineReadFailure

/** What the stores call. Injected so tests need no network. */
export interface DigestsDependencies {
  list(before: string | null): Promise<DigestsRead>
  read(id: string): Promise<DigestRead>
}

/** The reads of `/api/engine/digests` and `/api/engine/digests/:id`. */
export const digestsHttp: DigestsDependencies = {
  list: async (before) => {
    const result = await apiFetch<DigestList>(engineDigestsPath(before), {})
    return result.ok ? { ok: true, list: result.data } : readFailure(result)
  },
  read: async (id) => {
    const result = await apiFetch<DigestPage>(engineDigestPath(id), {})
    return result.ok ? { ok: true, digest: result.data } : readFailure(result)
  },
}

/** The digest list's state ({@link createHistoryListStore}). */
export function createDigestsStore(
  dependencies: DigestsDependencies = digestsHttp,
  device: LocalReads = noLocalReads,
) {
  const { rows: digests, ...store } = createHistoryListStore<DigestRow, DigestList>({
    key: READ_KEYS.engineDigests,
    read: (before) => dependencies.list(before),
    rowsOf: (list) => list.digests,
  }, device)
  return { digests, ...store }
}

/** One digest's state ({@link createHistoryPageStore}). */
export function createDigestStore(
  dependencies: DigestsDependencies = digestsHttp,
  device: LocalReads = noLocalReads,
) {
  const { page: digest, ...store } = createHistoryPageStore<DigestPage>(
    READ_KEYS.engineDigest,
    async (id) => {
      const result = await dependencies.read(id)
      return result.ok ? { ok: true, page: result.digest } : result
    },
    device,
  )
  return { digest, ...store }
}

/** The app's one digest list store and one digest page store. */
export const digestsStore = createDigestsStore(digestsHttp, localReads)
export const digestStore = createDigestStore(digestsHttp, localReads)
