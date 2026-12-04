/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { readRefusal, readRunRefusal, REFUSAL_TAIL_BYTES } from "./limit-refusal.ts"
import { fakeFiles } from "./testing/fake-files.ts"
import { LIMIT_REFUSAL_EVENTS as FIXTURE } from "./testing/limit-refusal.ts"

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

describe(`A refusal at the usage limit`, () => {
  it(`is read from a rejected rate_limit_event, with its window's reset and the weekly reset`, () => {
    expect(readRefusal(FIXTURE)).toEqual({
      resetsAt: seconds(1793960400),
      weeklyReset: seconds(1794337200),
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
      })
    }
  })

  it(`takes the reset an older "usage limit reached|<seconds>" result ends with`, () => {
    expect(readRefusal([allowed, errorResult(`Claude AI usage limit reached|1793960400`)]))
      .toEqual({ resetsAt: seconds(1793960400), weeklyReset: seconds(1794337200) })
  })

  it(`is none for an allowed run, another error, or a rejected event a later allowed one followed`, () => {
    expect(readRefusal([allowed])).toBeNull()
    expect(readRefusal([errorResult(`API Error: getaddrinfo EAI_AGAIN api.anthropic.com`)]))
      .toBeNull()
    expect(readRefusal([FIXTURE[2], allowed])).toBeNull()
    expect(readRefusal([`{not json`, ``])).toBeNull()
  })

  it(`is read from the tail of a run's events file, dropping the line the window cut`, async () => {
    const files = fakeFiles()
    const padding = JSON.stringify({ type: `assistant`, text: `x`.repeat(REFUSAL_TAIL_BYTES) })
    files.append(`/runs/a/events.jsonl`, `${FIXTURE[2]}\n${padding}\n${FIXTURE.join(`\n`)}`)
    const size = files.files.get(`/runs/a/events.jsonl`)!.length
    expect(await readRunRefusal(files, `/runs/a/events.jsonl`, size)).toEqual({
      resetsAt: seconds(1793960400),
      weeklyReset: seconds(1794337200),
    })
    expect(files.reads).toEqual([{
      path: `/runs/a/events.jsonl`,
      offset: size - REFUSAL_TAIL_BYTES,
      length: REFUSAL_TAIL_BYTES,
    }])
    expect(await readRunRefusal(files, `/runs/missing/events.jsonl`, 0)).toBeNull()
  })
})
