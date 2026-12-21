import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { readAgyRefusal } from "./agy.ts"
import {
  readRefusal,
  readRunRefusal,
  REFUSAL_TAIL_BYTES,
  STDERR_MAX_BYTES,
} from "./limit-refusal.ts"
import { AGY_QUOTA_ERROR, AGY_TRANSCRIPT } from "./testing/agy-stream.ts"
import { type FakeFiles, fakeFiles } from "./testing/fake-files.ts"
import { LIMIT_REFUSAL_EVENTS as FIXTURE, SIGN_IN_REFUSAL_EVENTS } from "./testing/limit-refusal.ts"

const seconds = (value: number) => new Date(value * 1000)

const allowed = JSON.stringify({
  type: `rate_limit_event`,
  rate_limit_info: {
    status: `allowed`,
    resetsAt: 1793960400,
    unifiedWindows: { seven_day: { utilization: 0.5, resetsAt: 1794337200 } },
  },
})
const errorResult = (result: string) =>
  JSON.stringify({ type: `result`, subtype: `success`, is_error: true, result })

const apiResult = (status: number) =>
  JSON.stringify({ type: `result`, is_error: true, api_error_status: status, result: `API Error` })
const assistantText = JSON.stringify({
  type: `assistant`,
  message: { role: `assistant`, content: [{ type: `text`, text: `Back at work.` }] },
})

describe(`A refusal at the usage limit`, () => {
  it(`is read from a rejected rate_limit_event, with its window's reset and the weekly reset`, () => {
    expect(readRefusal(FIXTURE)).toEqual({
      resetsAt: seconds(1793960400),
      weeklyReset: seconds(1794337200),
      signIn: false,
    })
  })

  it(`is read from an error result in the limit's words alone, naming no reset`, () => {
    for (
      const words of [
        `You've hit your session limit · resets 3am (Europe/Berlin)`,
        `You've hit your weekly limit · resets Nov 20, 10am`,
        `You've hit your limit`,
        `Usage limit reached`,
      ]
    ) {
      expect(readRefusal([errorResult(words)]), words).toEqual({
        resetsAt: null,
        weeklyReset: null,
        signIn: false,
      })
    }
  })

  it(`takes the reset an older "usage limit reached|<seconds>" result ends with`, () => {
    expect(readRefusal([allowed, errorResult(`Claude AI usage limit reached|1793960400`)]))
      .toEqual({ resetsAt: seconds(1793960400), weeklyReset: seconds(1794337200), signIn: false })
  })

  it(`is none for an allowed run, another error, or a rejected event a later allowed one followed`, () => {
    expect(readRefusal([allowed])).toBeNull()
    expect(readRefusal([errorResult(`API Error: getaddrinfo EAI_AGAIN api.anthropic.com`)]))
      .toBeNull()
    expect(readRefusal([FIXTURE[2], allowed])).toBeNull()
    expect(readRefusal([`{not json`, ``])).toBeNull()
  })

  it(`is a sign-in refusal for an API error result or message of status 401 or 403`, () => {
    const [message, result] = SIGN_IN_REFUSAL_EVENTS
    expect(readRefusal(SIGN_IN_REFUSAL_EVENTS)).toEqual({
      resetsAt: null,
      weeklyReset: null,
      signIn: true,
    })
    expect(readRefusal([apiResult(401)])?.signIn).toBe(true)
    expect(readRefusal([result])?.signIn).toBe(true)
    expect(readRefusal([message])?.signIn).toBe(true)
  })

  it(`is no sign-in refusal for another API error status, or after the run went on`, () => {
    expect(readRefusal([apiResult(500)])).toBeNull()
    expect(readRefusal([apiResult(429)])).toBeNull()
    expect(readRefusal([SIGN_IN_REFUSAL_EVENTS[0], assistantText])).toBeNull()
    expect(readRefusal([`{not json`, ``, ...SIGN_IN_REFUSAL_EVENTS])?.signIn).toBe(true)
  })

  it(`is a sign-in refusal only when its line is the last that decides`, () => {
    expect(readRefusal([FIXTURE[2], apiResult(403)])?.signIn).toBe(true)
    expect(readRefusal([apiResult(403), FIXTURE[2]])).toEqual({
      resetsAt: seconds(1793960400),
      weeklyReset: seconds(1794337200),
      signIn: false,
    })
    expect(readRefusal([apiResult(403), errorResult(`You've hit your limit`)])?.signIn).toBe(false)
  })

  it(`is read from the tail of a run's events file, dropping the line the window cut`, async () => {
    const files = fakeFiles()
    const padding = JSON.stringify({ type: `assistant`, text: `x`.repeat(REFUSAL_TAIL_BYTES) })
    files.append(`/runs/a/events.jsonl`, `${FIXTURE[2]}\n${padding}\n${FIXTURE.join(`\n`)}`)
    const size = files.files.get(`/runs/a/events.jsonl`)!.length
    expect(await readRunRefusal(files, `/runs/a/events.jsonl`, size)).toEqual({
      resetsAt: seconds(1793960400),
      weeklyReset: seconds(1794337200),
      signIn: false,
    })
    expect(files.reads).toEqual([{
      path: `/runs/a/events.jsonl`,
      offset: size - REFUSAL_TAIL_BYTES,
      length: REFUSAL_TAIL_BYTES,
    }])
    expect(await readRunRefusal(files, `/runs/missing/events.jsonl`, 0)).toBeNull()
  })

  it(`finds a quota error on the last line of a stderr file under its cap`, async () => {
    const files = fakeFiles()
    files.append(`/runs/b/events.jsonl`, `${AGY_TRANSCRIPT[0]}\n`)
    files.append(`/runs/b/stderr.log`, `${`[agy] working\n`.repeat(500)}${AGY_QUOTA_ERROR}\n`)
    expect(await stderrRefusal(files, `/runs/b`)).toEqual({
      resetsAt: null,
      weeklyReset: null,
      signIn: false,
    })
  })

  it(`finds a quota error on the last lines of a stderr file over its cap, read from its end`, async () => {
    const files = fakeFiles()
    files.append(`/runs/b/events.jsonl`, `${AGY_TRANSCRIPT[0]}\n`)
    const filler = `[agy] ${`x`.repeat(1000)}\n`
    files.append(`/runs/b/stderr.log`, filler.repeat(2 * STDERR_MAX_BYTES / filler.length))
    files.append(`/runs/b/stderr.log`, `${AGY_QUOTA_ERROR}\n[agy] exiting\n`)
    expect(await stderrRefusal(files, `/runs/b`)).toEqual({
      resetsAt: null,
      weeklyReset: null,
      signIn: false,
    })
    const size = files.files.get(`/runs/b/stderr.log`)!.length
    expect(files.reads.at(-1)).toEqual({
      path: `/runs/b/stderr.log`,
      offset: size - STDERR_MAX_BYTES,
      length: STDERR_MAX_BYTES,
    })
  })
})

/** The Antigravity refusal `readRunRefusal` reads from run folder `dir`'s events and stderr. */
async function stderrRefusal(files: FakeFiles, dir: string) {
  const events = `${dir}/events.jsonl`
  const size = files.files.get(events)!.length
  return await readRunRefusal(files, events, size, readAgyRefusal, `${dir}/stderr.log`)
}
