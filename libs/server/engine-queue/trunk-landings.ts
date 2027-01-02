/**
 * Pure commit-trailer formatting, title validation and landing-history reading for trunk-based
 * landings (docs/queue-trunk.md). Shared by `trunk-land.ts` and future snapshot and lead-brief
 * readers. No I/O.
 *
 * @module
 */
import { ISSUE_REF } from "./refs.ts"
import { safeBranch } from "./scratch-tree.ts"

/** Trailer key naming the issue (`owner/repo#n`) a trunk commit lands for. */
export const TRUNK_ISSUE_TRAILER = `Issuemill-Issue`
/** Trailer key naming the 40-hex reviewed commit SHA squashed into the trunk commit. */
export const TRUNK_REVIEWED_TRAILER = `Issuemill-Reviewed`
/** Trailer key naming the source branch name. */
export const TRUNK_BRANCH_TRAILER = `Issuemill-Branch`
/** Optional trailer key marking a landing that only references its issue without closing it. */
export const TRUNK_REFS_ONLY_TRAILER = `Issuemill-Refs-Only`
/** Optional trailer key naming the 40-hex trunk commit SHA that this commit reverts. */
export const TRUNK_REVERTS_TRAILER = `Issuemill-Reverts`

/** A 40-character lowercase hexadecimal Git commit SHA. */
export const COMMIT_SHA = /^[0-9a-f]{40}$/

/**
 * GitHub closing keyword followed by an issue reference (`#n`, `owner/repo#n`, or an issue URL).
 * Linear-time: each quantifier sits on its own disjoint character class.
 */
const CLOSING_KEYWORD = new RegExp(
  String.raw`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)(?::[ \t]*|[ \t]+)` +
    String.raw`(?:https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+|(?:[\w.-]+\/[\w.-]+)?#\d+)`,
  `i`,
)

/** A commit on `trunk` not yet on `main`, as returned by GitHub's compare endpoint. */
export interface TrunkCommit {
  sha: string
  message: string
}

/** Input to {@link formatLandingMessage}. */
export interface LandingMessageInput {
  title: string
  issue: string
  reviewed: string
  branch: string
  refsOnly?: boolean
  reverts?: string
}

/** One active (non-reverted) landing parsed from a commit on `trunk`. */
export interface TrunkLanding {
  sha: string
  title: string
  issue: string
  reviewed: string
  branch: string
  refsOnly: boolean
  reverts?: string
}

/** Output of {@link readTrunkLandings}: active landings and commits missing valid trailers. */
export interface TrunkLandingsResult {
  landings: TrunkLanding[]
  withoutTrailers: TrunkCommit[]
}

/**
 * Validates a landing commit title. Returns an error reason when invalid, or `null` when valid.
 * Refuses empty or whitespace-only titles, line breaks, control characters, and GitHub closing
 * keywords so a trunk commit cannot accidentally close an issue before the snapshot reaches main.
 */
export function validateCommitTitle(title: string): string | null {
  if (!title.trim()) return `commit title must not be empty`
  if (/[\r\n]/.test(title)) return `commit title must be a single line`
  if (/\p{Cc}/u.test(title)) return `commit title must not contain control characters`
  if (CLOSING_KEYWORD.test(title)) {
    return `commit title must not contain a GitHub closing keyword`
  }
  return null
}

/**
 * Formats the full commit message for a trunk landing: `<title>\n\n` followed by the required
 * `Issuemill-*` trailers and any optional trailers. Throws if any input field is invalid.
 */
export function formatLandingMessage(input: LandingMessageInput): string {
  const titleError = validateCommitTitle(input.title)
  if (titleError) throw new Error(titleError)
  if (!ISSUE_REF.test(input.issue)) throw new Error(`invalid issue reference: ${input.issue}`)
  if (!COMMIT_SHA.test(input.reviewed)) {
    throw new Error(`invalid reviewed commit SHA: ${input.reviewed}`)
  }
  if (!safeBranch(input.branch) || input.branch.includes(`#`) || input.branch.includes(`?`)) {
    throw new Error(`invalid branch name: ${input.branch}`)
  }
  if (input.reverts !== undefined && !COMMIT_SHA.test(input.reverts)) {
    throw new Error(`invalid reverts commit SHA: ${input.reverts}`)
  }
  const trailers = [
    `${TRUNK_ISSUE_TRAILER}: ${input.issue}`,
    `${TRUNK_REVIEWED_TRAILER}: ${input.reviewed}`,
    `${TRUNK_BRANCH_TRAILER}: ${input.branch}`,
    ...(input.refsOnly ? [`${TRUNK_REFS_ONLY_TRAILER}: true`] : []),
    ...(input.reverts ? [`${TRUNK_REVERTS_TRAILER}: ${input.reverts}`] : []),
  ]
  return `${input.title.trim()}\n\n${trailers.join(`\n`)}`
}

