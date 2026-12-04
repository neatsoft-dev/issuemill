import "@server/engine-settings/testing.ts"
import { type } from "arktype"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { createKeysetCursorCodec } from "@spy4x/platform/keyset-cursor"
import { createRunListCursor } from "./run-list-cursor.ts"

const secret = `run-list-cursor-test-secret-0123456789`
const key = {
  running: false,
  startedAt: `2026-11-12T10:00:00.000Z`,
  id: `019a7c3e-0000-7000-8000-000000000001`,
}

describe(`run list cursor`, () => {
  it(`round-trips a run's key for the same user`, async () => {
    const codec = await createRunListCursor(secret)
    expect(await codec.decode(await codec.encode(7, key), 7)).toEqual(key)
  })

  it(`refuses a cursor handed to another user`, async () => {
    const codec = await createRunListCursor(secret)
    expect(await codec.decode(await codec.encode(7, key), 8)).toBeNull()
  })

  it(`refuses a tampered cursor and one signed for another purpose`, async () => {
    const codec = await createRunListCursor(secret)
    const cursor = await codec.encode(7, key)
    const other = await createKeysetCursorCodec({
      secret,
      purpose: `notifications.inbox`,
      scope: [`userId`],
      pageKey: type({ id: `string` }),
    })
    expect(await codec.decode(`${cursor.slice(0, -2)}AA`, 7)).toBeNull()
    expect(await codec.decode(await other.encode({ id: `12` }, { userId: 7 }), 7)).toBeNull()
  })

  it(`refuses a signed key that is no run's position`, async () => {
    const forged = await createKeysetCursorCodec({
      secret,
      purpose: `engine.runs`,
      scope: [`userId`],
      pageKey: type({ running: `boolean`, startedAt: `string`, id: `string` }),
    })
    const cursor = await forged.encode({ ...key, id: `not-a-uuid` }, { userId: 7 })
    expect(await (await createRunListCursor(secret)).decode(cursor, 7)).toBeNull()
  })
})
