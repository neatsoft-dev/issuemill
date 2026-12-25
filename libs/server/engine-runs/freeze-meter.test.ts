import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { freezeMeter } from "./freeze-meter.ts"

/** A meter over a clock the test sets; `at(ms)` moves the clock there and reads the meter. */
function metered() {
  let time = 1_000_000_000
  const start = time
  const frozen = freezeMeter(() => new Date(time))
  return (ms: number) => {
    time = start + ms
    return frozen()
  }
}

describe(`freezeMeter`, () => {
  it(`counts nothing for calls a few seconds apart, however long they go on`, () => {
    const at = metered()
    let total = 0
    for (let ms = 5_000; ms <= 4 * 3_600_000; ms += 5_000) total = at(ms)
    expect(total).toBe(0)
  })

  it(`counts nothing for a gap of exactly 60 s`, () => {
    expect(metered()(60_000)).toBe(0)
  })

  it(`counts the whole of a gap just over 60 s`, () => {
    expect(metered()(60_001)).toBe(60_001)
  })

  it(`adds nothing when the clock goes backwards, then on`, () => {
    const at = metered()
    expect(at(-3_600_000)).toBe(0)
    expect(at(-3_595_000)).toBe(0)
  })

  it(`sums two freezes`, () => {
    const at = metered()
    at(3_600_000)
    at(3_605_000)
    expect(at(3_605_000 + 7_200_000)).toBe(3_600_000 + 7_200_000)
  })
})
