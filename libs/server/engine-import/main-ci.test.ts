/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { type CommitStatus, mainCiState, NO_CI_AFTER_MS } from "./main-ci.ts"

const MERGED = new Date(`2026-11-02T08:00:00.000Z`)
const SOON = new Date(MERGED.getTime() + 60_000)

const stateOf = (status: CommitStatus, now = SOON) => mainCiState(status, MERGED, now)
const failed = (...descriptions: (string | null | undefined)[]): CommitStatus => ({
  state: `failure`,
  total_count: descriptions.length,
  statuses: descriptions.map((description) => ({ state: `failure`, description })),
})

Deno.test("a known state, pending included, is stored as GitHub gives it", () => {
  for (const state of [`success`, `failure`, `error`, `pending`]) {
    expect(stateOf({ state, total_count: 1, statuses: [{ state, description: `x` }] })).toBe(state)
  }
})

Deno.test("a state GitHub may add later leaves the row as it was", () => {
  expect(stateOf({ state: `skipped`, total_count: 1 })).toBeUndefined()
})

Deno.test("a canceled description matches in any case and with spaces around it", () => {
  expect(stateOf(failed(`Pipeline was canceled`, ` pipeline was CANCELED `))).toBe(`canceled`)
  const errored: CommitStatus = {
    state: `error`,
    total_count: 2,
    statuses: [
      { state: `error`, description: `Pipeline was canceled` },
      { state: `success`, description: `Pipeline was successful` },
    ],
  }
  expect(stateOf(errored)).toBe(`canceled`)
})

Deno.test("a failure with one real failure among canceled pipelines stays a failure", () => {
  expect(stateOf(failed(`Pipeline was canceled`, `Pipeline failed`))).toBe(`failure`)
  expect(stateOf(failed(`Pipeline was canceled`, null))).toBe(`failure`)
  expect(stateOf(failed(`Pipeline was canceled`, undefined))).toBe(`failure`)
})

Deno.test("a failure with no failed status listed stays a failure", () => {
  expect(stateOf({ state: `failure`, total_count: 1 })).toBe(`failure`)
  expect(stateOf({ state: `failure`, total_count: 1, statuses: [{ state: `success` }] }))
    .toBe(`failure`)
})

Deno.test("a pending commit whose statuses say canceled stays pending", () => {
  const status: CommitStatus = {
    state: `pending`,
    total_count: 1,
    statuses: [{ state: `failure`, description: `Pipeline was canceled` }],
  }
  expect(stateOf(status)).toBe(`pending`)
})

Deno.test("a commit with no status is pending for 2 hours after the merge, then has no CI", () => {
  const empty: CommitStatus = { state: `pending`, total_count: 0, statuses: [] }
  const at = (ms: number) => new Date(MERGED.getTime() + ms)
  expect(stateOf(empty, at(NO_CI_AFTER_MS - 1))).toBe(`pending`)
  expect(stateOf(empty, at(NO_CI_AFTER_MS))).toBe(`none`)
  // GitHub's state does not matter without a status.
  expect(stateOf({ ...empty, state: `skipped` }, at(NO_CI_AFTER_MS))).toBe(`none`)
})