/** The `Issuemill-*` keys that may appear at most once in a trailer block. */
const ISSUEMILL_KEYS = new Set([
  TRUNK_ISSUE_TRAILER,
  TRUNK_REVIEWED_TRAILER,
  TRUNK_BRANCH_TRAILER,
  TRUNK_REFS_ONLY_TRAILER,
  TRUNK_REVERTS_TRAILER,
])

/**
 * Parses a commit's trailing trailer block (after the last blank line) into a {@link TrunkLanding},
 * or returns `null` if required trailers are missing or any `Issuemill-*` trailer is malformed.
 */
function parseLandingCommit(commit: TrunkCommit): TrunkLanding | null {
  const normalized = commit.message.replace(/\r\n/g, `\n`).trimEnd()
  if (!normalized) return null
  const lines = normalized.split(`\n`)
  const title = lines[0] ?? ``

  // Find the last blank line separating the body/title from the trailing trailer block.
  let lastBlank = -1
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim() === ``) {
      lastBlank = i
      break
    }
  }
  if (lastBlank < 1 || lastBlank === lines.length - 1) return null

  const trailerLines = lines.slice(lastBlank + 1)
  const values = new Map<string, string>()
  for (const line of trailerLines) {
    const match = /^([A-Za-z][A-Za-z0-9-]*):[ \t]+(.+)$/.exec(line)
    if (!match) return null
    const [, key, rawValue] = match
    const value = rawValue.trim()
    if (ISSUEMILL_KEYS.has(key)) {
      if (values.has(key)) return null
      values.set(key, value)
    }
  }

  const issue = values.get(TRUNK_ISSUE_TRAILER)
  const reviewed = values.get(TRUNK_REVIEWED_TRAILER)
  const branch = values.get(TRUNK_BRANCH_TRAILER)
  if (!issue || !ISSUE_REF.test(issue)) return null
  if (!reviewed || !COMMIT_SHA.test(reviewed)) return null
  if (!branch || !safeBranch(branch) || branch.includes(`#`) || branch.includes(`?`)) return null

  const refsOnlyRaw = values.get(TRUNK_REFS_ONLY_TRAILER)
  if (refsOnlyRaw !== undefined && refsOnlyRaw !== `true`) return null

  const reverts = values.get(TRUNK_REVERTS_TRAILER)
  if (reverts !== undefined && !COMMIT_SHA.test(reverts)) return null

  return {
    sha: commit.sha,
    title,
    issue,
    reviewed,
    branch,
    refsOnly: refsOnlyRaw === `true`,
    ...(reverts ? { reverts } : {}),
  }
}

/**
 * Reads the commits that `trunk` has and `main` lacks (ordered oldest-first as GitHub compare
 * returns). Walks newest-first so reverts cancel their target landing, and a reverted revert is
 * dropped without applying its own `Issuemill-Reverts` trailer. Restores both `landings` and
 * `withoutTrailers` to chronological (oldest-first) order.
 */
export function readTrunkLandings(commits: readonly TrunkCommit[]): TrunkLandingsResult {
  const reverted = new Set<string>()
  const landingsReversed: TrunkLanding[] = []
  const withoutTrailersReversed: TrunkCommit[] = []

  for (let i = commits.length - 1; i >= 0; i--) {
    const commit = commits[i]
    const parsed = parseLandingCommit(commit)
    if (!parsed) {
      withoutTrailersReversed.push(commit)
      continue
    }
    if (reverted.has(commit.sha)) continue
    if (parsed.reverts) reverted.add(parsed.reverts)
    landingsReversed.push(parsed)
  }

  return {
    landings: landingsReversed.reverse(),
    withoutTrailers: withoutTrailersReversed.reverse(),
  }
}

/**
 * Finds an active (non-reverted) landing on `trunk` whose reviewed commit matches `reviewedSha`.
 */
export function findActiveLanding(
  landings: readonly TrunkLanding[],
  reviewedSha: string,
): TrunkLanding | undefined {
  return landings.find((landing) => landing.reviewed === reviewedSha)
}
