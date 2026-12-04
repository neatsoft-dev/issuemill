/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { PrState } from "./github.ts"
import {
  type FailedRelease,
  failRelease,
  FinalStop,
  MAX_ATTEMPTS,
  PENDING_MS,
  PUBLISH_MS,
  resolveFailed,
  retryRelease,
  stopRelease,
  type StopSaves,
  waitRelease,
  WATCH_MS,
} from "./release-stop.ts"
import { TAIL_CHARS } from "./scratch-tree.ts"

/**
 * How a release stops (`release-stop.ts`): the retry count, the wait clock and the resolution of a
 * failed release, against faked saves and reads.
 */

const REPO = `spy4x/preact-components`
const ID = `0193a1b2-0000-7000-8000-000000000001`
const NOW = new Date(`2026-11-29T10:00:00Z`)
const before = (ms: number) => new Date(NOW.getTime() - ms)
const row = (over: { attempts?: number; since?: Date | null } = {}) => ({
  id: ID,
  repo: REPO,
  attempts: 0,
  since: null,
  ...over,
})

/** Saves that record each call and answer `stays`. */
function savesOf(stays = true) {
  const calls: unknown[][] = []
  const save = (...args: unknown[]) => {
    calls.push(args)
    return Promise.resolve(stays)
  }
  const saves: StopSaves = {
    retry: (id, stage, error, attempts) => save(`retry`, id, stage, error, attempts),
    fail: (id, stage, error) => save(`fail`, id, stage, error),
    clock: (id, stage) => save(`clock`, id, stage),
  }
  return { saves, calls }
}

Deno.test(`a retryable stop saves its error and one more attempt, and the third fails the release`, async () => {
  const { saves, calls } = savesOf()
  expect(await retryRelease(saves, row({ attempts: 1 }), `queued`, `the push failed`)).toEqual([
    `release of ${REPO} stopped at queued (attempt 2 of 3): the push failed`,
  ])
  expect(await retryRelease(saves, row({ attempts: 2 }), `queued`, `the push failed`)).toEqual([
    `release of ${REPO} failed at queued: the push failed`,
  ])
  expect(calls).toEqual([
    [`retry`, ID, `queued`, `the queued step stopped: the push failed`, 2],
    [`fail`, ID, `queued`, `the queued step stopped: the push failed`],
  ])
  expect(MAX_ATTEMPTS).toBe(3)
})

Deno.test(`a final stop fails the release at once, and any other stop is retried`, async () => {
  const { saves, calls } = savesOf()
  await stopRelease(saves, row(), `checks`, new FinalStop(`a check failed`))
  await stopRelease(saves, row(), `checks`, new Error(`the fetch failed`))
  expect(calls.map((call) => call[0])).toEqual([`fail`, `retry`])
})

Deno.test(`a failure's error names its stage and is cut at the tail length`, async () => {
  const { saves, calls } = savesOf()
  await failRelease(saves, row(), `tag-build`, `x`.repeat(400))
  const error = calls[0][3] as string
  expect(error.startsWith(`the tag-build step stopped: x`)).toBe(true)
  expect(error.length).toBe(TAIL_CHARS)
})

Deno.test(`a failure the guarded save finds moved is no failure`, async () => {
  const { saves } = savesOf(false)
  expect(await failRelease(saves, row(), `publish`, `JSR is slow`)).toEqual([
    `release of ${REPO} left publish meanwhile`,
  ])
})

Deno.test(`a wait starts the clock of a row with none, and fails once past its stage's limit`, async () => {
  const cases: [`queued` | `bump-pr` | `checks` | `tag-build` | `publish`, number, string][] = [
    [`queued`, PENDING_MS, `2 hours`],
    [`bump-pr`, PENDING_MS, `2 hours`],
    [`checks`, PENDING_MS, `2 hours`],
    [`tag-build`, WATCH_MS, `3 hours`],
    [`publish`, PUBLISH_MS, `30 minutes`],
  ]
  for (const [stage, limit, words] of cases) {
    const { saves, calls } = savesOf()
    const line = [`waits`]
    expect(await waitRelease(saves, row(), stage, NOW, `why`, line)).toEqual(line)
    expect(await waitRelease(saves, row({ since: before(limit - 1) }), stage, NOW, `why`, line))
      .toEqual(line)
    expect(await waitRelease(saves, row({ since: before(limit) }), stage, NOW, `why`, line))
      .toEqual([`release of ${REPO} failed at ${stage}: why after ${words}`])
    expect(calls).toEqual([
      [`clock`, ID, stage],
      [`fail`, ID, stage, `the ${stage} step stopped: why after ${words}`],
    ])
  }
})

