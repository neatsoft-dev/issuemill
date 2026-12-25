/** Git and GitHub operations for independently reviewed queue batches. */
import { RepositoryName } from "@domain/engine"
import { install, isOwnRef, ownerRepo } from "@server/engine-settings/install.ts"
import {
  batchCheckout,
  batchChecks,
  MAX_REVIEW_PATCH,
  openHeads,
  ownerHeld,
  prepareBatch,
  sourceHold,
} from "./batch.ts"
import type { CiPipelines } from "./ci-flake.ts"
import { gatePassedHead } from "./gate-sweep.ts"
import { checkState, type Exec, ghCli, type MergeView, readRepos, RED_CHECK } from "./github.ts"
import { mergeChecks } from "./merge-green.ts"
import { inScratchTree, pushRef, type ScratchPorts, stepsOf } from "./scratch-tree.ts"

export interface BatchPlan {
  repo: string
  base: string
  head: string
  branch: string
  included: { pr: number; head: string }[]
}

const title = `[Batch] Merge reviewed pull requests`
const body = ({ base, head, included }: BatchPlan) =>
  `<!-- agent -->\nIndependent review passed on ${base}..${head}.\n\n` +
  included.map((row) => `- #${row.pr} at ${row.head}`).join(`\n`)

function ours(plan: BatchPlan, view: MergeView) {
  return view.author?.login === install().owner && !view.isCrossRepository &&
    view.headRefName === plan.branch && view.headRefOid === plan.head &&
    view.baseRefName === `main` && view.title === title && view.body === body(plan)
}

/** GitHub answered, and its answer does not show the batch merged on main. Not an outage. */
export class MergeUnconfirmed extends Error {}

