import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { mergedReferenceNote, referencedReason, REFERENCES_NAMED } from "./referenced.ts"
import { fakeGh } from "./testing/fake-gh.ts"

const ISSUE = `acme/ledger#410`

/** A cross-reference event's source: a pull request of `repo`, merged or not. */
const pull = (number: number, merged: boolean, repo = `acme/ledger`) => ({
  merged,
  number,
  author: { login: `acme` },
  repository: { nameWithOwner: repo },
})

function setup() {
  const fake = fakeGh()
  return { fake, github: ghCli(fake.exec) }
}

Deno.test(`an issue a merged PR references gets a note naming that PR`, async () => {
  const { fake, github } = setup()
  fake.references.set(ISSUE, [pull(411, true), {}, pull(12, true, `spy4x/ts-libs`)])
  expect(await mergedReferenceNote(github, ISSUE)).toEqual({
    note: `a merged PR references it: acme/ledger#411`,
    line: null,
  })
  const query = fake.calls[0].find((arg) => arg.startsWith(`query=`))
  expect(query).toContain(`CROSS_REFERENCED_EVENT`)
  expect(fake.calls[0]).toContain(`number=410`)
})

Deno.test(`an open or closed-unmerged referencing PR, or an issue, adds no note`, async () => {
  const { fake, github } = setup()
  // GitHub answers `merged: false` for an open PR and a closed-unmerged one alike.
  fake.references.set(ISSUE, [pull(411, false), pull(412, false), {}, null])
  expect(await mergedReferenceNote(github, ISSUE)).toEqual({ note: null, line: null })
})

Deno.test(`a PR referenced twice is named once, and a long list is cut`, async () => {
  const { fake, github } = setup()
  const many = Array.from({ length: REFERENCES_NAMED + 2 }, (_, i) => pull(i + 1, true))
  fake.references.set(ISSUE, [...many, pull(1, true)])
  const { note } = await mergedReferenceNote(github, ISSUE)
  expect(note).toBe(
    `a merged PR references it: ${
      [1, 2, 3, 4, 5].map((n) => `acme/ledger#${n}`).join(`, `)
    } and 2 more`,
  )
})

Deno.test(`a failed read adds no note and logs a line`, async () => {
  const { fake, github } = setup()
  fake.failing.add(ISSUE)
  expect(await mergedReferenceNote(github, ISSUE)).toEqual({
    note: null,
    line: `merged references of ${ISSUE} not read: gh api graphql failed: HTTP 502`,
  })
})

Deno.test(`an answer of another shape fails open too`, async () => {
  const { fake, github } = setup()
  fake.references.set(ISSUE, [{ merged: `yes` }])
  const found = await mergedReferenceNote(github, ISSUE)
  expect(found.note).toBeNull()
  expect(found.line).toContain(`unexpected shape`)
})

const WHY = `next in priority order`

Deno.test(`a start that is not fresh new work reads nothing and keeps its reason`, async () => {
  const { fake, github } = setup()
  fake.references.set(ISSUE, [pull(411, true)])
  expect(await referencedReason(false, github, ISSUE, WHY)).toEqual({ line: null, reason: WHY })
  expect(fake.calls).toEqual([])
})

Deno.test(`fresh new work a merged PR references gets the note after its reason`, async () => {
  const { fake, github } = setup()
  fake.references.set(ISSUE, [pull(411, true)])
  expect(await referencedReason(true, github, ISSUE, WHY)).toEqual({
    line: null,
    reason: `${WHY}; a merged PR references it: acme/ledger#411`,
  })
})

Deno.test(`fresh new work no merged PR references keeps its reason`, async () => {
  const { fake, github } = setup()
  fake.references.set(ISSUE, [pull(411, false)])
  expect(await referencedReason(true, github, ISSUE, WHY)).toEqual({ line: null, reason: WHY })
})

Deno.test(`a failed read on fresh new work keeps its reason and returns the line`, async () => {
  const { fake, github } = setup()
  fake.failing.add(ISSUE)
  expect(await referencedReason(true, github, ISSUE, WHY)).toEqual({
    line: `merged references of ${ISSUE} not read: gh api graphql failed: HTTP 502`,
    reason: WHY,
  })
})
