/**
 * The report's obstacles: the open `p1-tooling` issues of every `<owner>/*` repository, read with
 * `gh search issues` through an injected {@link Exec} port and checked with arktype. Nothing here
 * writes to GitHub.
 *
 * @module
 */
import { type } from "arktype"
import { type Exec, GH_TIMEOUT_MS } from "@server/engine-queue/github.ts"
import { ISSUE_REF } from "@server/engine-queue/refs.ts"
import { install } from "@server/engine-settings/install.ts"
import type { Obstacle } from "./digest.ts"

/**
 * The most issues the digest lists, as in the old engine. The search asks for one more, so the
 * digest can say the list was cut.
 */
export const OBSTACLES_MAX = 100

/** An issue as `gh search issues --json repository,number,title` gives it. */
const Found = type({
  "repository?": type({ nameWithOwner: `string` }).or(`null`),
  number: `number.integer`,
  title: `string`,
}).array().atMostLength(OBSTACLES_MAX + 1)

/**
 * The open `p1-tooling` issues, at most one more than {@link OBSTACLES_MAX}, sorted by reference
 * with numbers in order, skipping any whose reference is no `owner/repo#n`; `null` when gh fails,
 * is stopped after `timeoutMs`, prints no JSON or answers another shape, so the report still goes
 * out.
 */
export async function readObstacles(
  exec: Exec,
  timeoutMs = GH_TIMEOUT_MS,
): Promise<Obstacle[] | null> {
  try {
    const out = await exec([
      `gh`,
      `search`,
      `issues`,
      `--owner`,
      install().owner,
      `--label`,
      `p1-tooling`,
      `--state`,
      `open`,
      `--json`,
      `repository,number,title`,
      `--limit`,
      String(OBSTACLES_MAX + 1),
    ], { signal: AbortSignal.timeout(timeoutMs) })
    if (!out.success) return null
    const found = Found(JSON.parse(out.stdout))
    if (found instanceof type.errors) return null
    return found
      .map((i) => ({ issue: `${i.repository?.nameWithOwner}#${i.number}`, title: i.title }))
      .filter((o) => ISSUE_REF.test(o.issue))
      .sort((a, b) => a.issue.localeCompare(b.issue, `en`, { numeric: true }))
  } catch {
    return null
  }
}
