import { expect } from "@std/expect"
import { addedDocLines, batchOf, hasWork, materialText, type PullMaterial } from "./material.ts"

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 0, minute))
const pull = (number: number, count: number, minute = number): PullMaterial => ({
  number,
  title: `t${number}`,
  mergedAt: at(minute),
  lines: Array.from({ length: count }, (_, i) => `a.md:${i + 1}: x`),
  findings: [],
})

Deno.test(`the lines a pull request added are numbered as in its new file`, () => {
  const patch = `@@ -1,3 +10,4 @@ head\n kept\n-old\n+new words\n+\n kept\n@@ -40 +50,2 @@\n+last`
  expect(addedDocLines({ path: `docs/a.md`, patch }))
    .toEqual([`docs/a.md:11: new words`, `docs/a.md:50: last`])
})

Deno.test(`only comments count in code, and files the job may not change give nothing`, () => {
  const patch =
    `@@ -1 +1,6 @@\n+const a = 1\n+// one\n+/** two\n+ * three\n+const b = 2 // four\n+x()`
  expect(addedDocLines({ path: `a.ts`, patch }))
    .toEqual([
      `a.ts:2: // one`,
      `a.ts:3: /** two`,
      `a.ts:4:  * three`,
      `a.ts:5: const b = 2 // four`,
    ])
  expect(addedDocLines({ path: `AGENTS.md`, patch })).toEqual([])
  expect(addedDocLines({ path: `a.sql`, patch })).toEqual([])
  expect(addedDocLines({ path: `a.md`, patch: null })).toEqual([])
})

Deno.test(`a batch takes the oldest pull requests that fit and says what is left`, () => {
  const batch = batchOf([pull(1, 4), pull(2, 5), pull(3, 2), pull(4, 1)], 10)
  expect(batch.pulls.map(({ number }) => number)).toEqual([1, 2])
  expect(batch.mergedUntil).toEqual(at(2))
  expect(batch.rest).toBe(2)
})

Deno.test(`a pull request over the limit leaves its unfinished part for the next batch`, () => {
  const pulls = [pull(1, 30), pull(2, 1)]
  const batch = batchOf(pulls, 10)
  expect(batch.pulls.map(({ lines }) => lines.length)).toEqual([10])
  expect(batch.rest).toBe(2)
  expect(batch.lineOffset).toBe(10)
  const last = batchOf(pulls, 10, 20)
  expect(last.pulls[0].lines).toEqual(pulls[0].lines.slice(20))
  expect(last.lineOffset).toBe(0)
  expect(last.mergedUntil).toEqual(at(1))
  expect(last.rest).toBe(1)
})

Deno.test(`a split merge counts only its own lines and keeps findings without lines`, () => {
  const note = { ...pull(4, 0, 2), findings: [`wording`] }
  const pulls = [pull(2, 4), pull(3, 8, 2), note]
  const batch = batchOf([pull(1, 4), ...pulls], 10)
  expect(batch.lineOffset).toBe(6)
  expect(batch.mergedUntil.getTime()).toBe(at(2).getTime() - 1)
  const next = batchOf(pulls, 10, batch.lineOffset)
  expect(next.pulls).toEqual([{ ...pulls[1], lines: pulls[1].lines.slice(2) }, note])
  expect(next.mergedUntil).toEqual(at(2))
})

Deno.test(`a finding between tied pulls at the line limit is read exactly once`, () => {
  const note = { ...pull(2, 0, 1), findings: [`wording`] }
  const pulls = [pull(1, 1_800), note, pull(3, 10, 1)]
  const first = batchOf(pulls)
  const next = batchOf(pulls, 1_800, first.lineOffset)
  expect(first.pulls.map(({ lines }) => lines.length)).toEqual([1_800, 0])
  const checked = [...first.pulls, ...next.pulls]
  expect(checked.flatMap((p) => p.findings)).toEqual([`wording`])
  expect(checked.flatMap((p) => p.lines)).toEqual([...pulls[0].lines, ...pulls[2].lines])
  expect(next.rest).toBe(0)
})

Deno.test(`a full batch keeps trailing findings and resumes after earlier findings`, () => {
  const note = { ...pull(1, 0), findings: [`first`] }
  const split = { ...pull(2, 4, 1), findings: [`second`] }
  const last = { ...pull(3, 0, 1), findings: [`third`] }
  const later = { ...pull(4, 0), findings: [`later`] }
  const pulls = [note, split, last, later]
  const first = batchOf(pulls, 2)
  const next = batchOf(pulls, 2, first.lineOffset)
  expect(first.pulls.flatMap((p) => p.findings)).toEqual([`first`, `second`])
  expect(next.pulls).toEqual([{ ...split, lines: split.lines.slice(2), findings: [] }, last, later])
  expect(next.rest).toBe(0)
})

Deno.test(`a batch without documentation lines or findings is no work`, () => {
  expect(hasWork(batchOf([pull(1, 0), pull(2, 0)]))).toBe(false)
  expect(hasWork(batchOf([{ ...pull(1, 0), findings: [`- \`a.md:1\`: x`] }]))).toBe(true)
})

Deno.test(`the text names each pull request with its findings and lines, and skips empty ones`, () => {
  const batch = batchOf([{ ...pull(1, 1), findings: [`- \`a.md:1\`: Say so.`] }, pull(2, 0)])
  const text = materialText(`acme/app`, batch)
  expect(text).toContain(`## acme/app#1: t1`)
  expect(text).toContain(`- \`a.md:1\`: Say so.`)
  expect(text).toContain(`a.md:1: x`)
  expect(text).not.toContain(`#2`)
})

Deno.test(`pull requests with nothing to check never end a batch`, () => {
  const batch = batchOf([pull(1, 0), pull(2, 30), pull(3, 1)], 10)
  expect(batch.pulls.map(({ number }) => number)).toEqual([1, 2])
  expect(batch.lineOffset).toBe(10)
  expect(batch.rest).toBe(2)
})
