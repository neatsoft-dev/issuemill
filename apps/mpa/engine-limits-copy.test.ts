import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { LEAD_BUDGET_MICROS, LEAD_DEADLINE_SEC } from "@server/engine-queue/starter.ts"
import { MEMORY_MAX, TASKS_MAX } from "@server/engine-runs/systemd-runner.ts"
import { GRACEFUL_STOP_SEC } from "@server/engine-runs/run.ts"
import { SITE_LANGUAGES, siteTranslator } from "./languages.ts"

const HOURS = LEAD_DEADLINE_SEC / 3600
const GIGABYTES = Number.parseInt(MEMORY_MAX)
const DOLLARS = LEAD_BUDGET_MICROS / 1_000_000
const WRAP_UP_MINUTES = GRACEFUL_STOP_SEC / 60

/** Each website text that states an engine limit, and the numbers it must state. */
const LIMITS: Record<string, number[]> = {
  "Security.cannot1": [HOURS],
  "Dev.unitDeadline": [HOURS],
  "Service.setupA3": [HOURS],
  "Security.cannot2": [GIGABYTES, TASKS_MAX],
  "Dev.unitMemory": [GIGABYTES],
  "Dev.unitTasks": [TASKS_MAX],
  "Security.stopSpend": [DOLLARS],
  "Security.stopNow": [WRAP_UP_MINUTES],
}

/** The no-break and narrow no-break spaces some locales group digits with. */
const NO_BREAK = String.fromCodePoint(0xa0)
const NARROW_NO_BREAK = String.fromCodePoint(0x202f)
/** A thousands separator: between a digit and exactly three digits. */
const GROUPING = new RegExp(`(?<=\\d)[,. ${NO_BREAK}${NARROW_NO_BREAK}'](?=\\d{3}(?!\\d))`, `g`)

/**
 * Whether `text` states `number` as a whole number. Thousands separators (`4,000`, `4.000`,
 * `4 000` with any of the spaces above, `4'000`) are dropped first, and the digits around the match
 * must not continue, so 3 does not match 30 or 13.
 */
function states(text: string, number: number): boolean {
  return new RegExp(`(?<!\\d)${number}(?!\\d)`).test(text.replace(GROUPING, ``))
}

describe(`the website's engine limits`, () => {
  it(`derives gigabytes from a memory limit written in G`, () => {
    expect(MEMORY_MAX).toMatch(/^\d+G$/)
  })

  it(`reads a number through a thousands separator but not inside a longer number`, () => {
    const grouped = [`,`, `.`, ` `, NO_BREAK, NARROW_NO_BREAK, `'`, ``].map((s) => `4${s}000`)
    for (const text of grouped) expect(states(text, 4000)).toBe(true)
    for (const text of [`30 hours`, `13 hours`, `3,000`]) expect(states(text, 3)).toBe(false)
  })

  for (const language of SITE_LANGUAGES) {
    for (const [key, numbers] of Object.entries(LIMITS)) {
      it(`states the engine's ${numbers.join(` and `)} in ${key} in ${language}`, () => {
        const text = siteTranslator(language).t(key)
        for (const number of numbers) {
          expect(states(text, number), `${language} ${key}: ${text}`).toBe(true)
        }
      })
    }
  }
})
