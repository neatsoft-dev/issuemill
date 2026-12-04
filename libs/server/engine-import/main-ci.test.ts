/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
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

const PUSH = `ci/woodpecker/push/ci`
const CRON = `ci/woodpecker/cron/ci`
/** A combined status of `state` with one status per `[context, state, description]`. */
const combined = (
  state: string,
  ...statuses: [string, string, string?][]
): CommitStatus => ({
  state,
  total_count: statuses.length,
  statuses: statuses.map(([context, state, description]) => ({ context, state, description })),
})

Deno.test("a push pipeline a newer push skipped counts as canceled", () => {
  expect(stateOf(combined(`error`, [PUSH, `error`, `Pipeline was skipped`]))).toBe(`canceled`)
})

Deno.test("skipped and canceled pipelines together match in any case and with spaces", () => {
  const status = combined(
    `failure`,
    [PUSH, `failure`, ` pipeline was SKIPPED `],
    [`ci/woodpecker/push/x`, `failure`, `Pipeline was canceled`],
  )
  expect(stateOf(status)).toBe(`canceled`)
})

Deno.test("a real failure beside a skipped push pipeline stays a failure", () => {
  const status = combined(
    `failure`,
    [PUSH, `error`, `Pipeline was skipped`],
    [`ci/woodpecker/push/x`, `failure`, `Pipeline failed`],
  )
  expect(stateOf(status)).toBe(`failure`)
})

Deno.test("a failed nightly cron run does not make a green push red", () => {
  const status = combined(
    `failure`,
    [PUSH, `success`],
    [CRON, `success`],
    [`ci/woodpecker/cron/ci-browser`, `failure`, `Pipeline failed`],
  )
  expect(stateOf(status)).toBe(`success`)
})

Deno.test("a pending push beside a failed cron run is pending", () => {
  expect(stateOf(combined(`failure`, [PUSH, `pending`], [CRON, `failure`]))).toBe(`pending`)
})

Deno.test("a commit with only a cron status is pending for 2 hours, then has no CI", () => {
  const status = combined(`failure`, [CRON, `failure`])
  expect(stateOf(status)).toBe(`pending`)
  expect(stateOf(status, new Date(MERGED.getTime() + NO_CI_AFTER_MS))).toBe(`none`)
})

Deno.test("pr, tag, manual and deployment pipelines do not count, like cron", () => {
  for (const event of [`pr`, `tag`, `manual`, `deployment`]) {
    const status = combined(`failure`, [`ci/woodpecker/${event}/ci`, `failure`], [PUSH, `success`])
    expect(stateOf(status)).toBe(`success`)
  }
})

Deno.test("a failure from a CI other than Woodpecker still counts", () => {
  const status = combined(`failure`, [`continuous-integration/x`, `failure`], [PUSH, `success`])
  expect(stateOf(status)).toBe(`failure`)
})

Deno.test("an unknown state on a cron status does not matter", () => {
  expect(stateOf(combined(`pending`, [CRON, `skipped`], [PUSH, `success`]))).toBe(`success`)
})

Deno.test("an unknown state on a counted status leaves the row as it was", () => {
  expect(stateOf(combined(`failure`, [PUSH, `skipped`], [CRON, `failure`]))).toBeUndefined()
})