/** Never take a refspec or remote path directly from persisted state. */
function verify(plan: BatchPlan) {
  if (
    !isOwnRef(plan.repo) || /[#@]/.test(plan.repo) || plan.branch !== `batch/${plan.head}` ||
    !/^[0-9a-f]{40}$/.test(plan.head) || !/^[0-9a-f]{40}$/.test(plan.base) ||
    plan.included.length < 2
  ) throw new Error(`Invalid batch manifest`)
}

/** Publication resumes after either the push or PR creation. Only the reviewed head can land. */
export function batchGit(exec: Exec, scratch: ScratchPorts, ci: CiPipelines) {
  const run: Exec = (argv, opts) => argv[0] === `gh` ? exec(argv, opts) : scratch.run(argv, opts)
  const github = ghCli(run)
  const { step } = stepsOf(run)
  const supported = async (repo: string) =>
    (await step(`checking merge policy`, [
      `gh`,
      `api`,
      `repos/${repo}`,
      `--jq`,
      `.allow_merge_commit`,
    ])).trim() === `true`

  /** Run repository hooks against the reviewed tree with only the scratch environment. */
  async function push(plan: BatchPlan, origin: string, remove: boolean) {
    const { repo, base, head, branch } = plan
    const ref = `refs/heads/${branch}`
    const steps = stepsOf(scratch.run)
    await inScratchTree(scratch, steps, {
      repo,
      at: head,
      refs: [],
      fetch: [
        `--no-write-fetch-head`,
        `--no-tags`,
        `--no-prune`,
        `--no-recurse-submodules`,
        `--refmap=`,
        base,
      ],
      fetchStep: `fetching batch base`,
    }, (tree) =>
      pushRef(
        scratch,
        steps,
        tree,
        `${remove ? `` : head}:${ref}`,
        remove ? `deleting remote batch` : `pushing reviewed batch`,
        { origin, lease: `${ref}:${remove ? head : ``}` },
      ))
  }

  async function existing(plan: BatchPlan) {
    const pulls = await github.pullsOnBranch(plan.repo, plan.branch)
    if (pulls.length > 1 || (pulls.length && pulls[0].headRefOid !== plan.head)) {
      throw new Error(`Unexpected PR on batch branch`)
    }
    return pulls[0]?.number ?? null
  }

  async function confirmMerge(plan: BatchPlan, view: MergeView) {
    if (
      !ours(plan, view) || view.state !== `MERGED` ||
      !await github.tagContains(plan.repo, `main`, plan.head)
    ) {
      throw new MergeUnconfirmed(`Batch merge not confirmed on main`)
    }
  }

  async function status(
    plan: BatchPlan,
    pr: number,
    required: string[],
  ): Promise<`pending` | `green` | `failed` | `merged` | `held`> {
    verify(plan)
    const view = await github.mergeView(`${plan.repo}#${pr}`)
    if (view.state === `OPEN` && ownerHeld(view)) return `held`
    if (!ours(plan, view)) return `failed`
    if (view.state === `MERGED`) {
      await confirmMerge(plan, view)
      return `merged`
    }
    const checks = await mergeChecks(view, ci)
    if (
      view.state !== `OPEN` || view.isDraft || !view.comments || view.comments.length >= 100 ||
      gatePassedHead(view.comments) !== plan.head || view.mergeable === `CONFLICTING` ||
      [`BEHIND`, `DIRTY`].includes(view.mergeStateStatus) ||
      checks.some((c) => RED_CHECK.includes(checkState(c)))
    ) return `failed`
    if (
      view.mergeable !== `MERGEABLE` || ![`CLEAN`, `UNSTABLE`].includes(view.mergeStateStatus) ||
      batchChecks(view, required, checks)
    ) return `pending`
    return `green`
  }

  return {
    async plan(project: string, required: string[], numbers: number[]): Promise<BatchPlan | null> {
      if (
        !RepositoryName.allows(project) || numbers.length < 2 || !required.length ||
        !await supported(ownerRepo(project))
      ) return null
      const { repo, base, head, branch, included } = await prepareBatch(
        [project, required, ...numbers.map(String)],
        run,
        2,
        ci,
        MAX_REVIEW_PATCH,
      )
      return head && branch ? { repo, base, head, branch, included } : null
    },

    async valid(plan: BatchPlan, required: string[], pr?: number | null): Promise<boolean> {
      verify(plan)
      const { repo, head, included } = plan
      const { git, base } = await batchCheckout(repo, run)
      if (base !== plan.base || !await supported(repo)) return false
      const read = (row: BatchPlan[`included`][number]) => github.mergeView(`${repo}#${row.pr}`)
      for await (const [row, result] of readRepos(included, read)) {
        if (result.status === `rejected`) throw result.reason
        if (result.value.headRefOid !== row.head || await sourceHold(result.value, required, ci)) {
          return false
        }
      }
      const open = await openHeads(repo, run)
      if (open.has(head)) {
        const batch = pr ?? await existing(plan)
        if (!batch || open.get(head) !== batch) return false
        open.delete(head)
      }
      const commits = new Set(
        (await step(
          `checking batch ancestry`,
          git(`rev-list`, `${base}..${head}`),
        )).trim().split(`\n`),
      )
      for (const row of included) {
        if (open.get(row.head) !== row.pr || !commits.has(row.head)) return false
        open.delete(row.head)
      }
      return ![...open.keys()].some((oid) => commits.has(oid))
    },

    async publish(plan: BatchPlan): Promise<number> {
      verify(plan)
      const { repo, branch, head } = plan
      const { git, base, origin } = await batchCheckout(repo, run)
      if (base !== plan.base) throw new Error(`Batch base moved`)
      const ref = `refs/heads/${branch}`
      const remote = (await step(`checking batch branch`, git(`ls-remote`, origin, ref))).trim()
      const previous = await existing(plan)
      if (!remote && !previous) await push(plan, origin, false)
      else if (remote !== `${head}\t${ref}`) throw new Error(`Batch branch moved`)
      const number = previous ??
        Number((await github.createPull(repo, `main`, branch, title, body(plan))).split(`#`)[1])
      const pull = `${repo}#${number}`
      const view = await github.mergeView(pull)
      if (!ours(plan, view) || view.state !== `OPEN`) throw new Error(`Unexpected batch PR`)
      if (ownerHeld(view)) return number
      if (view.isDraft || !view.comments || view.comments.length >= 100) {
        throw new Error(`Unexpected batch PR`)
      }
      if (gatePassedHead(view.comments) !== head) {
        if (view.comments.some((comment) => comment.author?.login === install().owner)) {
          throw new Error(`Batch review changed`)
        }
        await github.commentPull(
          pull,
          `<!-- agent -->\nReviewer gate passed on ${head}.\n<!-- gate-passed ${head} -->`,
        )
      }
      return number
    },

    status,

    async merge(plan: BatchPlan, pr: number, required: string[]): Promise<void> {
      verify(plan)
      const { canonical: repo, base } = await batchCheckout(plan.repo, run)
      if (base !== plan.base) throw new Error(`Batch base moved`)
      if (await status(plan, pr, required) !== `green`) throw new Error(`Batch is not green`)
      const merged = await step(`merging reviewed batch`, [
        `gh`,
        `api`,
        `-X`,
        `PUT`,
        `repos/${repo}/pulls/${pr}/merge`,
        `-f`,
        `merge_method=merge`,
        `-f`,
        `sha=${plan.head}`,
        `--jq`,
        `.merged`,
      ])
      if (merged.trim() !== `true`) throw new Error(`Batch merge not confirmed`)
      await confirmMerge(plan, await github.mergeView(`${plan.repo}#${pr}`))
    },

    async cleanup(plan: BatchPlan, pr: number | null): Promise<void> {
      verify(plan)
      const { branch, head, repo } = plan
      const { git, origin } = await batchCheckout(repo, run)
      const number = pr ?? await existing(plan)
      if (number) {
        const pull = `${repo}#${number}`
        const view = await github.mergeView(pull)
        if (!ours(plan, view)) return
        if (view.state === `OPEN`) {
          if (ownerHeld(view)) return
          await github.closePull(
            pull,
            `<!-- agent -->\nRetiring the batch. Source PRs are unchanged.`,
          )
        }
      }
      const ref = `refs/heads/${branch}`
      const remote = await step(`checking batch branch`, git(`ls-remote`, origin, ref))
      if (remote.trim() === `${head}\t${ref}`) {
        await push(plan, origin, true)
      }
      const local = await step(
        `checking local batch`,
        git(`for-each-ref`, `--format=%(objectname) %(worktreepath)`, ref),
      )
      if (local.trim() === head) {
        await step(`deleting local batch`, git(`update-ref`, `--no-deref`, `-d`, ref, head))
      }
    },
  }
}
