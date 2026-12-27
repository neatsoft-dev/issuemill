/**
 * Prepare a reviewed batch locally. Only the final branch creation writes a ref.
 * The operator reviews the manifest and the combined diff before opening a PR.
 *
 * @module
 */
import { RepositoryName } from "@domain/engine"
import { checkoutOf, install, ownerRepo } from "@server/engine-settings/install.ts"
import { type } from "arktype"
import { type CiPipelines, LOCKFILE, pipelineRef } from "./ci-flake.ts"
import { gateOutdated, gatePassedHead, isBatch } from "./gate-sweep.ts"
import {
  checkState,
  type Exec,
  ghCli,
  type MergeView,
  OPEN_PULLS_MAX,
  readRepos,
} from "./github.ts"
import { checksHold, mergeChecks, NO_RULE, type Rollup } from "./merge-green.ts"
import { OWNER_LABELS } from "./owner-held.ts"
import { safeBranch, type Steps, stepsOf } from "./scratch-tree.ts"

const OID = /^[0-9a-f]{40}$/
const OpenHeads = type(`string.json.parse`).to(
  type({ number: `number.integer > 0`, headRefOid: OID }).array(),
)

/** The longest patch the batch readers take, in UTF-16 code units. */
export const MAX_REVIEW_PATCH = 100_000

/** Both planning and review require a complete text diff the readers can inspect. */
export function reviewPatchHold(patch: string, limit = MAX_REVIEW_PATCH) {
  if (patch.length > limit) return `combined diff too large`
  if (
    !patch.startsWith(`diff --git `) || patch.includes(`�`) || patch.includes(`\0`) ||
    /^Binary files |^GIT binary patch|^.*mode 160000$|^index .* 160000$/m.test(patch)
  ) return `unsupported diff`
  return null
}

/**
 * The planner sizes the default patch. Readers can request more surrounding code.
 * Errors never quote git's output, which can hold part of a patch no secret scan has read.
 */
export async function reviewPatch(
  { attempt }: Pick<Steps, `attempt`>,
  cwd: string,
  base: string,
  head: string,
  contextLines?: number,
) {
  const out = await attempt(`reading batch diff`, [
    `git`,
    `--no-replace-objects`,
    `-C`,
    cwd,
    `diff`,
    `--no-ext-diff`,
    `--no-textconv`,
    `--no-color`,
    `--no-renames`,
    `--ignore-submodules=none`,
    ...(contextLines === undefined ? [] : [`-U${contextLines}`]),
    base,
    head,
    `--`,
  ])
  if (!out.success) throw new Error(`reading batch diff failed`)
  return out.stdout
}

/** The owner can pause either a source or the combined PR. */
export const ownerHeld = (view: MergeView) =>
  view.labels?.some(({ name }) => OWNER_LABELS.includes(name))

/** Refuse uncertain reads, including a full page that gh may have truncated. */
export async function sourceHold(
  view: MergeView,
  required: string[],
  ci?: CiPipelines,
): Promise<string | null> {
  if (ownerHeld(view)) return `owner label`
  if (view.author?.login !== install().owner || view.isCrossRepository) {
    return `not an owner PR in this repository`
  }
  if (
    view.state !== `OPEN` || view.isDraft || view.title.includes(`[WIP]`) ||
    isBatch(view.title, view.headRefName)
  ) return `not an open, ready source PR`
  if (
    view.baseRefName !== `main` || !safeBranch(view.headRefName) ||
    view.mergeable !== `MERGEABLE` ||
    ![`BEHIND`, `CLEAN`, `UNSTABLE`].includes(view.mergeStateStatus)
  ) {
    return `not mergeable into main`
  }
  if (
    !OID.test(view.headRefOid) || !view.comments || view.comments.length >= 100 ||
    gatePassedHead(view.comments) !== view.headRefOid
  ) return `no verified gate on this head`
  return batchChecks(view, required, await mergeChecks(view, ci))
}

