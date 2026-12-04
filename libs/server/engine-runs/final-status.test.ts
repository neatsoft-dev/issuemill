/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { finalStatus } from "./final-status.ts"
import { RunStatus } from "./run.ts"

const success = (status: string) => ({ subtype: `success`, status })

Deno.test(`finalStatus prefers a stop, then systemd's deadline, then the run's own answer`, () => {
  expect(finalStatus(`success`, success(`blocked`), false)).toBe(RunStatus.Blocked)
  expect(finalStatus(`success`, success(`blocked`), true)).toBe(RunStatus.Stopped)
  expect(finalStatus(`timeout`, success(`done`), false)).toBe(RunStatus.Timeout)
  expect(finalStatus(`timeout`, null, true)).toBe(RunStatus.Stopped)
})

Deno.test(`a run with no result ends stopped during a shutdown and failed otherwise`, () => {
  expect(finalStatus(`signal`, null, false, true)).toBe(RunStatus.Stopped)
  expect(finalStatus(`signal`, null, false, false)).toBe(RunStatus.Failed)
})

Deno.test(`a shutdown changes neither a run's answer nor its deadline`, () => {
  expect(finalStatus(`signal`, success(`done`), false, true)).toBe(RunStatus.Done)
  expect(finalStatus(`signal`, { subtype: `success` }, false, true)).toBe(RunStatus.Failed)
  expect(finalStatus(`timeout`, null, false, true)).toBe(RunStatus.Timeout)
})

Deno.test(`finalStatus maps the CLI's own limits to budget and turns`, () => {
  expect(finalStatus(`success`, { subtype: `error_max_budget_usd` }, false)).toBe(RunStatus.Budget)
  expect(finalStatus(`exit-code`, { subtype: `error_max_turns` }, false)).toBe(RunStatus.Turns)
})

Deno.test(`finalStatus takes every answer status on success`, () => {
  const all = [`done`, `parked`, `blocked`, `waiting`, `failed`]
  expect(all.map((status) => finalStatus(`success`, success(status), false))).toEqual([
    RunStatus.Done,
    RunStatus.Parked,
    RunStatus.Blocked,
    RunStatus.Waiting,
    RunStatus.Failed,
  ])
})

Deno.test(`a missing result, a missing answer or an error subtype is failed`, () => {
  expect(finalStatus(`exit-code`, null, false)).toBe(RunStatus.Failed)
  expect(finalStatus(null, null, false)).toBe(RunStatus.Failed)
  expect(finalStatus(`success`, { subtype: `success` }, false)).toBe(RunStatus.Failed)
  expect(finalStatus(`success`, { subtype: `error_during_execution`, status: `done` }, false))
    .toBe(RunStatus.Failed)
  expect(finalStatus(`success`, success(`merged`), false)).toBe(RunStatus.Failed)
})

Deno.test(`a run refused at the usage limit ends limited where it would end failed, and only there`, () => {
  expect(finalStatus(`exit-code`, null, false, false, true)).toBe(RunStatus.Limited)
  expect(finalStatus(`success`, { subtype: `success` }, false, false, true)).toBe(RunStatus.Limited)
  expect(finalStatus(`success`, success(`done`), false, false, true)).toBe(RunStatus.Done)
  expect(finalStatus(`signal`, null, false, true, true)).toBe(RunStatus.Stopped)
  expect(finalStatus(`success`, null, true, false, true)).toBe(RunStatus.Stopped)
  expect(finalStatus(`timeout`, null, false, false, true)).toBe(RunStatus.Timeout)
})
