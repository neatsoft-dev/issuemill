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
  type Steps,
  stepsOf,
  StepStop,
  TAIL_CHARS,
  tailOf,
  type Tree,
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
  /**
   * Check a conflicting PR for work already on the default branch. Answers whether `commit`, the
   * one the work landed in, is a landing to close for; a throw counts as no. Only a true answer
   * makes the merge answer {@link MainMerged.Landed}, else it goes on as if not asked.
   */
  confirmLanding?: (commit: string) => Promise<boolean>
}

/** What a merge of the base branch came to. */
export enum MainMerged {
  /** The merge commit was pushed to the PR's branch. */
  Pushed = 1,
  /** The base branch is in the head already: nothing to push. */
  Nothing,
  /** A step stopped it, and nothing was pushed. */
  Stopped,
  /** The base already contains the PR changes, with a candidate landing commit. */
  Landed,
}

/** A merge's result: the pushed head and whether the lock conflicted, or why it stopped. */
export type MainMerge =
  | { kind: MainMerged.Pushed; head: string; lock: boolean }
  | { kind: MainMerged.Nothing }
  | { kind: MainMerged.Landed; commit: string }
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

/**
 * A squash can replace adjacent lines in one hunk, which git calls a conflict. Compare every
 * changed path with the same merge base. Require identical blobs except for regular text edits
 * where Git aligns the same replacements to the same lines of the merge base.
 */
async function conflictProof(steps: Steps, { git }: Tree, base: string, head: string) {
  const fork = (await steps.step(`finding the fork`, git(`merge-base`, `--all`, head, base))).trim()
  if (!SHA.test(fork)) throw new StepStop(`no unique merge base`)
  const changes = async (ref: string) => {
    const raw = await steps.step(
      `reading changed paths`,
      git(
        `diff`,
        `--ignore-submodules=none`,
        `--no-renames`,
        `--raw`,
        `--no-abbrev`,
        `-z`,
        fork,
        ref,
      ),
    )
    if (raw.includes(`\uFFFD`)) throw new StepStop(`undecodable path`)
    const fields = entriesOf(raw)
    const paths = new Map<string, string[]>()
    for (let i = 0; i < fields.length; i += 2) {
      paths.set(fields[i + 1], fields[i].slice(1).split(` `))
    }
    return paths
  }
  const blobs = new Map<string, string[]>()
  const lines = async (oid: string) => {
    const cached = blobs.get(oid)
    if (cached) return cached
    const size = Number(await steps.step(`reading blob size`, git(`cat-file`, `-s`, oid)))
    if (size > 1_000_000) throw new StepStop(`large blob`)
    const text = await steps.step(`reading blob`, git(`cat-file`, `blob`, oid))
    if (/[\0\uFFFD]/.test(text) || new TextEncoder().encode(text).length !== size) {
      throw new StepStop(`not plain text`)
    }
    const result = text.split(`\n`)
    blobs.set(oid, result)
    return result
  }
  // Split equal-length hunks into replacements keyed by base line. This allows an adjacent
  // edit in the squash, but never pairs a deletion in one hunk with an insertion in another.
  const hunk = /(?:^|\n)@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/g
  const aligned = new Map<string, Map<number, string>>()
  const replacements = async (before: string, after: string) => {
    const key = `${before}:${after}`
    const cached = aligned.get(key)
    if (cached) return cached
    const original = await lines(before)
    const changed = await lines(after)
    if (original.length !== changed.length) throw new StepStop(`line count changed`)
    const diff = await steps.step(
      `aligning replacements`,
      git(
        `diff`,
        `--no-ext-diff`,
        `--no-textconv`,
        `--no-color`,
        `--inter-hunk-context=0`,
        `-U0`,
        before,
        after,
      ),
    )
    const edits = new Map<number, string>()
    for (const [, start, removed = `1`, target, added = `1`] of diff.matchAll(hunk)) {
      if (start !== target || removed !== added) throw new StepStop(`unaligned edit`)
      const first = Number(start) - 1
      for (let i = first; i < first + Number(removed); i++) {
        edits.set(i, changed[i])
      }
    }
    if (!edits.size) throw new StepStop(`no replacements`)
    aligned.set(key, edits)
    return edits
  }
  const wanted = await changes(head)
  return async (commit: string) => {
    const actual = await changes(commit)
    for (const [path, [oldMode, mode, before, after]] of wanted) {
      const found = actual.get(path)
      if (!found || found[1] !== mode) return false
      if (found[3] === after) continue
      if (mode !== oldMode || !REGULAR_MODES.includes(mode)) return false
      const pr = await replacements(before, after)
      const main = await replacements(before, found[3])
      for (const [line, replacement] of pr) {
        if (main.get(line) !== replacement) return false
      }
    }
    return wanted.size > 0
  }
}

/** Find the start of the uninterrupted run of base commits containing the whole PR. */
async function landingCommit(
  steps: Steps,
  tree: Tree,
  base: string,
  head: string,
  conflict = false,
) {
  const { git } = tree
  const contains = conflict ? await conflictProof(steps, tree, base, head) : null
  const history = await steps.step(
    `reading base history`,
    git(`log`, `--first-parent`, `-51`, `--format=%H %T`, base),
  )
  let landing: string | null = null
  for (const line of history.trim().split(`\n`)) {
    const [commit, hash] = line.split(` `)
    if (contains) {
      if (!await contains(commit)) return landing
    } else if (landing) {
      const result = await steps.attempt(
        `checking the previous tree`,
        git(`merge-tree`, `--write-tree`, head, commit),
      )
      if (!result.success && result.code !== 1) return null
      if (!result.success || result.stdout.trim() !== hash) return landing
    }
    landing = commit
  }
  return null
}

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
        if (pull.confirmLanding) {
          const commit = await landingCommit(steps, tree, baseRef, pull.head, true).catch(() =>
            null
          )
          if (commit && await pull.confirmLanding(commit).catch(() => false)) {
            return { kind: MainMerged.Landed, commit }
          }
        }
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
    if (pull.confirmLanding && !lock) {
      const trees = await step(
        `comparing trees`,
        git(`rev-parse`, `HEAD^{tree}`, `${baseRef}^{tree}`),
      ).catch(() => ``)
      const [mergedTree, baseTree] = trees.trim().split(`\n`)
      if (SHA.test(mergedTree) && mergedTree === baseTree) {
        const commit = await landingCommit(steps, tree, baseRef, pull.head).catch(() => null)
        if (commit && await pull.confirmLanding(commit).catch(() => false)) {
          return { kind: MainMerged.Landed, commit }
        }
      }
    }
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
