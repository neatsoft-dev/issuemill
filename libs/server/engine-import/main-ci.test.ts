import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type CommitRollup, mainCiState, NO_CI_AFTER_MS, type RollupContext } from "./main-ci.ts"

const MERGED = new Date(`2026-11-02T08:00:00.000Z`)
const SOON = new Date(MERGED.getTime() + 60_000)

const stateOf = (rollup: CommitRollup, now = SOON) => mainCiState(rollup, MERGED, now)

const statusCtx = (
  state: string,
  description: string | null = null,
  context?: string | null,
): RollupContext => ({
  __typename: `StatusContext`,
  state,
  description,
  ...(context === undefined ? {} : { context }),
})

const checkRun = (
  status: string,
  conclusion: string | null,
  event: string | null | `no-suite` = `push`,
  name = `check`,
): RollupContext => ({
  __typename: `CheckRun`,
  name,
  status,
  conclusion,
  checkSuite: event === `no-suite` ? null : { workflowRun: event === null ? null : { event } },
})

const rollupOf = (
  state: string | null,
  ...contexts: RollupContext[]
): CommitRollup => ({ state, contexts })

const PUSH = `ci/woodpecker/push/ci`
const CRON = `ci/woodpecker/cron/ci`

Deno.test("a known status state, pending or expected, maps cleanly", () => {
  for (const state of [`SUCCESS`, `FAILURE`, `ERROR`, `PENDING`]) {
    expect(stateOf(rollupOf(state, statusCtx(state, `x`)))).toBe(state.toLowerCase())
  }
  expect(stateOf(rollupOf(`EXPECTED`, statusCtx(`EXPECTED`)))).toBe(`pending`)
})

Deno.test("an unknown status state on a counted context leaves the row as it was", () => {
  expect(
    stateOf(
      rollupOf(`FAILURE`, statusCtx(`skipped`, null, PUSH), statusCtx(`failure`, null, CRON)),
    ),
  )
    .toBeUndefined()
  expect(stateOf(rollupOf(`SKIPPED`))).toBeUndefined()
})

Deno.test("a canceled status description matches in any case and with spaces around it", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, `Pipeline was canceled`),
      statusCtx(`FAILURE`, ` pipeline was CANCELED `),
    )),
  ).toBe(`canceled`)
  expect(
    stateOf(rollupOf(
      `ERROR`,
      statusCtx(`ERROR`, `Pipeline was canceled`),
      statusCtx(`SUCCESS`, `Pipeline was successful`),
    )),
  ).toBe(`canceled`)
})

Deno.test("a status failure with one real failure among canceled pipelines stays a failure", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, `Pipeline was canceled`),
      statusCtx(`FAILURE`, `Pipeline failed`),
    )),
  ).toBe(`failure`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, `Pipeline was canceled`),
      statusCtx(`FAILURE`, null),
    )),
  ).toBe(`failure`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, `Pipeline was canceled`),
      statusCtx(`FAILURE`),
    )),
  ).toBe(`failure`)
})

Deno.test("an empty rollup with a failure state stays a failure", () => {
  expect(stateOf(rollupOf(`FAILURE`))).toBe(`failure`)
  expect(stateOf(rollupOf(`ERROR`))).toBe(`error`)
  expect(stateOf(rollupOf(`SUCCESS`))).toBe(`success`)
})

Deno.test("a pending status beside a canceled status stays pending", () => {
  expect(
    stateOf(rollupOf(
      `PENDING`,
      statusCtx(`PENDING`),
      statusCtx(`FAILURE`, `Pipeline was canceled`),
    )),
  ).toBe(`pending`)
})

Deno.test("an empty or null rollup is pending for 2 hours after the merge, then has no CI", () => {
  const at = (ms: number) => new Date(MERGED.getTime() + ms)
  for (const state of [null, `PENDING`, `EXPECTED`]) {
    const empty = rollupOf(state)
    expect(stateOf(empty, at(NO_CI_AFTER_MS - 1))).toBe(`pending`)
    expect(stateOf(empty, at(NO_CI_AFTER_MS))).toBe(`none`)
  }
})

Deno.test("a push status a newer push skipped counts as canceled", () => {
  expect(stateOf(rollupOf(`ERROR`, statusCtx(`ERROR`, `Pipeline was skipped`, PUSH)))).toBe(
    `canceled`,
  )
})

