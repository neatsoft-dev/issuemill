/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { digestText, firstSentence, NOTE_MAX, QUOTE_MAX, quoted } from "./digest.ts"
import { FULL, QUIET } from "./testing/facts.ts"
import { FULL_TEXT, QUIET_TEXT } from "./testing/golden.ts"

Deno.test(`a day with every section gives the old engine's text`, () => {
  expect(digestText(FULL)).toBe(FULL_TEXT)
})

Deno.test(`an empty day says none, the loop is running and gh could not be read`, () => {
  expect(digestText(QUIET)).toBe(QUIET_TEXT)
})

Deno.test(`good news alone fills the achievements without a none line`, () => {
  const text = digestText({ ...FULL, done: [] })
  expect(text).toContain(`Achievements\n- run ${FULL.runs[1].id} wrote "Budgets ship today"\n`)
  expect(text).not.toContain(`- none`)
})

Deno.test(`an empty obstacle list leaves the section out`, () => {
  expect(digestText({ ...QUIET, obstacles: [] })).not.toContain(`Obstacles`)
})

Deno.test(`quoted text stays on one line and within the quote limit`, () => {
  const text = quoted(`r1`, `a\n- fake line "x"\t${`y`.repeat(QUOTE_MAX * 2)}`)
  expect(text).not.toContain(`\n`)
  expect(text.startsWith(`run r1 wrote "a - fake line \\"x\\" y`)).toBe(true)
  expect(JSON.parse(text.slice(`run r1 wrote `.length))).toHaveLength(QUOTE_MAX)
})

Deno.test(`the repository with the most done issues comes first, each in done order`, () => {
  const [a, b, c] = FULL.done
  const done = [{ ...FULL.done[3] }, a, b, c]
  const text = digestText({ ...FULL, done })
  expect(text).toContain(`Achievements\n\nfinancy:\n#10 Budget screen\n`)
  expect(text.indexOf(`financy:`)).toBeLessThan(text.indexOf(`seed:`))
})

Deno.test(`a done note is the summary's first sentence, without links or the owner's name`, () => {
  const text = `Merged spy4x/financy#3 in https://github.com/spy4x/financy/pull/4 today! Then more.`
  expect(firstSentence(text)).toBe(`Merged financy#3 in today!`)
  expect(firstSentence(null)).toBe(``)
})

Deno.test(`a long first sentence is cut to the note limit`, () => {
  const note = firstSentence(`${`word `.repeat(NOTE_MAX)}end.`)
  expect(note).toHaveLength(NOTE_MAX)
  expect(note.endsWith(`…`)).toBe(true)
})
