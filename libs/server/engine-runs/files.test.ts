/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { readBounded } from "./files.ts"

/** A reader over `text` that hands out at most `step` bytes a call and counts its calls. */
function reader(text: string, step: number) {
  const bytes = new TextEncoder().encode(text)
  let at = 0
  const state = {
    calls: 0,
    read(buffer: Uint8Array): Promise<number | null> {
      state.calls++
      if (at >= bytes.length) return Promise.resolve(null)
      const got = Math.min(step, buffer.length, bytes.length - at)
      buffer.set(bytes.subarray(at, at + got))
      at += got
      return Promise.resolve(got)
    },
  }
  return state
}

Deno.test(`readBounded joins a brief read in parts`, async () => {
  const source = reader(`hello brief`, 3)
  expect(new TextDecoder().decode(await readBounded(source.read, 11))).toBe(`hello brief`)
})

Deno.test(`readBounded refuses input over its limit and stops reading one byte past it`, async () => {
  const source = reader(`x`.repeat(1000), 4)
  await expect(readBounded(source.read, 10)).rejects.toThrow(`more than 10 bytes`)
  expect(source.calls).toBe(3)
})
