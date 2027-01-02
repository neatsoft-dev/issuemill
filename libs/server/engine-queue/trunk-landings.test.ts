import { expect } from "@std/expect"
import {
  findActiveLanding,
  formatLandingMessage,
  readTrunkLandings,
  TRUNK_BRANCH_TRAILER,
  TRUNK_ISSUE_TRAILER,
  TRUNK_REFS_ONLY_TRAILER,
  TRUNK_REVERTS_TRAILER,
  TRUNK_REVIEWED_TRAILER,
  validateCommitTitle,
} from "./trunk-landings.ts"

const sha = (hex: string) => hex.repeat(40).slice(0, 40)

const SHA_A = sha(`a`)
const SHA_B = sha(`b`)
const SHA_C = sha(`c`)
const REV_1 = sha(`1`)
const REV_2 = sha(`2`)
const REV_3 = sha(`3`)

Deno.test(`validateCommitTitle accepts clean single-line conventional titles`, () => {
  expect(validateCommitTitle(`feat(queue): add trunk landing reader`)).toBeNull()
  expect(validateCommitTitle(`fix: handle empty list (ref 12)`)).toBeNull()
  expect(validateCommitTitle(`fix: mention issue (#42)`)).toBeNull()
})

Deno.test(`validateCommitTitle refuses empty, multiline, control characters and closing keywords`, () => {
  expect(validateCommitTitle(``)).toContain(`empty`)
  expect(validateCommitTitle(`   \t  `)).toContain(`empty`)
  expect(validateCommitTitle(`first line\nsecond line`)).toContain(`single line`)
  expect(validateCommitTitle(`first line\rsecond line`)).toContain(`single line`)
  expect(validateCommitTitle(`bad\x07bell`)).toContain(`control`)
  expect(validateCommitTitle(`feat: work fixes #12`)).toContain(`closing keyword`)
  expect(validateCommitTitle(`Closes owner/repo#9`)).toContain(`closing keyword`)
  expect(validateCommitTitle(`fix: #12`)).toContain(`closing keyword`)
  expect(validateCommitTitle(`resolves https://github.com/acme/shop/issues/5`)).toContain(
    `closing keyword`,
  )
  expect(validateCommitTitle(`closed: #99`)).toContain(`closing keyword`)
})

Deno.test(`formatLandingMessage builds required and optional trailers`, () => {
  const message = formatLandingMessage({
    title: `feat: add widget`,
    issue: `acme/shop#42`,
    reviewed: REV_1,
    branch: `feat/widget`,
    refsOnly: true,
    reverts: SHA_A,
  })
  expect(message).toBe(
    [
      `feat: add widget`,
      ``,
      `${TRUNK_ISSUE_TRAILER}: acme/shop#42`,
      `${TRUNK_REVIEWED_TRAILER}: ${REV_1}`,
      `${TRUNK_BRANCH_TRAILER}: feat/widget`,
      `${TRUNK_REFS_ONLY_TRAILER}: true`,
      `${TRUNK_REVERTS_TRAILER}: ${SHA_A}`,
    ].join(`\n`),
  )
})

Deno.test(`readTrunkLandings returns active landings in chronological order`, () => {
  const c1 = {
    sha: SHA_A,
    message: formatLandingMessage({
      title: `feat: first`,
      issue: `acme/shop#1`,
      reviewed: REV_1,
      branch: `feat/first`,
    }),
  }
  const c2 = {
    sha: SHA_B,
    message: formatLandingMessage({
      title: `feat: second`,
      issue: `acme/shop#2`,
      reviewed: REV_2,
      branch: `feat/second`,
      refsOnly: true,
    }),
  }
  const result = readTrunkLandings([c1, c2])
  expect(result.withoutTrailers).toEqual([])
  expect(result.landings).toEqual([
    {
      sha: SHA_A,
      title: `feat: first`,
      issue: `acme/shop#1`,
      reviewed: REV_1,
      branch: `feat/first`,
      refsOnly: false,
    },
    {
      sha: SHA_B,
      title: `feat: second`,
      issue: `acme/shop#2`,
      reviewed: REV_2,
      branch: `feat/second`,
      refsOnly: true,
    },
  ])
  expect(findActiveLanding(result.landings, REV_2)?.sha).toBe(SHA_B)
  expect(findActiveLanding(result.landings, REV_3)).toBeUndefined()
})

