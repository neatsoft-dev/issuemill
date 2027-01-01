/**
 * The main CI refresh: reads the GraphQL `statusCheckRollup` of each recent merge commit, where
 * the default branch's push checks (both commit statuses and GitHub Actions check runs) report,
 * into `engine_pr_stats.main_ci` (docs/engine-import.md, "Main CI"). The transcript import runs it
 * after the PR stats refresh.
 *
 * @module
 */
import { type } from "arktype"
import type postgres from "postgres"
import { type Gh, GH_TIMEOUT_MS, REPO } from "./pr-stats.ts"

/** A commit status node inside `statusCheckRollup.contexts`. */
const StatusContextNode = type({
  __typename: `'StatusContext'`,
  "context?": `string | null`,
  state: `string`,
  "description?": `string | null`,
})

/** A GitHub Actions or GitHub App check run node inside `statusCheckRollup.contexts`. */
const CheckRunNode = type({
  __typename: `'CheckRun'`,
  "name?": `string | null`,
  status: `string`,
  "conclusion?": `string | null`,
  "checkSuite?": type({
    "workflowRun?": type({ event: `string` }).or(`null`),
  }).or(`null`),
})

const RollupNode = StatusContextNode.or(CheckRunNode)

/** The GraphQL response for one page of a commit's `statusCheckRollup`. */
const RollupResponse = type({
  data: {
    repository: type({
      object: type({
        statusCheckRollup: type({
          state: `string | null`,
          contexts: {
            pageInfo: {
              hasNextPage: `boolean`,
              endCursor: `string | null`,
            },
            nodes: RollupNode.array(),
          },
        }).or(`null`),
      }).or(`null`),
    }).or(`null`),
  },
})

/** One node of a commit's `statusCheckRollup.contexts`. */
export type RollupContext = typeof RollupNode.infer

/** A commit's combined check rollup as read from GitHub's GraphQL API. */
export interface CommitRollup {
  state: string | null
  contexts: RollupContext[]
}

/** One page of a commit's combined check rollup (up to 100 contexts). */
const ROLLUP_QUERY = `query($owner: String!, $name: String!, $oid: GitObjectID!, $after: String) {
  repository(owner: $owner, name: $name) {
    object(oid: $oid) {
      ... on Commit {
        statusCheckRollup {
          state
          contexts(first: 100, after: $after) {
            pageInfo { hasNextPage endCursor }
            nodes {
              __typename
              ... on StatusContext { context state description }
              ... on CheckRun {
                name
                status
                conclusion
                checkSuite { workflowRun { event } }
              }
            }
          }
        }
      }
    }
  }
}`

/** The most pages of 100 contexts read per commit, matching `libs/server/engine-queue/github.ts`. */
const MAX_CONTEXT_PAGES = 10

/** The descriptions Woodpecker gives a pipeline it canceled, or one a newer push skipped. */
const CANCELED = new Set([`pipeline was canceled`, `pipeline was skipped`])

const PENDING_RUN_STATUSES = new Set([`QUEUED`, `IN_PROGRESS`, `WAITING`, `PENDING`, `REQUESTED`])
const FAILURE_CONCLUSIONS = new Set([
  `FAILURE`,
  `TIMED_OUT`,
  `STARTUP_FAILURE`,
  `ACTION_REQUIRED`,
])
const CANCELED_CONCLUSIONS = new Set([`CANCELLED`, `STALE`])

type CheckState = `success` | `failure` | `error` | `pending` | `canceled` | `skipped`

/** A full commit sha, so no value from GitHub can pass as a flag or a path. */
const SHA = /^[0-9a-f]{40}$/

/** How long after a merge its commit status is still read. */
export const MAIN_CI_WINDOW_MS = 3 * 24 * 3600_000

/** How long a merge with no status at all waits before it counts as a repository without CI. */
export const NO_CI_AFTER_MS = 2 * 3600_000

/** What a refresh needs. */
export interface MainCiOptions {
  sql: postgres.Sql
  gh: Gh
  /** Decides the 3-day window and the 2-hour wait for a commit with no status. */
  now: Date
  /** Merges read at most. */
  limit?: number
  /** Milliseconds one `gh` call may take; tests make it small. */
  ghTimeoutMs?: number
}

/** The outcome of a refresh. On failure the states stored before the error stay. */
export interface MainCiResult {
  success: boolean
  output: {
    /** Merges whose state came from GitHub. */
    stored: number
    /** Rows whose `main_ci` changed. */
    changed: number
  }
  error?: string
}

/**
 * The `main_ci` value for a merge's `statusCheckRollup`, or undefined for a state this does not
 * know. Only checks that {@link counts} are read: Woodpecker pipelines other than `push` and
 * GitHub Actions runs whose workflow event is not `push` are dropped. Non-Actions check runs
 * without a `workflowRun` and commit statuses without a context still count.
 *
 * When no contexts exist, a `null`, `pending`, or `expected` rollup state becomes `none` 2 hours
 * after `mergedAt` (else `pending`), and `failure`, `error`, or `success` are kept lowercase. When
 * contexts exist but none count, it also becomes `pending`/`none`. Otherwise any unknown counted
 * check yields `undefined`; known checks combine by precedence `failure` > `error` > `pending` >
 * `canceled` > `success`, and all `skipped` checks yield `canceled`.
 */
