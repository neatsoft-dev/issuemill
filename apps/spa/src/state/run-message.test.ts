import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import { MessageFailure, requestMessage } from "./run-message.ts"

const ID = `01a1cd00-0000-7000-8000-00000000000a`

/** A `messageRun` that resolves, or rejects with `refusal` when one is given. */
function api(refusal?: Error) {
  const calls: { id: string; text: string }[] = []
  return {
    calls,
    messageRun: (id: string, text: string) => {
      calls.push({ id, text })
      return refusal ? Promise.reject(refusal) : Promise.resolve({ id })
    },
  }
}

const refused = (reason: string) =>
  new RealtimeRequestError(`conflict`, `no`, undefined, { reason })

describe(`requestMessage`, () => {
  it(`sends the text to the run and says it was sent`, async () => {
    const sent = api()
    expect(await requestMessage(ID, `Skip the docs step`, sent)).toEqual({ kind: `sent` })
    expect(sent.calls).toEqual([{ id: ID, text: `Skip the docs step` }])
  })

  it(`tells a run that had ended from a refused text and from any other failure`, async () => {
    expect(await requestMessage(ID, `hi`, api(refused(`RUN_ENDED`)))).toEqual({
      kind: `failed`,
      failure: MessageFailure.Ended,
    })
    expect(await requestMessage(ID, `hi`, api(refused(`MESSAGE_INVALID`)))).toEqual({
      kind: `failed`,
      failure: MessageFailure.Invalid,
    })
    expect(await requestMessage(ID, `hi`, api(refused(`RUN_NOT_FOUND`)))).toEqual({
      kind: `failed`,
      failure: MessageFailure.Failed,
    })
    expect(await requestMessage(ID, `hi`, api(new TypeError(`offline`)))).toEqual({
      kind: `failed`,
      failure: MessageFailure.Failed,
    })
  })
})
