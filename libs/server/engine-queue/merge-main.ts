/**
 * The merge of the base branch into a gate-passed PR that GitHub calls `CONFLICTING`
 * (docs/engine-queue.md, "A conflicting PR"), ported from the old engine's `mergeBase` in
 * `src/merge-ready.ts`. In a scratch worktree (`scratch-tree.ts`) detached at the gate's head, it
 * merges `origin/<base>` with a merge commit, never a rebase. A clean merge is pushed as it is; a
 * conflict in the root `deno.lock` alone takes the base branch's lock, runs `deno install` until
 * it settles, and commits the merge. Anything else pushes nothing and answers why, for a lead run.
 *
 * The branch names, the file names git prints and the PR's fields come from GitHub and are
 * untrusted: both branch names pass `safeBranch` before any git command sees them, the head
 * branch's name never reaches the answer, and file names are JSON-quoted and cut (`quote`).
 *
 * @module
 */
import { quote } from "./ci-flake.ts"
import { ISSUE_REF } from "./refs.ts"
import {
  inScratchTree,
  LOCK,
  pushHead,
  REGULAR_MODES,
  safeBranch,
  type ScratchPorts,
  settleLock,
  stepsOf,
  StepStop,
  TAIL_CHARS,
  tailOf,
} from "./scratch-tree.ts"

/** A full commit id. */
const SHA = /^[0-9a-f]{40}$/
/** The most file names an answer lists. */
const NAMES_MAX = 10
/** The longest file name an answer quotes. */
const NAME_CHARS = 120

/** The PR to merge its base into, as merge on green read it fresh. */
export interface MergeMainPull {
  /** `owner/repo#n`. */
  pr: string
  /** The head the gate passed on, a full commit id. */
  head: string
  /** The base branch's name. */
  base: string
  /** The head branch's name. */
  branch: string
  /** Whether its head branch lives in another repository. */
  fork: boolean
}

/** What a merge of the base branch came to. */
export enum MainMerged {
  /** The merge commit was pushed to the PR's branch. */
  Pushed = 1,
  /** The base branch is in the head already: nothing to push. */
  Nothing,
  /** A step stopped it, and nothing was pushed. */
  Stopped,
}

/** A merge's result: the pushed head and whether the lock conflicted, or why it stopped. */
export type MainMerge =
  | { kind: MainMerged.Pushed; head: string; lock: boolean }
  | { kind: MainMerged.Nothing }
  | { kind: MainMerged.Stopped; why: string }

/** Merges the base branch into a PR's branch and answers what happened. Never throws. */
export type MergeMain = (pull: MergeMainPull) => Promise<MainMerge>

/** The names in `-z` output of git, JSON-quoted and cut, at most {@link NAMES_MAX} of them. */
function namesOf(names: readonly string[]): string {
  const more = names.length > NAMES_MAX ? ` and ${names.length - NAMES_MAX} more` : ``
  return names.slice(0, NAMES_MAX).map((name) => quote(name, NAME_CHARS)).join(`, `) + more
}

/** The entries of git's `-z` output. */
const entriesOf = (out: string) => out.split(`\0`).filter(Boolean)

