import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type AppServer, readRateLimits } from "./codex-rate-limits.ts"

const RESET = 1_800_000_000
const ANSWER = JSON.stringify({
  id: 2,
  result: {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: `codex`,
      primary: { usedPercent: 40.4, windowDurationMins: 300, resetsAt: RESET },
      secondary: { usedPercent: 130, windowDurationMins: 10080, resetsAt: RESET + 60 },
      spendControlReached: null,
      rateLimitReachedType: null,
    },
    rateLimitsByLimitId: {
      premium: { limitId: `premium`, primary: null, secondary: null, rateLimitReachedType: `x` },
    },
  },
})
const HELLO = `{"id":1,"result":{}}\n`

/** A child that prints `chunks` and then ends, or stays silent when `silent`. */
function fake(chunks: string[], silent = false) {
  const sent: string[] = []
  const state = { closed: false }
  const child: AppServer = {
    write: (line) => {
      sent.push(line)
      return Promise.resolve()
    },
    output: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
        if (!silent) controller.close()
      },
    }),
    close: () => {
      state.closed = true
      return Promise.resolve()
    },
  }
  return { sent, state, open: () => Promise.resolve(child) }
}

const READING = {
  session: { percent: 40, resetsAt: new Date(RESET * 1000) },
  weekly: { percent: 100, resetsAt: new Date((RESET + 60) * 1000) },
}

describe(`The read of a Codex account's plan limits`, () => {
  it(`sends only the handshake and the free read, and gives the reading`, async () => {
    const child = fake([HELLO, `${ANSWER}\n`])
    const read = await readRateLimits(child.open)
    expect(child.sent.map((line) => JSON.parse(line).method)).toEqual([
      `initialize`,
      `initialized`,
      `account/rateLimits/read`,
    ])
    expect(child.state.closed).toBe(true)
    expect(read.success && read.output.reading).toEqual(READING)
    expect(read.success && read.output.limits).toEqual({
      ordinaryUsageAllowed: true,
      main: {
        windows: [
          { percent: 40, durationMins: 300, resetsAt: new Date(RESET * 1000) },
          { percent: 100, durationMins: 10080, resetsAt: new Date((RESET + 60) * 1000) },
        ],
        limitReached: false,
        spendControlReached: false,
      },
      others: [{ windows: [], limitReached: true, spendControlReached: false }],
    })
  })

  it(`skips a notification and a line that is not JSON`, async () => {
    const child = fake([HELLO, `{"method":"account/updated","params":{}}\nnoise\n`, `${ANSWER}\n`])
    expect((await readRateLimits(child.open)).success).toBe(true)
  })

  it(`reads an answer split across chunks whose last line has no newline`, async () => {
    const child = fake([HELLO, ANSWER.slice(0, 20), ANSWER.slice(20)])
    const read = await readRateLimits(child.open)
    expect(read.success && read.output.reading).toEqual(READING)
  })

  const error = (id: number) =>
    `{"id":${id},"error":{"code":-1,"message":"SECRET provider text"}}\n`
  const failures: [string, string[], string][] = [
    [`the handshake is refused`, [error(1)], `codex app-server refused the initialize request`],
    [`the read is refused`, [HELLO, error(2)], `codex app-server refused the limits request`],
    [
      `a percent is not a number`,
      [HELLO, `{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":"1"}}}}\n`],
      `codex app-server gave limits of an unknown shape`,
    ],
    [
      `the answer has no rateLimits`,
      [HELLO, `{"id":2,"result":{}}\n`],
      `codex app-server gave limits of an unknown shape`,
    ],
    [`it ends before the handshake answer`, [], `codex app-server ended without an answer`],
    [`it ends before the limits answer`, [HELLO], `codex app-server ended without an answer`],
    [
      `it prints more than 1 MiB`,
      [HELLO, `x`.repeat(1024 * 1024), `\n${ANSWER}\n`],
      `codex app-server printed too much`,
    ],
  ]
  for (const [name, chunks, reason] of failures) {
    it(`fails in its own words when ${name}`, async () => {
      const child = fake(chunks)
      expect(await readRateLimits(child.open)).toEqual({ success: false, error: reason })
      expect(child.state.closed).toBe(true)
    })
  }

  it(`times out on a child that never answers, and ends it`, async () => {
    const child = fake([HELLO], true)
    expect(await readRateLimits(child.open, 20)).toEqual({
      success: false,
      error: `codex app-server timed out`,
    })
    expect(child.state.closed).toBe(true)
  })

  it(`ends the child when a write to it fails`, async () => {
    const child = fake([])
    const broken = async () => ({
      ...await child.open(),
      write: () => Promise.reject(new Error(`broken pipe`)),
    })
    await expect(readRateLimits(broken)).rejects.toThrow(`broken pipe`)
    expect(child.state.closed).toBe(true)
  })
})
