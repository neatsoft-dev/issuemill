/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { lessonAction, main } from "./cli.ts"

const split = (line: string) => line.split(` `).filter(Boolean)
const action = (line: string) => lessonAction(split(line))
const refused = (reason: string) => ({ refused: `refused: ${reason}` })

Deno.test(`a lesson takes its kind, minutes, rounded tokens and the words as its detail`, () => {
  expect(action(`--kind slow-ci --minutes 12.5 --tokens 1500.6 CI took long`)).toEqual({
    add: { kind: `slow-ci`, minutes: 12.5, tokens: 1501, detail: `CI took long` },
  })
  expect(action(`CI took long --kind ci`)).toEqual({
    add: { kind: `ci`, minutes: null, tokens: null, detail: `CI took long` },
  })
})

Deno.test(`a repeated flag keeps its last value, as the old command`, () => {
  expect(action(`--kind a --kind b detail`)).toEqual({
    add: { kind: `b`, minutes: null, tokens: null, detail: `detail` },
  })
})

Deno.test(`a kind that is no short slug is refused`, () => {
  for (const kind of [`Slow`, `-ci`, `ci_x`, `ci x`, `ci/x`]) {
    expect(lessonAction([`--kind`, kind, `detail`])).toEqual(refused(`--kind must be a short slug`))
  }
  expect(action(`detail`)).toEqual(refused(`--kind must be a short slug`))
  expect(action(`--kind 0-ok detail`)).toEqual({
    add: { kind: `0-ok`, minutes: null, tokens: null, detail: `detail` },
  })
})

Deno.test(`minutes and tokens must be finite numbers of 0 or more`, () => {
  const bad = refused(`--minutes and --tokens must be numbers of 0 or more`)
  for (const flags of [`--minutes -1`, `--minutes abc`, `--minutes Infinity`, `--tokens -0.4`]) {
    expect(action(`--kind k ${flags} detail`)).toEqual(bad)
  }
  expect(action(`--kind k --tokens 1e300 detail`)).toEqual(bad)
  expect(action(`--kind k --minutes 0 --tokens 0 detail`)).toEqual({
    add: { kind: `k`, minutes: 0, tokens: 0, detail: `detail` },
  })
})

Deno.test(`minutes and tokens are plain decimals, minutes finite, tokens a safe integer`, () => {
  const bad = refused(`--minutes and --tokens must be numbers of 0 or more`)
  const refusedFlags = [
    [`--minutes`, `1`.repeat(400)],
    [`--minutes`, `0x10`],
    [`--minutes`, ``],
    [`--minutes`, ` 5`],
    [`--tokens`, `1e3`],
    [`--tokens`, `${Number.MAX_SAFE_INTEGER + 1}`],
  ]
  for (const flags of refusedFlags) {
    expect([flags, lessonAction([`--kind`, `k`, ...flags, `detail`])]).toEqual([flags, bad])
  }
  expect(action(`--kind k --minutes .5 --tokens ${Number.MAX_SAFE_INTEGER} detail`)).toEqual({
    add: { kind: `k`, minutes: 0.5, tokens: Number.MAX_SAFE_INTEGER, detail: `detail` },
  })
})

Deno.test(`a lesson with no detail is refused, as is --close with no reason`, () => {
  expect(action(`--kind k`)).toEqual(refused(`a lesson needs a detail or a reason`))
  expect(action(`--close 0197a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b`)).toEqual(
    refused(`a lesson needs a detail or a reason`),
  )
})

Deno.test(`--close takes the lesson id and the words as its reason`, () => {
  expect(action(`--close abc Filed acme/ringmaster#9`)).toEqual({
    close: { id: `abc`, reason: `Filed acme/ringmaster#9` },
  })
  expect(action(`--kind k --close abc fixed`)).toEqual({ close: { id: `abc`, reason: `fixed` } })
})

Deno.test(`close --kind --reason keeps the words after close as part of the reason`, () => {
  expect(action(`close --kind slow-ci --reason Filed #9`)).toEqual({
    closeKind: { kind: `slow-ci`, reason: `Filed #9` },
  })
  expect(lessonAction([`close`, `--kind`, `k`, `--reason`, `  spaced  `])).toEqual({
    closeKind: { kind: `k`, reason: `spaced` },
  })
})

Deno.test(`a detail that starts with the word close adds a lesson, with or without --reason`, () => {
  const add = { kind: `flaky-test`, minutes: null, tokens: null, detail: `close button flaked` }
  expect(action(`--kind flaky-test close button flaked`)).toEqual({ add })
  expect(action(`--kind flaky-test --reason x close button flaked`)).toEqual({ add })
})

Deno.test(`close without --reason, or without --kind, is refused`, () => {
  expect(action(`close --kind k`)).toEqual(
    refused(`lesson close needs --kind <kind> --reason <text>`),
  )
  expect(action(`close --reason Filed`)).toEqual(refused(`lesson close needs --kind and --reason`))
  expect(lessonAction([`close`, `--kind`, `k`, `--reason`, ` `])).toEqual(
    refused(`lesson close needs --kind and --reason`),
  )
})

Deno.test(`an unknown flag, or a flag with no value, is refused`, () => {
  expect(action(`--kind k --ntfy detail`)).toEqual(refused(`unknown flag --ntfy`))
  expect(action(`detail --kind`)).toEqual(refused(`--kind needs a value`))
  expect(action(`--minutes --kind k detail`)).toEqual(refused(`--minutes needs a value`))
})

/** A database that fails the test when it is touched. */
const untouched = new Proxy({}, {
  get: () => {
    throw new Error(`the database was touched`)
  },
}) as unknown as postgres.Sql

Deno.test(`a refused lesson exits 2 with the reason and touches no database`, async () => {
  const outcome = await main([`--kind`, `Bad`, `detail`], {
    sql: untouched,
    env: { get: () => undefined },
    now: () => new Date(0),
  })
  expect(outcome).toEqual({
    code: 2,
    body: { success: false, error: `refused: --kind must be a short slug` },
  })
})
