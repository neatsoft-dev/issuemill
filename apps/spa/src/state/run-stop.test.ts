import { expect } from "@std/expect"
import { afterEach, describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { AvailableCallPort } from "@spy4x/realtime/calls"
import ru from "@i18n/errors/ru.ts"
import { languages } from "../i18n.ts"
import { withTranslatedErrors } from "./realtime-call.ts"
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

/**
 * A `stopRun` over a call port that rejects with `error`, wrapped in the page's
 * `withTranslatedErrors`, as `callCommand` sends `engine.run.stop`.
 */
function translatedApi(error: Error) {
  const port: AvailableCallPort = {
    isAvailable: () => true,
    command: () => Promise.reject(error),
    query: () => Promise.reject(error),
  }
  const translated = withTranslatedErrors(port)
  return {
    stopRun: (id: string, body: { now: boolean }) =>
      translated.command(`engine.run.stop`, { id, ...body }),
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

  it(`says the run had already ended, with the refusal's text, when it refuses with RUN_ENDED`, async () => {
    const message = `This run had already ended. Nothing was stopped.`
    const ended = api(
      new RealtimeRequestError(`conflict`, message, undefined, { reason: `RUN_ENDED` }),
    )
    expect(await requestStop(ID, false, ended)).toEqual({ kind: `ended`, message })
  })

  it(`fails with the refusal's text for any other refusal, such as STOP_INVALID`, async () => {
    const message = `This stop can't be read. Choose to wrap up and stop, or to stop now.`
    const invalid = api(
      new RealtimeRequestError(`bad_request`, message, undefined, { reason: `STOP_INVALID` }),
    )
    expect(await requestStop(ID, false, invalid)).toEqual({ kind: `failed`, message })
  })

  it(`fails with no text when the request gets no answer`, async () => {
    expect(await requestStop(ID, true, api(new TypeError(`offline`)))).toEqual({
      kind: `failed`,
      message: null,
    })
  })
})

// Each refusal as `apps/api/services/realtime.ts` sends it: the code `ENGINE_ERROR_CODES` maps the
// engine's code to, the engine's code as the reason (none for RUN_NOT_FOUND), English words.
describe(`requestStop through the page's call port, in Russian`, () => {
  afterEach(async () => {
    await languages.use(`en`)
  })

  /** The outcome of a stop refused with `error` while the page is in Russian. */
  async function refusedInRussian(error: Error) {
    expect(await languages.use(`ru`)).toBe(true)
    return await requestStop(ID, false, translatedApi(error))
  }

  it(`says the run had already ended in Russian when it refuses with RUN_ENDED`, async () => {
    const error = new RealtimeRequestError(
      `conflict`,
      `This run had already ended. Nothing was stopped.`,
      { code: `RUN_ENDED` },
      { reason: `RUN_ENDED` },
    )
    expect(await refusedInRussian(error)).toEqual({
      kind: `ended`,
      message: ru[`Reason.RUN_ENDED`],
    })
  })

  it(`fails with STOP_INVALID's text in Russian`, async () => {
    const error = new RealtimeRequestError(
      `bad_request`,
      `This stop can't be read. Choose to wrap up and stop, or to stop now.`,
      { code: `STOP_INVALID` },
      { reason: `STOP_INVALID` },
    )
    expect(await refusedInRussian(error)).toEqual({
      kind: `failed`,
      message: ru[`Reason.STOP_INVALID`],
    })
  })

  it(`fails with ENGINE_ADMIN_ONLY's text in Russian`, async () => {
    const error = new RealtimeRequestError(
      `forbidden`,
      `Only an administrator can change this. Nothing changed.`,
      { code: `ENGINE_ADMIN_ONLY` },
      { reason: `ENGINE_ADMIN_ONLY` },
    )
    expect(await refusedInRussian(error)).toEqual({
      kind: `failed`,
      message: ru[`Reason.ENGINE_ADMIN_ONLY`],
    })
  })

  it(`fails with not_found's general text in Russian for a run the server cannot find`, async () => {
    const error = new RealtimeRequestError(`not_found`, `Run not found`, { code: `RUN_NOT_FOUND` })
    expect(await refusedInRussian(error)).toEqual({
      kind: `failed`,
      message: ru[`Code.not_found`],
    })
  })

  it(`fails with its code's text in Russian, never the English words, for an unknown reason`, async () => {
    const english = `Something new went wrong with this stop.`
    const error = new RealtimeRequestError(`conflict`, english, undefined, {
      reason: `NOT_A_KNOWN_REASON`,
    })
    const outcome = await refusedInRussian(error)
    expect(outcome).toEqual({ kind: `failed`, message: ru[`Code.conflict`] })
    expect(outcome).not.toEqual({ kind: `failed`, message: english })
  })

  it(`fails with no text, for the page to word, when the request gets no answer`, async () => {
    expect(await refusedInRussian(new TypeError(`offline`))).toEqual({
      kind: `failed`,
      message: null,
    })
  })
})