Deno.test("skipped and canceled push statuses together match in any case and with spaces", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, ` pipeline was SKIPPED `, PUSH),
      statusCtx(`FAILURE`, `Pipeline was canceled`, `ci/woodpecker/push/x`),
    )),
  ).toBe(`canceled`)
})

Deno.test("a real status failure beside a skipped push status stays a failure", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`ERROR`, `Pipeline was skipped`, PUSH),
      statusCtx(`FAILURE`, `Pipeline failed`, `ci/woodpecker/push/x`),
    )),
  ).toBe(`failure`)
})

Deno.test("a failed nightly cron status does not make a green push red", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`SUCCESS`, null, PUSH),
      statusCtx(`SUCCESS`, null, CRON),
      statusCtx(`FAILURE`, `Pipeline failed`, `ci/woodpecker/cron/ci-browser`),
    )),
  ).toBe(`success`)
})

Deno.test("a pending push status beside a failed cron status is pending", () => {
  expect(
    stateOf(
      rollupOf(`FAILURE`, statusCtx(`PENDING`, null, PUSH), statusCtx(`FAILURE`, null, CRON)),
    ),
  )
    .toBe(`pending`)
})

Deno.test("a commit with only a cron status is pending for 2 hours, then has no CI", () => {
  const only = rollupOf(`FAILURE`, statusCtx(`FAILURE`, null, CRON))
  expect(stateOf(only)).toBe(`pending`)
  expect(stateOf(only, new Date(MERGED.getTime() + NO_CI_AFTER_MS))).toBe(`none`)
})

Deno.test("pr, tag, manual and deployment Woodpecker statuses do not count, like cron", () => {
  for (const event of [`pr`, `tag`, `manual`, `deployment`]) {
    const status = rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, null, `ci/woodpecker/${event}/ci`),
      statusCtx(`SUCCESS`, null, PUSH),
    )
    expect(stateOf(status)).toBe(`success`)
  }
})

Deno.test("a status failure from a CI other than Woodpecker, or with no context, still counts", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, null, `continuous-integration/x`),
      statusCtx(`SUCCESS`, null, PUSH),
    )),
  ).toBe(`failure`)
  expect(stateOf(rollupOf(`FAILURE`, statusCtx(`FAILURE`, null, null)))).toBe(`failure`)
})

Deno.test("an unknown state on a cron status does not matter", () => {
  expect(
    stateOf(
      rollupOf(`PENDING`, statusCtx(`skipped`, null, CRON), statusCtx(`SUCCESS`, null, PUSH)),
    ),
  )
    .toBe(`success`)
})

Deno.test("Actions push check run FAILURE counts as failure alone or beside success or canceled status", () => {
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `FAILURE`)))).toBe(`failure`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      checkRun(`COMPLETED`, `FAILURE`),
      checkRun(`COMPLETED`, `SUCCESS`),
    )),
  ).toBe(`failure`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      checkRun(`COMPLETED`, `FAILURE`),
      statusCtx(`FAILURE`, `Pipeline was canceled`, PUSH),
    )),
  ).toBe(`failure`)
})

Deno.test("Actions push TIMED_OUT, STARTUP_FAILURE and ACTION_REQUIRED count as failure", () => {
  for (const conclusion of [`TIMED_OUT`, `STARTUP_FAILURE`, `ACTION_REQUIRED`]) {
    expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, conclusion)))).toBe(`failure`)
  }
})

Deno.test("Actions push SUCCESS and NEUTRAL count as success", () => {
  expect(stateOf(rollupOf(`SUCCESS`, checkRun(`COMPLETED`, `SUCCESS`)))).toBe(`success`)
  expect(stateOf(rollupOf(`SUCCESS`, checkRun(`COMPLETED`, `NEUTRAL`)))).toBe(`success`)
})

Deno.test("Actions push SUCCESS beside SKIPPED counts as success", () => {
  expect(
    stateOf(rollupOf(
      `SUCCESS`,
      checkRun(`COMPLETED`, `SUCCESS`),
      checkRun(`COMPLETED`, `SKIPPED`),
    )),
  ).toBe(`success`)
})