/** Require success even for optional checks. Only checks left out of `checks` explain UNSTABLE. */
export function batchChecks(
  view: MergeView,
  required: string[],
  checks: Rollup = view.statusCheckRollup ?? [],
): string | null {
  const all = view.statusCheckRollup
  if (!required.length || !all || all.length >= 100) return `incomplete checks`
  if (
    (view.mergeStateStatus === `UNSTABLE` && checks.length === all.length) ||
    checks.some((c) =>
      checkState(c) !== `SUCCESS` || (c.name ? c.status !== `COMPLETED` : !c.context)
    )
  ) return `incomplete or unsuccessful checks`
  let pipeline: string | undefined
  for (const check of checks) {
    const name = check.name ?? check.context ?? ``
    if (!name.startsWith(`ci/woodpecker/pr/`) || !required.includes(name)) continue
    const ref = pipelineRef(check.targetUrl ?? ``)
    if (!ref || (pipeline && pipeline !== `${ref.id}/${ref.number}`)) {
      return `required Woodpecker checks do not identify one pipeline`
    }
    pipeline = `${ref.id}/${ref.number}`
  }
  return checksHold(checks, { ...NO_RULE, required })
}

/** Check repository identity and read main from the trusted checkout. */
export async function batchCheckout(repo: string, run: Exec) {
  const dir = checkoutOf(repo)
  const github = ghCli(run)
  const { step } = stepsOf(run)
  const git = (...args: string[]) => [`git`, `--no-replace-objects`, `-C`, dir, ...args]
  const origin = (await step(`reading origin`, git(`config`, `--get`, `remote.origin.url`))).trim()
  const canonical = await github.repoName(repo)
  const trusted = [
    `git@github.com:${canonical}`,
    `https://github.com/${canonical}`,
    `ssh://git@github.com/${canonical}`,
  ].includes(origin.replace(/\.git$/, ``))
  if (
    !trusted || canonical.split(`/`)[0] !== repo.split(`/`)[0] ||
    await github.defaultBranch(repo) !== `main`
  ) {
    throw new Error(`expected a GitHub checkout of ${repo} with default branch main`)
  }
  const remote = await step(
    `reading main`,
    git(`ls-remote`, `--exit-code`, `origin`, `refs/heads/main`),
  )
  const base = remote.split(`\t`)[0]
  if (!OID.test(base)) throw new Error(`invalid main commit`)
  return { git, base, origin, canonical }
}

/** Include forks and retain shared heads as ineligible. */
export async function openHeads(repo: string, run: Exec) {
  const { step } = stepsOf(run)
  const open = new Map<string, number>()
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
  return open
}

/**
 * Read the selected PRs concurrently, then merge their pinned commits in the requested order.
 * A conflict leaves the last good tree as the next PR's starting point. No checkout or push.
 * A finite `maxPatch` selects disjoint changes, test-only sources first, and holds changes
 * that would make the combined patch too large or otherwise unsupported for review.
 */