/** The one merge {@link mergeMainer} makes, in steps; a failed step throws a {@link StepStop}. */
async function merge(ports: ScratchPorts, pull: MergeMainPull): Promise<MainMerge> {
  const steps = stepsOf(ports.run)
  const { step } = steps
  const [, repo, number] = ISSUE_REF.exec(pull.pr) ?? []
  if (!repo || repo.split(`/`).some((part) => /^\.+$/.test(part))) {
    throw new StepStop(`${pull.pr.slice(0, 120)} is no owner/repo#n`)
  }
  if (pull.fork) {
    throw new StepStop(`its head branch lives in a fork, which the engine never pushes`)
  }
  if (!SHA.test(pull.head)) throw new StepStop(`its head is no full commit id`)
  steps.hide(pull.branch)
  // The names stay out of the answer: it reaches the lead's brief.
  const unsafe = [`main`, `master`, pull.base].includes(pull.branch)
  if (!safeBranch(pull.branch) || !safeBranch(pull.base) || unsafe) {
    throw new StepStop(`its head or base branch is one the engine does not merge or push to`)
  }
  const base = `origin/${pull.base}`
  // Refs of its own: a fetch into FETCH_HEAD could race another fetch in the shared checkout.
  const headRef = `refs/ringmaster-next/merge-head/${number}`
  const baseRef = `refs/ringmaster-next/merge-base/${number}`
  const spec = {
    repo,
    fetch: [`+refs/heads/${pull.branch}:${headRef}`, `+refs/heads/${pull.base}:${baseRef}`],
    refs: [headRef, baseRef],
    // The gate's head, not the branch's tip: a branch that moved since refuses the push.
    at: pull.head,
    fetchStep: `fetching the branches`,
  }
  return await inScratchTree(ports, steps, spec, async (tree) => {
    const { dir, git } = tree
    // `--no-ff`: a merge commit even when the base could fast-forward, never the base's commits
    // pushed as the branch.
    const message = `Merge ${base} into ${pull.branch}`
    const merged = await steps.attempt(
      `merging ${base}`,
      git(`merge`, `--no-ff`, `--no-edit`, `-m`, message, baseRef),
    )
    let lock = false
    if (!merged.success) {
      const conflicted = entriesOf(
        await step(`listing the conflicts`, git(`diff`, `--name-only`, `--diff-filter=U`, `-z`)),
      )
      if (conflicted.length === 0) {
        const tail = tailOf(merged).replaceAll(pull.branch, `<branch>`)
        throw new StepStop(`the merge of ${base} failed: ${tail}`)
      }
      if (conflicted.length > 1 || conflicted[0] !== LOCK) {
        throw new StepStop(`these files conflict: ${namesOf(conflicted)}`)
      }
      await step(`taking ${base}'s ${LOCK}`, git(`checkout`, `--theirs`, `--`, LOCK))
      // A lock that is no regular file could lead `deno install`'s write outside the worktree.
      const modes = entriesOf(
        await step(`reading the lock's mode`, git(`ls-files`, `-s`, `-z`, `--`, LOCK)),
      )
        .map((entry) => entry.slice(0, entry.indexOf(` `)))
      if (modes.some((mode) => !REGULAR_MODES.includes(mode))) {
        throw new StepStop(`${base}'s ${LOCK} is no regular file`)
      }
      await settleLock(ports, steps, dir)
      await step(`staging the lock`, git(`add`, `--`, LOCK))
      const changed = entriesOf(await step(`listing changes`, git(`diff`, `--name-only`, `-z`)))
      const added = entriesOf(
        await step(`listing new files`, git(`ls-files`, `--others`, `--exclude-standard`, `-z`)),
      )
      if (changed.length + added.length > 0) {
        throw new StepStop(
          `deno install changed more than ${LOCK}: ${namesOf([...changed, ...added])}`,
        )
      }
      await step(`committing the merge`, git(`commit`, `--no-edit`))
      lock = true
    }
    const head = (await step(`reading the merge`, git(`rev-parse`, `HEAD`))).trim()
    if (!SHA.test(head)) throw new StepStop(`the merge commit could not be read`)
    // A branch that already holds the base: pushing nothing would only hold the same head again.
    if (head === pull.head) return { kind: MainMerged.Nothing }
    await pushHead(ports, steps, tree, pull.branch, `pushing the merge`)
    return { kind: MainMerged.Pushed, head, lock }
  })
}

/**
 * This host's merge of the base branch into a conflicting PR, through `ports`. The push is never
 * forced and keeps the repository's hooks; a stop at any step, the push included, answers that
 * step, with every `<!--` broken up so it cannot pose as a gate marker.
 */
export function mergeMainer(ports: ScratchPorts): MergeMain {
  return async (pull) => {
    try {
      return await merge(ports, pull)
    } catch (error) {
      const why = error instanceof StepStop ? error.message : String(error).slice(-TAIL_CHARS)
      return { kind: MainMerged.Stopped, why: why.replaceAll(`<!--`, `<! --`) }
    }
  }
}