Deno.test("Actions push CANCELLED counts as canceled alone or beside SUCCESS or SKIPPED", () => {
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `CANCELLED`)))).toBe(`canceled`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      checkRun(`COMPLETED`, `CANCELLED`),
      checkRun(`COMPLETED`, `SUCCESS`),
      checkRun(`COMPLETED`, `SKIPPED`),
    )),
  ).toBe(`canceled`)
})

Deno.test("Actions push runs that are all SKIPPED count as canceled", () => {
  expect(stateOf(rollupOf(`SUCCESS`, checkRun(`COMPLETED`, `SKIPPED`)))).toBe(`canceled`)
  expect(
    stateOf(rollupOf(
      `SUCCESS`,
      checkRun(`COMPLETED`, `SKIPPED`),
      checkRun(`COMPLETED`, `SKIPPED`),
    )),
  ).toBe(`canceled`)
})

Deno.test("Actions push STALE counts as canceled", () => {
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `STALE`)))).toBe(`canceled`)
})

Deno.test("Actions push FAILURE beside CANCELLED counts as failure", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      checkRun(`COMPLETED`, `FAILURE`),
      checkRun(`COMPLETED`, `CANCELLED`),
    )),
  ).toBe(`failure`)
})

Deno.test("incomplete Actions push check runs count as pending", () => {
  for (const status of [`QUEUED`, `IN_PROGRESS`, `WAITING`, `PENDING`, `REQUESTED`]) {
    expect(stateOf(rollupOf(`PENDING`, checkRun(status, null)))).toBe(`pending`)
  }
})

Deno.test("Actions schedule failure beside green push is success, and alone is pending then none", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      checkRun(`COMPLETED`, `FAILURE`, `schedule`),
      checkRun(`COMPLETED`, `SUCCESS`, `push`),
    )),
  ).toBe(`success`)
  const only = rollupOf(`FAILURE`, checkRun(`COMPLETED`, `FAILURE`, `schedule`))
  expect(stateOf(only)).toBe(`pending`)
  expect(stateOf(only, new Date(MERGED.getTime() + NO_CI_AFTER_MS))).toBe(`none`)
})

Deno.test("Actions non-push workflow events do not count", () => {
  for (
    const event of [
      `pull_request`,
      `pull_request_target`,
      `pull_request_review`,
      `workflow_dispatch`,
      `release`,
      `create`,
      `deployment`,
      `merge_group`,
    ]
  ) {
    expect(
      stateOf(rollupOf(
        `FAILURE`,
        checkRun(`COMPLETED`, `FAILURE`, event),
        checkRun(`COMPLETED`, `SUCCESS`, `push`),
      )),
    ).toBe(`success`)
  }
})

Deno.test("non-Actions check runs without a workflowRun still count", () => {
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `FAILURE`, `no-suite`)))).toBe(`failure`)
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `FAILURE`, null)))).toBe(`failure`)
})

Deno.test("unknown CheckRun status or conclusion leaves a counted commit unread and ignores dropped checks", () => {
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`UNKNOWN_STATUS`, null)))).toBeUndefined()
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, null)))).toBeUndefined()
  expect(stateOf(rollupOf(`FAILURE`, checkRun(`COMPLETED`, `FUTURE_STATE`)))).toBeUndefined()
  expect(
    stateOf(rollupOf(
      `SUCCESS`,
      checkRun(`COMPLETED`, `FUTURE_STATE`, `schedule`),
      checkRun(`COMPLETED`, `SUCCESS`, `push`),
    )),
  ).toBe(`success`)
})

Deno.test("mixed StatusContext and CheckRun combine with worst-state precedence", () => {
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`PENDING`, null, PUSH),
      checkRun(`COMPLETED`, `FAILURE`, `push`),
    )),
  ).toBe(`failure`)
  expect(
    stateOf(rollupOf(
      `ERROR`,
      statusCtx(`ERROR`, `Pipeline errored`, PUSH),
      checkRun(`IN_PROGRESS`, null, `push`),
    )),
  ).toBe(`error`)
  expect(
    stateOf(rollupOf(
      `PENDING`,
      statusCtx(`SUCCESS`, null, PUSH),
      checkRun(`QUEUED`, null, `push`),
    )),
  ).toBe(`pending`)
  expect(
    stateOf(rollupOf(
      `FAILURE`,
      statusCtx(`FAILURE`, `Pipeline was canceled`, PUSH),
      checkRun(`COMPLETED`, `SUCCESS`, `push`),
    )),
  ).toBe(`canceled`)
})