export async function prepareBatch(
  [project, names, ...numbers]: string[] | [string, string[], ...string[]],
  run: Exec,
  minimum = 1,
  ci?: CiPipelines,
  maxPatch = Infinity,
) {
  const required = Array.isArray(names) ? names : names?.split(`,`).map((name) => name.trim())
  if (
    !RepositoryName.allows(project) || !required?.length || !required.every(Boolean) ||
    !numbers.length ||
    numbers.some((n) => typeof n !== `string` || !/^[1-9]\d{0,8}$/.test(n)) ||
    new Set(numbers).size !== numbers.length
  ) {
    throw new Error(`usage: engine:batch <project> <required-checks-csv> <pr-number>...`)
  }
  const repo = ownerRepo(project)
  const { git, base } = await batchCheckout(repo, run)
  const github = ghCli(run)
  const { step, attempt } = stepsOf(run)
  const held: { pr: number; reason: string }[] = []
  let ready: { pr: number; head: string }[] = []
  const included: typeof ready = []
  const read = (pr: number) => github.mergeView(`${repo}#${pr}`)
  for await (const [pr, result] of readRepos(numbers.map(Number), read)) {
    if (result.status === `rejected`) {
      held.push({ pr, reason: `could not read PR` })
      continue
    }
    const reason = await sourceHold(result.value, required, ci)
    if (reason) {
      held.push({ pr, reason })
      continue
    }
    const { comments, headRefOid: head } = result.value
    const base = await github.pullBase(`${repo}#${pr}`).catch(() => null)
    if (!base) held.push({ pr, reason: `could not read its base` })
    else if (gateOutdated(comments ?? [], head, base.changedAt)) {
      held.push({ pr, reason: `its base changed after its gate passed` })
    } else ready.push({ pr, head })
  }
  // A merge commit can also close an unselected PR, including one from a fork.
  const open = ready.length ? await openHeads(repo, run) : new Map<string, number>()
  if (ready.length) {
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
  const dir = checkoutOf(repo)
  const tests = new Set<number>()
  const files = new Map<number, Set<string>>()
  if (maxPatch !== Infinity) {
    const size = new Map<number, number>()
    for (const { pr, head } of ready) {
      const from = (await step(`finding the merge base of #${pr}`, git(`merge-base`, base, head)))
        .trim()
      // Count both sides of a rename, including a production file moved into tests.
      const paths = await attempt(
        `reading changed paths`,
        git(
          `diff`,
          `--name-only`,
          `-z`,
          `--no-renames`,
          `--ignore-submodules=none`,
          from,
          head,
          `--`,
        ),
      )
      if (!paths.success) throw new Error(`reading changed paths failed`)
      const names = paths.stdout
      const changed = names.endsWith(`\0`) && !names.includes(`�`)
        ? names.slice(0, -1).split(`\0`)
        : null
      if (!changed || changed.includes(``)) {
        held.push({ pr, reason: `unknown changed paths` })
        continue
      }
      if (
        changed.some((path) => LOCKFILE.test(path) || /(^|\/)migrations\/[^/]+\.sql$/.test(path))
      ) {
        held.push({ pr, reason: `migration or lockfile` })
        continue
      }
      // The design reader refuses nearly every such change, so no reader is paid to see one.
      if (
        changed.some((path) =>
          /\.(?:[jt]sx|vue|s?css)$/.test(path) &&
          !/\.(?:test|spec)\.|(?:^|\/)(?:tests?|e2e|testing|fixtures|docs)\//.test(path)
        )
      ) {
        held.push({ pr, reason: `visible change` })
        continue
      }
      size.set(pr, (await reviewPatch({ attempt }, dir, from, head)).length)
      files.set(pr, new Set(changed))
      if (
        changed.every((path) => path.startsWith(`tests/`) || /\.test\.[jt]sx?$/.test(path))
      ) tests.add(pr)
    }
    // Count each competing PR once, even when it touches several of the same files.
    const overlaps = new Map<number, number>()
    for (const [pr, paths] of files) {
      let count = 0
      for (const [other, names] of files) {
        if (pr !== other && !paths.isDisjointFrom(names)) count++
      }
      overlaps.set(pr, count)
    }
    ready = ready.filter(({ pr }) => size.has(pr)).sort((a, b) =>
      Number(tests.has(b.pr)) - Number(tests.has(a.pr)) ||
      overlaps.get(b.pr)! - overlaps.get(a.pr)! || size.get(a.pr)! - size.get(b.pr)!
    )
  }
  let tip = base
  const used = new Set<string>()
  for (const [index, { pr, head }] of ready.entries()) {
    // Only a complete test batch leaves the other sources for their individual turn.
    if (index === tests.size && included.length >= 2) break
    const paths = files.get(pr)
    if (paths && !paths.isDisjointFrom(used)) {
      held.push({ pr, reason: `overlapping paths` })
      continue
    }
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
    if (maxPatch !== Infinity) {
      const reason = reviewPatchHold(await reviewPatch({ attempt }, dir, base, tree), maxPatch)
      if (reason) {
        held.push({ pr, reason })
        continue
      }
    }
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
    for (const path of paths ?? []) used.add(path)
  }
  const branch = included.length >= minimum ? `batch/${tip}` : null
  if (branch) await step(`creating batch branch`, git(`branch`, `--no-track`, branch, tip))
  return { repo, required, base, branch, head: branch ? tip : null, included, held }
}