Deno.test(`readTrunkLandings drops a reverted landing while keeping the revert commit`, () => {
  const original = {
    sha: SHA_A,
    message: formatLandingMessage({
      title: `feat: original`,
      issue: `acme/shop#1`,
      reviewed: REV_1,
      branch: `feat/original`,
    }),
  }
  const revert = {
    sha: SHA_B,
    message: formatLandingMessage({
      title: `revert: undo original`,
      issue: `acme/shop#2`,
      reviewed: REV_2,
      branch: `fix/revert`,
      reverts: SHA_A,
    }),
  }
  const result = readTrunkLandings([original, revert])
  expect(result.withoutTrailers).toEqual([])
  expect(result.landings.map((l) => l.sha)).toEqual([SHA_B])
  expect(findActiveLanding(result.landings, REV_1)).toBeUndefined()
  expect(findActiveLanding(result.landings, REV_2)?.sha).toBe(SHA_B)
})

Deno.test(`readTrunkLandings ignores a reverted revert so the original landing stays active`, () => {
  const original = {
    sha: SHA_A,
    message: formatLandingMessage({
      title: `feat: original`,
      issue: `acme/shop#1`,
      reviewed: REV_1,
      branch: `feat/original`,
    }),
  }
  const revert = {
    sha: SHA_B,
    message: formatLandingMessage({
      title: `revert: undo original`,
      issue: `acme/shop#2`,
      reviewed: REV_2,
      branch: `fix/revert`,
      reverts: SHA_A,
    }),
  }
  const revertOfRevert = {
    sha: SHA_C,
    message: formatLandingMessage({
      title: `revert: restore original`,
      issue: `acme/shop#3`,
      reviewed: REV_3,
      branch: `fix/restore`,
      reverts: SHA_B,
    }),
  }
  const result = readTrunkLandings([original, revert, revertOfRevert])
  expect(result.withoutTrailers).toEqual([])
  expect(result.landings.map((l) => l.sha)).toEqual([SHA_A, SHA_C])
  expect(findActiveLanding(result.landings, REV_1)?.sha).toBe(SHA_A)
  expect(findActiveLanding(result.landings, REV_2)).toBeUndefined()
  expect(findActiveLanding(result.landings, REV_3)?.sha).toBe(SHA_C)
})

Deno.test(`readTrunkLandings records commits without trailers or with malformed trailers in withoutTrailers`, () => {
  const plain = { sha: SHA_A, message: `chore: manual commit without trailers` }
  const badSha = {
    sha: SHA_B,
    message: [
      `feat: malformed reviewed sha`,
      ``,
      `${TRUNK_ISSUE_TRAILER}: acme/shop#1`,
      `${TRUNK_REVIEWED_TRAILER}: not-a-sha`,
      `${TRUNK_BRANCH_TRAILER}: feat/x`,
    ].join(`\n`),
  }
  const badRefsOnly = {
    sha: SHA_C,
    message: [
      `feat: malformed refs-only`,
      ``,
      `${TRUNK_ISSUE_TRAILER}: acme/shop#1`,
      `${TRUNK_REVIEWED_TRAILER}: ${REV_1}`,
      `${TRUNK_BRANCH_TRAILER}: feat/x`,
      `${TRUNK_REFS_ONLY_TRAILER}: false`,
    ].join(`\n`),
  }
  const result = readTrunkLandings([plain, badSha, badRefsOnly])
  expect(result.landings).toEqual([])
  expect(result.withoutTrailers).toEqual([plain, badSha, badRefsOnly])
})
