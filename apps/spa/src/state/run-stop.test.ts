import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { Answer } from "./project-actions.ts"
import { requestStop } from "./run-stop.ts"

const ID = `01a1cd00-0000-7000-8000-00000000000a`
const STOP = {
  askedAt: `2026-11-12T10:00:00.000Z`,
  deadline: `2026-11-12T10:10:00.000Z`,
  now: false,
}

/** A `stopRun` that answers `answer` and records each call. */
function api(answer: Answer<unknown> | Error) {
  const calls: { id: string; now: boolean }[] = []
  return {
    calls,
    stopRun: (id: string, body: { now: boolean }) => {
      calls.push({ id, now: body.now })
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
    },
  }
}

describe(`requestStop`, () => {
  it(`asks the run to wrap up, or to stop now, and answers the stop the API confirmed`, async () => {
    const wrap = api({ ok: true, data: { id: ID, stop: STOP } })
    expect(await requestStop(ID, false, wrap)).toEqual({ kind: `asked`, stop: STOP })
    const now = api({ ok: true, data: { id: ID, stop: { ...STOP, deadline: null, now: true } } })
    await requestStop(ID, true, now)
    expect([...wrap.calls, ...now.calls]).toEqual([{ id: ID, now: false }, { id: ID, now: true }])
  })

  it(`says the run had already ended, in the API's words, when it refuses with RUN_ENDED`, async () => {
    const message = `This run had already ended. Nothing was stopped.`
    const ended = api({ ok: false, status: 409, error: { message, reason: `RUN_ENDED` } })
    expect(await requestStop(ID, false, ended)).toEqual({ kind: `ended`, message })
  })

  it(`fails with the API's words for any other refusal, such as STOP_INVALID`, async () => {
    const message = `This stop can't be read. Choose to wrap up and stop, or to stop now.`
    const invalid = api({ ok: false, status: 400, error: { message, reason: `STOP_INVALID` } })
    expect(await requestStop(ID, false, invalid)).toEqual({ kind: `failed`, message })
  })

  it(`fails with the page's own words when the request gets no answer`, async () => {
    expect(await requestStop(ID, true, api(new Error(`offline`)))).toEqual({
      kind: `failed`,
      message: `Couldn't stop the run. Check your connection, then try again.`,
    })
  })
})
