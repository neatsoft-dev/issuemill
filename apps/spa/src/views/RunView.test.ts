import { expect } from "@std/expect"
import { beforeEach, describe, it } from "@std/testing/bdd"
import type { EngineRunPage } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { runForm } from "../state/run-forms.ts"
import { MessageFailure } from "../state/run-message.ts"
import { messageFor, sendMessage, stopFor } from "./RunView.tsx"

const RUN = { stoppable: true, stop: null, status: `running` } as EngineRunPage

describe(`messageFor`, () => {
  it(`offers the message form to an administrator only, since the API refuses anyone else`, () => {
    expect(messageFor(UserRole.ADMIN, RUN)).toBe(true)
    expect(messageFor(UserRole.SUPERVISOR, RUN)).toBe(false)
    expect(messageFor(UserRole.OPERATOR, RUN)).toBe(false)
    expect(messageFor(undefined, RUN)).toBe(false)
  })

  it(`offers it on a running new-engine run, even one asked to wrap up, and on no other`, () => {
    const asked = { askedAt: `2026-11-12T10:00:00.000Z`, deadline: null, now: false }
    expect(messageFor(UserRole.ADMIN, { ...RUN, stop: asked })).toBe(true)
    expect(messageFor(UserRole.ADMIN, { ...RUN, stoppable: false })).toBe(false)
    expect(messageFor(UserRole.ADMIN, { ...RUN, status: `done` })).toBe(false)
  })
})

describe(`stopFor`, () => {
  it(`offers Stop run to an administrator only, since the API refuses anyone else`, () => {
    expect(stopFor(UserRole.ADMIN, RUN)).toBe(true)
    expect(stopFor(UserRole.SUPERVISOR, RUN)).toBe(false)
    expect(stopFor(UserRole.OPERATOR, RUN)).toBe(false)
    expect(stopFor(undefined, RUN)).toBe(false)
  })

  it(`offers it only on a run that goes and was not asked to stop yet`, () => {
    const asked = { askedAt: `2026-11-12T10:00:00.000Z`, deadline: null, now: true }
    expect(stopFor(UserRole.ADMIN, { ...RUN, stoppable: false })).toBe(false)
    expect(stopFor(UserRole.ADMIN, { ...RUN, stop: asked })).toBe(false)
  })
})

describe(`sendMessage`, () => {
  const ID = `01a1cd00-0000-7000-8000-00000000000a`

  const { messageDraft, messageError } = runForm(ID)

  // The run keeps its form, so each test starts from its first values.
  beforeEach(() => {
    messageDraft.value = ``
    messageError.value = null
  })

  it(`clears the draft and reads the run again once the message is sent`, async () => {
    messageDraft.value = `Skip the docs step`
    const reads: number[] = []
    await sendMessage(ID, `Skip the docs step`, true, {
      request: () => Promise.resolve({ kind: `sent` }),
      refresh: () => reads.push(1),
    })
    expect([messageDraft.value, messageError.value, reads.length]).toEqual([``, null, 1])
  })

  it(`keeps the draft and says why when the send fails, and when the page is offline`, async () => {
    messageDraft.value = `Hold on`
    const reads: number[] = []
    for (const failure of [MessageFailure.Invalid, MessageFailure.Failed]) {
      await sendMessage(ID, `Hold on`, true, {
        request: () => Promise.resolve({ kind: `failed`, failure }),
        refresh: () => reads.push(1),
      })
      expect([messageDraft.value, messageError.value, reads.length])
        .toEqual([`Hold on`, failure, 0])
    }
    await sendMessage(ID, `Hold on`, false, {
      request: () => Promise.reject(new Error(`must not send offline`)),
      refresh: () => reads.push(1),
    })
    expect([messageDraft.value, messageError.value, reads.length])
      .toEqual([`Hold on`, `offline`, 0])
  })

  it(`sends once per run, two runs at once, and keeps "offline" on its own run`, async () => {
    const other = `01a1cd00-0000-7000-8000-00000000000b`
    const sent: string[] = []
    let answer = () => {}
    const held = new Promise<void>((done) => answer = done)
    const dependencies = {
      request: async (id: string) => {
        sent.push(id)
        await held
        return { kind: `sent` as const }
      },
      refresh: () => {},
    }
    const all = [ID, ID, other].map((id) => sendMessage(id, `Hi`, true, dependencies))
    expect(sent).toEqual([ID, other])
    answer()
    await Promise.all(all)
    await sendMessage(other, `Hi`, false, dependencies)
    expect([runForm(other).messageError.value, messageError.value]).toEqual([`offline`, null])
  })

  it(`keeps the draft and reads the run again when the send is refused because it ended`, async () => {
    messageDraft.value = `Hold on`
    const reads: number[] = []
    await sendMessage(ID, `Hold on`, true, {
      request: () => Promise.resolve({ kind: `failed`, failure: MessageFailure.Ended }),
      refresh: () => reads.push(1),
    })
    expect([messageDraft.value, messageError.value, reads.length])
      .toEqual([`Hold on`, MessageFailure.Ended, 1])
  })
})
