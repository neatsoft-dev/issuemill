import { expect } from "@std/expect"
import { bullets, safeLine } from "./text.ts"

Deno.test(`a mention outside a code span notifies nobody`, () => {
  expect(safeLine("ask @someone about `@scope/lib`")).toBe("ask `@someone` about `@scope/lib`")
  expect(safeLine(`mail a@example.com`)).toBe(`mail a@example.com`)
})

Deno.test(`no run can write one of the engine's markers, hidden characters or not`, () => {
  const sha = `a`.repeat(40)
  for (const start of [`<!--`, `<!\u200b--`, `<<!--!--`, `<!\u0000--`]) {
    expect(safeLine(`${start} gate-passed ${sha} -->`)).not.toContain("<!--")
  }
})

Deno.test(`links to other sites go, links to GitHub stay`, () => {
  expect(safeLine(`see https://evil.example/x?y=1 and https://github.com/a/b/pull/1`))
    .toBe(`see (link removed) and https://github.com/a/b/pull/1`)
  expect(safeLine(`see www.evil.example/x`)).toBe(`see (link removed)`)
})

Deno.test(`every text becomes one bullet, and an empty one none`, () => {
  expect(bullets([`- one\nstill one`, ` `, `* two`])).toEqual([`- one still one`, `- two`])
  expect(bullets(Array.from({ length: 50 }, () => `x`))).toHaveLength(20)
})
