import { expect } from "@std/expect"
import { closeOutHold } from "./close-out-main.ts"
import type { MainCommit } from "./github.ts"

const PUSH = `ci/woodpecker/push/ci`
const CRON = `ci/woodpecker/cron/nightly`
const WAIT = `its steps after the merge wait: `

/** A commit of main named `letter`, with `checks` as name and state pairs. */
const commit = (letter: string, ...checks: [string, string][]): MainCommit => ({
  oid: letter.repeat(40),
  state: null,
  contexts: checks.map(([context, state]) => ({ context, state, targetUrl: null })),
})

const green = commit(`b`, [PUSH, `SUCCESS`])

Deno.test(`a main whose newest push pipeline is green starts a close-out`, () => {
  const newest = commit(`a`, [PUSH, `SUCCESS`], [`lint`, `NEUTRAL`], [`docs`, `SKIPPED`])
  expect(closeOutHold([newest, commit(`b`, [PUSH, `FAILURE`])], `acme/shop`)).toBeNull()
})

Deno.test(`a red newest commit holds it, over a green older one`, () => {
  expect(closeOutHold([commit(`a`, [PUSH, `FAILURE`]), green], `acme/shop`))
    .toBe(`${WAIT}main of acme/shop is red at aaaaaaa`)
})

Deno.test(`a failed check holds it as red while another still runs`, () => {
  const newest = commit(`a`, [PUSH, `FAILURE`], [`ci/woodpecker/push/e2e`, `PENDING`])
  expect(closeOutHold([newest], `acme/shop`)).toBe(`${WAIT}main of acme/shop is red at aaaaaaa`)
})

Deno.test(`a failed check beside a canceled one holds it as red`, () => {
  const newest = commit(`a`, [PUSH, `ERROR`], [`ci/woodpecker/push/e2e`, `FAILURE`])
  expect(closeOutHold([newest], `acme/shop`)).toBe(`${WAIT}main of acme/shop is red at aaaaaaa`)
})

Deno.test(`a canceled newest pipeline holds it, over a green older one`, () => {
  expect(closeOutHold([commit(`a`, [PUSH, `ERROR`]), green], `acme/shop`))
    .toBe(`${WAIT}the pipeline of main of acme/shop was canceled at aaaaaaa`)
})

Deno.test(`a canceled GitHub Actions check run holds it as canceled`, () => {
  const newest = commit(`a`, [PUSH, `SUCCESS`], [`test`, `CANCELLED`])
  expect(closeOutHold([newest], `acme/shop`)).toBe(
    `${WAIT}the pipeline of main of acme/shop was canceled at aaaaaaa`,
  )
})

Deno.test(`a running newest pipeline holds it, over a green older one`, () => {
  expect(closeOutHold([commit(`a`, [PUSH, `PENDING`]), green], `acme/shop`))
    .toBe(`${WAIT}main of acme/shop is still running at aaaaaaa`)
})

Deno.test(`a newest commit with no check yet holds it when an older one has one`, () => {
  expect(closeOutHold([commit(`a`), green], `acme/shop`))
    .toBe(`${WAIT}the push pipeline of main of acme/shop has not reported yet at aaaaaaa`)
})

Deno.test(`a newest commit with only other Woodpecker events has no push check yet`, () => {
  expect(closeOutHold([commit(`a`, [CRON, `SUCCESS`]), green], `acme/shop`))
    .toBe(`${WAIT}the push pipeline of main of acme/shop has not reported yet at aaaaaaa`)
})

Deno.test(`a red cron status beside a green push does not hold it`, () => {
  const newest = commit(
    `a`,
    [PUSH, `SUCCESS`],
    [CRON, `FAILURE`],
    [`ci/woodpecker/tag/release`, `PENDING`],
    [`ci/woodpecker/deployment/deploy`, `ERROR`],
  )
  expect(closeOutHold([newest], `acme/shop`)).toBeNull()
})

Deno.test(`a repository with no push CI is not held`, () => {
  expect(closeOutHold([commit(`a`), commit(`b`, [CRON, `FAILURE`])], `acme/shop`)).toBeNull()
})

Deno.test(`an empty main history is not held`, () => {
  expect(closeOutHold([], `acme/shop`)).toBeNull()
})