export function mainCiState(rollup: CommitRollup, mergedAt: Date, now: Date): string | undefined {
  const noCi = () => now.getTime() - mergedAt.getTime() >= NO_CI_AFTER_MS ? `none` : `pending`
  if (rollup.contexts.length === 0) {
    const state = rollup.state?.toLowerCase() ?? null
    if (state === null || state === `pending` || state === `expected`) return noCi()
    if (state === `failure` || state === `error` || state === `success`) return state
    return undefined
  }
  const counted = rollup.contexts.filter(counts)
  if (counted.length === 0) return noCi()
  const states = counted.map(checkState)
  if (states.some((s) => s === undefined)) return undefined
  for (const state of [`failure`, `error`, `pending`, `canceled`, `success`] as const) {
    if (states.includes(state)) return state
  }
  return `canceled`
}

/** Whether a check decides `main_ci`: push Woodpecker statuses, non-Woodpecker statuses, Actions push runs, and non-Actions check runs. */
function counts(node: RollupContext): boolean {
  if (node.__typename === `StatusContext`) {
    const context = node.context ?? ``
    return !context.startsWith(`ci/woodpecker/`) || context.startsWith(`ci/woodpecker/push/`)
  }
  const workflowRun = node.checkSuite?.workflowRun
  return !workflowRun || workflowRun.event === `push`
}

/** Maps a counted status or check run to its normalized state, or undefined when unknown. */
function checkState(node: RollupContext): CheckState | undefined {
  if (node.__typename === `StatusContext`) {
    const state = node.state.toLowerCase()
    if (state === `success`) return `success`
    if (state === `pending` || state === `expected`) return `pending`
    if (state === `failure` || state === `error`) {
      return CANCELED.has(node.description?.trim().toLowerCase() ?? ``) ? `canceled` : state
    }
    return undefined
  }
  if (PENDING_RUN_STATUSES.has(node.status)) return `pending`
  if (node.status !== `COMPLETED`) return undefined
  const conclusion = node.conclusion
  if (conclusion === `SUCCESS` || conclusion === `NEUTRAL`) return `success`
  if (conclusion && FAILURE_CONCLUSIONS.has(conclusion)) return `failure`
  if (conclusion && CANCELED_CONCLUSIONS.has(conclusion)) return `canceled`
  if (conclusion === `SKIPPED`) return `skipped`
  return undefined
}

/**
 * Reads the GraphQL `statusCheckRollup` of the merge commit for up to `limit` MERGED rows of
 * `engine_pr_stats` merged in the 3 days before `now` whose `main_ci` is unread or `pending`,
 * earliest merge first, then by URL in byte order, and stores {@link mainCiState}. Every other
 * state is final. A `gh` error, bad output, an unknown state, too many pages, or an odd
 * repository or sha leaves the row as it was.
 */
export async function refreshMainCi(options: MainCiOptions): Promise<MainCiResult> {
  const { sql, gh, now, limit = 50, ghTimeoutMs = GH_TIMEOUT_MS } = options
  const output = { stored: 0, changed: 0 }
  try {
    const due = await sql<{ url: string; repo: string; sha: string; merged_at: Date }[]>`
      SELECT url, repo, merge_commit AS sha, merged_at FROM engine_pr_stats
      WHERE state = 'MERGED' AND merge_commit IS NOT NULL
        AND COALESCE(main_ci, 'pending') = 'pending'
        AND merged_at >= ${new Date(now.getTime() - MAIN_CI_WINDOW_MS).toISOString()}
      ORDER BY merged_at, url COLLATE "C"
      LIMIT ${limit}`
    for (const pr of due) {
      if (!REPO.test(pr.repo) || !SHA.test(pr.sha)) continue
      const rollup = await readRollup(gh, pr.repo, pr.sha, ghTimeoutMs)
      const state = rollup && mainCiState(rollup, pr.merged_at, now)
      if (!state) continue
      const updated = await sql`UPDATE engine_pr_stats SET main_ci = ${state}
        WHERE url = ${pr.url} AND main_ci IS DISTINCT FROM ${state}`
      output.stored++
      output.changed += updated.count
    }
    return { success: true, output }
  } catch (error) {
    return {
      success: false,
      output,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** A commit's `statusCheckRollup` from `gh api graphql`, or undefined on failure or too many pages. */
async function readRollup(
  gh: Gh,
  repo: string,
  sha: string,
  timeoutMs: number,
): Promise<CommitRollup | undefined> {
  const [owner, name] = repo.split(`/`)
  const contexts: RollupContext[] = []
  let state: string | null = null
  let after: string | undefined
  try {
    for (let page = 1; page <= MAX_CONTEXT_PAGES; page++) {
      const args = [
        `api`,
        `graphql`,
        `-f`,
        `query=${ROLLUP_QUERY}`,
        `-f`,
        `owner=${owner}`,
        `-f`,
        `name=${name}`,
        `-f`,
        `oid=${sha}`,
      ]
      if (after !== undefined) args.push(`-f`, `after=${after}`)
      const out = await gh(args, AbortSignal.timeout(timeoutMs))
      if (!out.success) return undefined
      const parsed = RollupResponse(JSON.parse(out.stdout))
      if (parsed instanceof type.errors) return undefined
      const object = parsed.data.repository?.object
      if (!object) return undefined
      const rollup = object.statusCheckRollup
      if (!rollup) return { state: null, contexts: [] }
      if (page === 1) state = rollup.state
      contexts.push(...rollup.contexts.nodes)
      if (!rollup.contexts.pageInfo.hasNextPage) return { state, contexts }
      if (!rollup.contexts.pageInfo.endCursor || page === MAX_CONTEXT_PAGES) return undefined
      after = rollup.contexts.pageInfo.endCursor
    }
    return undefined
  } catch {
    return undefined
  }
}
