/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { MAX_DURATION_SEC, parseDuration } from "./duration.ts"

Deno.test(`parseDuration reads seconds, minutes, hours and days`, () => {
  expect([`90`, `90s`, `30m`, `2h`, `1d`].map(parseDuration)).toEqual([90, 90, 1800, 7200, 86400])
})

Deno.test(`parseDuration refuses words, signs, zero and more than a week`, () => {
  for (const bad of [``, `abc`, `-5m`, `1.5h`, `5 m`, `2w`, `0`, `0s`, `8d`, `99999999`]) {
    expect(() => parseDuration(bad)).toThrow()
  }
  expect(parseDuration(`7d`)).toBe(MAX_DURATION_SEC)
})
