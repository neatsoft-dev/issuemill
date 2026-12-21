/**
 * Prepare a reviewed batch locally. Only the final branch creation writes a ref.
 * The operator reviews the manifest and the combined diff before opening a PR.
 *
 * @module
 */
import { RepositoryName } from "@domain/engine"
import { checkoutOf, install, ownerRepo } from "@server/engine-settings/install.ts"
import { type } from "arktype"
import { gatePassedHead, isBatch } from "./gate-sweep.ts"
import {
  checkState,
  type Exec,
  ghCli,
  type MergeView,
  OPEN_PULLS_MAX,
  readRepos,
} from "./github.ts"
import { checksHold, NO_RULE } from "./merge-green.ts"
import { safeBranch, stepsOf } from "./scratch-tree.ts"

const OID = /^[0-9a-f]{40}$/
const OpenHeads = type(`string.json.parse`).to(
  type({ number: `number.integer > 0`, headRefOid: OID }).array(),
)

/** Refuse uncertain reads, including a full page that gh may have truncated. */
function hold(view: MergeView, required: string[]): string | null {
  if (view.author?.login !== install().owner || view.isCrossRepository) {
    return `not an owner PR in this repository`
  }
  if (
    view.state !== `OPEN` || view.isDraft || view.title.includes(`[WIP]`) ||
    isBatch(view.title, view.headRefName)
  ) return `not an open, ready source PR`
  if (
    view.baseRefName !== `main` || !safeBranch(view.headRefName) ||
    view.mergeable !== `MERGEABLE` || ![`BEHIND`, `CLEAN`].includes(view.mergeStateStatus)
  ) {
    return `not mergeable into main`
  }
  if (
    !OID.test(view.headRefOid) || !view.comments || view.comments.length >= 100 ||
    gatePassedHead(view.comments) !== view.headRefOid
  ) return `no verified gate on this head`
  const checks = view.statusCheckRollup
  if (
    !checks || checks.length >= 100 ||
    checks.some((c) =>
      checkState(c) !== `SUCCESS` || (c.name ? c.status !== `COMPLETED` : !c.context)
    )
  ) return `incomplete or unsuccessful checks`
  return checksHold(checks, { ...NO_RULE, required })
}

/**
 * Read the selected PRs concurrently, then merge their pinned commits in the requested order.
 * A conflict leaves the last good tree as the next PR's starting point. No checkout or push.
 */
export async function prepareBatch([project, names, ...numbers]: string[], run: Exec) {
  const required = names?.split(`,`).map((name) => name.trim())
  if (
    !RepositoryName.allows(project) || !required?.every(Boolean) || !numbers.length ||
    numbers.some((n) => !/^[1-9]\d{0,8}$/.test(n)) || new Set(numbers).size !== numbers.length
  ) {
    throw new Error(`usage: engine:batch <project> <required-checks-csv> <pr-number>...`)
  }
  const repo = ownerRepo(project)
  const dir = checkoutOf(repo)
  const github = ghCli(run)
  const { step, attempt } = stepsOf(run)
  const git = (...args: string[]) => [`git`, `--no-replace-objects`, `-C`, dir, ...args]
  const origin = (await step(`reading origin`, git(`config`, `--get`, `remote.origin.url`))).trim()
  if (
    ![`git@github.com:${repo}`, `https://github.com/${repo}`].includes(
      origin.replace(/\.git$/, ``),
    ) ||
    await github.repoName(repo) !== repo || await github.defaultBranch(repo) !== `main`
  ) {
    throw new Error(`expected a GitHub checkout of ${repo} with default branch main`)
  }
  const remote = await step(
    `reading main`,
    git(`ls-remote`, `--exit-code`, `origin`, `refs/heads/main`),
  )
  const base = remote.split(`\t`)[0]
  if (!OID.test(base)) throw new Error(`invalid main commit`)
  const held: { pr: number; reason: string }[] = []
  const ready: { pr: number; head: string }[] = []
  const included: typeof ready = []
  const read = (pr: number) => github.mergeView(`${repo}#${pr}`)
  for await (const [pr, result] of readRepos(numbers.map(Number), read)) {
    if (result.status === `rejected`) {
      held.push({ pr, reason: `could not read PR` })
      continue
    }
    const reason = hold(result.value, required)
    if (reason) held.push({ pr, reason })
    else ready.push({ pr, head: result.value.headRefOid })
  }
  // A merge commit can also close an unselected PR, including one from a fork.
  const open = new Map<string, number>()
  if (ready.length) {
    const rows = OpenHeads(
      await step(`listing open PRs`, [
        `gh`,
        `pr`,
        `list`,
        `-R`,
        repo,
        `--state`,
        `open`,
        `--limit`,
        String(OPEN_PULLS_MAX),
        `--json`,
        `number,headRefOid`,
      ]),
    )
    if (
      rows instanceof type.errors || rows.length >= OPEN_PULLS_MAX ||
      new Set(rows.map((row) => row.number)).size !== rows.length
    ) {
      throw new Error(`incomplete list of open PRs`)
    }
    for (const { number, headRefOid } of rows) {
      // Shared heads cannot be included independently.
      open.set(headRefOid, open.has(headRefOid) ? 0 : number)
    }
    await step(
      `fetching pinned commits`,
      git(
        `fetch`,
        `--no-write-fetch-head`,
        `--no-tags`,
        `--no-prune`,
        `--no-recurse-submodules`,
        `--refmap=`,
        `origin`,
        base,
        ...ready.map(({ head }) => head),
      ),
    )
  }
  let tip = base
  for (const { pr, head } of ready) {
    const commits = await step(`checking ancestry`, git(`rev-list`, `${tip}..${head}`))
    if (
      open.get(head) !== pr || !commits.trim() ||
      commits.trim().split(`\n`).some((oid) => oid !== head && open.has(oid))
    ) {
      held.push({ pr, reason: `changed or overlapping open PR heads` })
      continue
    }
    const policy = await attempt(
      `checking CI definitions`,
      git(
        `diff`,
        `--quiet`,
        `${base}...${head}`,
        `--`,
        `.github`,
        `.woodpecker`,
        `.woodpecker.yml`,
        `.woodpecker.yaml`,
      ),
    )
    if (!policy.success) {
      held.push({ pr, reason: `cannot rule out CI changes` })
      continue
    }
    const merge = await attempt(`merging #${pr}`, git(`merge-tree`, `--write-tree`, tip, head))
    if (merge.code === 1) {
      held.push({ pr, reason: `merge conflict` })
      continue
    }
    const tree = merge.stdout.trim()
    if (!merge.success || !OID.test(tree)) throw new Error(`could not merge #${pr}`)
    tip = (await step(
      `committing #${pr}`,
      git(
        `commit-tree`,
        tree,
        `-p`,
        tip,
        `-p`,
        head,
        `-m`,
        `Merge reviewed PR #${pr}`,
      ),
    )).trim()
    if (!OID.test(tip)) throw new Error(`invalid merge commit`)
    included.push({ pr, head })
  }
  const branch = included.length ? `batch/${tip}` : null
  if (branch) await step(`creating batch branch`, git(`branch`, `--no-track`, branch, tip))
  return { repo, required, base, branch, head: branch ? tip : null, included, held }
}
