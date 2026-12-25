/**
 * The report's merge waits: per repository, how many of the owner's PRs merged in the window and
 * how long each waited from its passed gate to the merge, read with one paginated `gh api graphql`
 * search through an injected {@link Exec} port and checked with arktype. Nothing here writes to
 * GitHub.
 *
 * @module
 */
import { median, quantileSorted } from "@spy4x/platform/universal/statistics"
import { type } from "arktype"
import { gatePassedAt, isBatch } from "@server/engine-queue/gate-sweep.ts"
import { Actor, type Exec, GH_TIMEOUT_MS, user } from "@server/engine-queue/github.ts"
import { install, isOwnRef } from "@server/engine-settings/install.ts"

/** One repository's merged PRs; the waits are `null` when none of them had a passed gate. */
export interface MergeWait {
  repo: string
  merged: number
  /** How many of them had a passed gate on the head that merged. */
  gated: number
  medianMs: number | null
  p90Ms: number | null
}

/** `--paginate` follows only a variable named `$endCursor`. */
const QUERY = `query($q:String!,$endCursor:String){
  search(query:$q,type:ISSUE,first:100,after:$endCursor){
    issueCount pageInfo{hasNextPage endCursor}
    nodes{... on PullRequest{
      title headRefName headRefOid mergedAt repository{nameWithOwner}
      comments(last:100){nodes{author{__typename login} body createdAt}}
    }}
  }
}`

const Pages = type({
  "errors?": `never`,
  data: {
    search: {
      issueCount: `number.integer`,
      nodes: type({
        title: `string`,
        headRefName: `string`,
        headRefOid: `string`,
        mergedAt: `string`,
        repository: { nameWithOwner: `string` },
        comments: {
          nodes: type({ author: Actor, body: `string`, createdAt: `string` }).array(),
        },
      }).array(),
    },
  },
}).array()

/**
 * The merge waits of the PRs merged from `since` until `now`, the repository with the most first,
 * batch PRs left out as their member PRs are listed as merged themselves; `null` when gh fails, is
 * stopped after `timeoutMs`, prints no JSON or another shape, or returns fewer PRs than the search
 * counted.
 */
export async function readMergeWaits(
  exec: Exec,
  since: Date,
  now: Date,
  timeoutMs = GH_TIMEOUT_MS,
): Promise<MergeWait[] | null> {
  try {
    const { owner, checkouts } = install()
    const second = (at: Date) => `${at.toISOString().slice(0, 19)}Z`
    const search = [
      `is:pr is:merged author:${owner}`,
      ...checkouts.size ? [] : [`user:${owner}`],
      `merged:${second(since)}..${second(now)}`,
    ].join(` `)
    const out = await exec([
      `gh`,
      `api`,
      `graphql`,
      `--paginate`,
      `--slurp`,
      `-f`,
      `query=${QUERY}`,
      `-f`,
      `q=${search}`,
    ], { signal: AbortSignal.timeout(timeoutMs) })
    if (!out.success) return null
    const pages = Pages(JSON.parse(out.stdout))
    if (pages instanceof type.errors) return null
    const pulls = pages.flatMap((page) => page.data.search.nodes)
    // A missing page, or a search over the 1,000 results GitHub returns, would give a partial count.
    if (pulls.length < (pages.at(-1)?.data.search.issueCount ?? Infinity)) return null
    const repos = new Map<string, { merged: number; waits: number[] }>()
    for (const pr of pulls) {
      const repo = pr.repository.nameWithOwner
      if (!isOwnRef(repo) || isBatch(pr.title, pr.headRefName)) continue
      const found = repos.get(repo) ?? { merged: 0, waits: [] }
      repos.set(repo, found)
      found.merged++
      const comments = pr.comments.nodes.map((c) => ({ ...c, author: user(c.author) }))
      const passed = gatePassedAt(comments, pr.headRefOid)
      if (passed === null) continue
      const wait = Date.parse(pr.mergedAt) - Date.parse(passed)
      // A marker written after the merge gated nothing.
      if (wait >= 0) found.waits.push(wait)
    }
    return [...repos].map(([repo, { merged, waits }]) => ({
      repo,
      merged,
      gated: waits.length,
      medianMs: median(waits) ?? null,
      p90Ms: waits.length ? quantileSorted(waits.toSorted((a, b) => a - b), 0.9) : null,
    })).sort((a, b) => b.merged - a.merged || a.repo.localeCompare(b.repo))
  } catch {
    return null
  }
}