interface ResolveSetup {
  state?: PrState | null
  published?: string[]
  stays?: boolean
}

/** {@link resolveFailed} of `r` against a PR in `state` (`null`: unreadable) and JSR. */
async function resolve(r: Partial<FailedRelease>, setup: ResolveSetup = {}) {
  const reads: string[] = []
  const saved: string[] = []
  const lines = await resolveFailed({
    github: {
      prState: (ref) => {
        reads.push(ref)
        const state = setup.state === undefined ? `open` : setup.state
        return state === null ? Promise.reject(new Error(`gh: timed out`)) : Promise.resolve(state)
      },
    },
    jsrPublished: (ref) => {
      reads.push(ref)
      return Promise.resolve((setup.published ?? []).includes(ref))
    },
    resolved: (id) => {
      saved.push(id)
      return Promise.resolve(setup.stays ?? true)
    },
  }, {
    id: ID,
    repo: REPO,
    issue: `acme/ringmaster-next#9`,
    recipe: {
      bump: [`deno`, `task`, `release:bump`, `{version}`],
      checks: [],
      tag: `v{version}`,
      jsr: [`@spy4x/preact-ui`, `@spy4x/preact-system`],
    },
    version: `1.4.3`,
    pr: `${REPO}#7`,
    ...r,
  })
  return { lines, reads, saved }
}

const BOTH = [`jsr:@spy4x/preact-ui@1.4.3`, `jsr:@spy4x/preact-system@1.4.3`]

Deno.test(`a failed release with no bump PR is resolved with no read`, async () => {
  const { lines, reads, saved } = await resolve({ pr: null, version: null })
  expect(lines).toEqual([
    `the failed release of ${REPO} no longer holds it: it failed before its bump PR existed`,
  ])
  expect([reads, saved]).toEqual([[], [ID]])
})

Deno.test(`a failed release whose bump PR was closed unmerged is resolved`, async () => {
  const { lines, saved } = await resolve({}, { state: `closed` })
  expect(lines).toEqual([
    `the failed release of ${REPO} no longer holds it: ${REPO}#7 was closed unmerged`,
  ])
  expect(saved).toEqual([ID])
})

Deno.test(`a failed release whose every package JSR shows at its version is resolved`, async () => {
  for (const state of [`open`, `merged`] as const) {
    const { lines, reads, saved } = await resolve({}, { state, published: BOTH })
    expect(lines).toEqual([`the failed release of ${REPO} no longer holds it: 1.4.3 is on JSR`])
    expect([reads, saved]).toEqual([[`${REPO}#7`, ...BOTH], [ID]])
  }
})

Deno.test(`a failed release with a package JSR does not show, or no version, stays failed with no line`, async () => {
  for (const r of [{}, { version: null }]) {
    const { lines, saved } = await resolve(r, { state: `merged`, published: [BOTH[0]] })
    expect([lines, saved]).toEqual([[], []])
  }
})

Deno.test(`a failed release whose bump PR cannot be read stays failed with one line`, async () => {
  const { lines, saved } = await resolve({}, { state: null, published: BOTH })
  expect(lines).toEqual([`the failed release of ${REPO} stays: gh: timed out`])
  expect(saved).toEqual([])
})

Deno.test(`a failed release the guarded save finds moved says so`, async () => {
  const { lines } = await resolve({ pr: null }, { stays: false })
  expect(lines).toEqual([`the failed release of ${REPO} left failed meanwhile`])
})
