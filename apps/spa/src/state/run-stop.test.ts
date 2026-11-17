import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import { requestStop } from "./run-stop.ts"

const ID = `01a1cd00-0000-7000-8000-00000000000a`
const STOP = {
  askedAt: `2026-11-12T10:00:00.000Z`,
  deadline: `2026-11-12T10:10:00.000Z`,
  now: false,
}

/** A `stopRun` that resolves with `answer`, or rejects with it when it is an error. */
function api(answer: unknown) {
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
  it(`asks the run to wrap up, or to stop now, and answers the stop the server confirmed`, async () => {
    const wrap = api({ id: ID, stop: STOP })
    expect(await requestStop(ID, false, wrap)).toEqual({ kind: `asked`, stop: STOP })
    const now = api({ id: ID, stop: { ...STOP, deadline: null, now: true } })
    await requestStop(ID, true, now)
    expect([...wrap.calls, ...now.calls]).toEqual([{ id: ID, now: false }, { id: ID, now: true }])
  })

  it(`says the run had already ended, in the server's words, when it refuses with RUN_ENDED`, async () => {
    const message = `This run had already ended. Nothing was stopped.`
    const ended = api(
      new RealtimeRequestError(`conflict`, message, undefined, { reason: `RUN_ENDED` }),
    )
    expect(await requestStop(ID, false, ended)).toEqual({ kind: `ended`, message })
  })

  it(`fails with the server's words for any other refusal, such as STOP_INVALID`, async () => {
    const message = `This stop can't be read. Choose to wrap up and stop, or to stop now.`
    const invalid = api(
      new RealtimeRequestError(`bad_request`, message, undefined, { reason: `STOP_INVALID` }),
    )
    expect(await requestStop(ID, false, invalid)).toEqual({ kind: `failed`, message })
  })

  it(`fails with the page's own words when the request gets no answer`, async () => {
    expect(await requestStop(ID, true, api(new TypeError(`offline`)))).toEqual({
      kind: `failed`,
      message: `Couldn't stop the run. Check your connection, then try again.`,
    })
  })
})
