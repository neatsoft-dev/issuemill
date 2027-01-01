import { expect } from "@std/expect"
import { SESSION_TAIL_BYTES } from "./codex.ts"
import { readSessionRefusal } from "./codex-refusal.ts"
import { accountHost } from "./testing/account-host.ts"
import {
  doneSession,
  failedSession,
  refusedSession,
  rollout,
  runningSession,
  taskComplete,
} from "./testing/codex-session.ts"

const HOME = `/home/u/.codex`
/** Local time, as Codex prints its resets in the host's. */
const AT = new Date(2026, 11, 26, 5, 34, 18)
const DAY = `2026/12/26`
const older = rollout(HOME, DAY, `05-00-00`)
const newer = rollout(HOME, DAY, `06-00-00`)

const read = (files: Record<string, string>) => readSessionRefusal(accountHost(files).port, HOME)
const refused = refusedSession(AT, `at Dec 27th, 2026 4:59 AM.`)
const found = { resetsAt: new Date(2026, 11, 27, 4, 59), refusedAt: AT }

Deno.test(`a refused session names its reset and when it was refused`, async () => {
  expect(await read({ [older]: refused })).toEqual(found)
})

Deno.test(`a reset is read from the refusal's words, in the host's time`, async () => {
  const resets: [string, Date | null][] = [
    // A time alone is on the day of the refusal.
    [`at 11:05 PM.`, new Date(2026, 11, 26, 23, 5)],
    [`at 12:07 PM.`, new Date(2026, 11, 26, 12, 7)],
    [`at 12:07 AM.`, new Date(2026, 11, 26, 0, 7)],
    [`at Jan 1st, 2027 12:00 AM.`, new Date(2027, 0, 1)],
    [`at Feb 2nd, 2027 12:00 PM.`, new Date(2027, 1, 2, 12)],
    [`at Mar 3rd, 2027 1:30 PM.`, new Date(2027, 2, 3, 13, 30)],
    [`later.`, null],
    [`at Feb 30th, 2027 4:59 AM.`, null],
    [`at Foo 3rd, 2027 4:59 AM.`, null],
    [`at 13:00 PM.`, null],
    [`at 4:61 AM.`, null],
    [`at some point.`, null],
  ]
  for (const [again, resetsAt] of resets) {
    expect({ again, ...await read({ [older]: refusedSession(AT, again) }) })
      .toEqual({ again, resetsAt, refusedAt: AT })
  }
})

Deno.test(`the newest session's success, in any day folder, hides an older refusal`, async () => {
  expect(await read({ [older]: refused, [newer]: doneSession(AT) })).toBeNull()
  const nextDay = rollout(HOME, `2027/01/01`, `00-00-00`)
  expect(await read({ [older]: refused, [nextDay]: doneSession(AT) })).toBeNull()
})

Deno.test(`the last finished turn of a session decides it`, async () => {
  expect(await read({ [older]: refused + taskComplete(AT) })).toBeNull()
  expect(await read({ [older]: doneSession(AT) + refused })).toEqual(found)
})

Deno.test(`a running session and one failed for another reason leave the older refusal`, async () => {
  expect(await read({ [older]: refused, [newer]: runningSession() })).toEqual(found)
  expect(await read({ [older]: refused, [newer]: failedSession(AT) })).toEqual(found)
})

Deno.test(`no session, an empty one, a broken one or a quoted refusal is no refusal`, async () => {
  const quoted = `${
    JSON.stringify({
      type: `event_msg`,
      payload: { type: `agent_message`, message: `"task_complete" usage_limit_exceeded` },
    })
  }\n`
  const note = `${HOME}/sessions/${DAY}/notes.jsonl`
  for (
    const files of [
      {},
      { [older]: `` },
      { [older]: `not json\n{"type":"event_msg","payload":{"type":"task_complete"` },
      { [older]: doneSession(AT), [newer]: quoted },
      { [note]: refused },
    ]
  ) {
    expect(await read(files)).toBeNull()
  }
})

Deno.test(`a session of many megabytes costs one read of its last bytes`, async () => {
  const host = accountHost({ [older]: `${`x`.repeat(4 * 1024 * 1024)}\n${refused}` })
  const reads: number[][] = []
  const port = {
    ...host.port,
    readFrom(path: string, offset: number, length: number) {
      reads.push([offset, length])
      return host.port.readFrom(path, offset, length)
    },
  }
  expect(await readSessionRefusal(port, HOME)).toEqual(found)
  const size = await host.port.size(older)
  expect(reads).toEqual([[size! - SESSION_TAIL_BYTES, SESSION_TAIL_BYTES]])
})

Deno.test(`only the 20 newest sessions are read`, async () => {
  const running = (count: number) =>
    Object.fromEntries(
      Array.from(
        { length: count },
        (_, i) => [rollout(HOME, DAY, `07-00-${String(i).padStart(2, `0`)}`), runningSession()],
      ),
    )
  expect(await read({ ...running(19), [older]: refused })).toEqual(found)
  const host = accountHost({ ...running(20), [older]: refused })
  expect(await readSessionRefusal(host.port, HOME)).toBeNull()
  expect(host.reads.length).toBe(20)
})
