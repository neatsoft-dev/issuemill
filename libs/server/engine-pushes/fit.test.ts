import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { spy } from "@std/testing/mock"
import { cutBytes, fitPush } from "./fit.ts"

const bytes = (text: string) => new TextEncoder().encode(text).length

Deno.test(`a text within the limit is sent as it is`, () => {
  expect(fitPush(`Report\n- a\n- b`, 100, `cmd`)).toBe(`Report\n- a\n- b`)
})

Deno.test(`whole items go from the end with their indented lines, and the count is named`, () => {
  const item = (n: string) => `- ${n}\n  the details of item ${n}, long enough`
  const text = `Report\n${item(`one`)}\n${item(`two`)}\n${item(`three`)}\nEnd`
  const fitted = fitPush(text, 111, `deno task engine:report`)
  expect(fitted).toBe(
    `Report\n${item(`one`)}\nEnd\n\n2 items left out. All of them: deno task engine:report`,
  )
  expect(bytes(fitted)).toBe(111)
})

Deno.test(`headers alone over the limit are cut at a character, never inside one`, () => {
  const fitted = fitPush(`Ünïcödé header ${`é`.repeat(100)}\n- item`, 50, `cmd`)
  expect(bytes(fitted)).toBeLessThanOrEqual(50)
  expect(fitted).not.toContain(`�`)
  expect(fitted.startsWith(`Ünïcödé header`)).toBe(true)
})

Deno.test(`a cut never splits a multi-byte character`, () => {
  expect(cutBytes(`aé`, 2)).toBe(`a`)
  expect(cutBytes(`a😀b`, 5)).toBe(`a😀`)
  expect(cutBytes(`abc`, 3)).toBe(`abc`)
})

/** `fitPush` on a report of `items` items, and how many characters it encoded to measure them. */
function fitCounted(items: number) {
  const text = [`Report`, ...Array.from({ length: items }, (_, i) => `- item ${i}\n  more`)]
    .join(`\n`)
  using encode = spy(TextEncoder.prototype, `encode`)
  const fitted = fitPush(text, 4096, `cmd`)
  const encoded = encode.calls.reduce((sum, call) => sum + (call.args[0]?.length ?? 0), 0)
  return { fitted, encoded }
}

Deno.test(`a large text with many items fits in linear time`, () => {
  const half = fitCounted(2_000)
  const full = fitCounted(4_000)
  // Linear work doubles with the input; quadratic work quadruples.
  expect(full.encoded / half.encoded).toBeLessThan(2.5)
  expect(bytes(full.fitted)).toBeLessThanOrEqual(4096)
  expect(full.fitted).toMatch(/\n\n\d+ items left out\. All of them: cmd$/)
})
