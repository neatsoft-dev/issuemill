/**
 * The merge of the base branch into a gate-passed PR that GitHub calls `CONFLICTING`
 * (docs/engine-queue.md, "A conflicting PR"), ported from the old engine's `mergeBase` in
 * `src/merge-ready.ts`. In a scratch worktree (`scratch-tree.ts`) detached at the gate's head, it
 * merges `origin/<base>` with a merge commit, never a rebase. A clean merge is pushed as it is.
 * Three kinds of conflict are settled and committed: the root `deno.lock` takes the base branch's
 * lock and `deno install` settles it; a file on the base branch's generated list (`generated.ts`)
 * takes the base's side and the list's commands write it again; a `deno.json(c)` whose conflict is
 * only exact pins takes the higher version of each. Anything else pushes nothing and answers why,
 * for a lead run.
 *
 * The branch names, the file names git prints and the PR's fields come from GitHub and are
 * untrusted: both branch names pass `safeBranch` before any git command sees them, the head
 * branch's name never reaches the answer, and file names are JSON-quoted and cut (`quote`).
 *
 * @module
 */
import { join } from "@std/path"
import { type } from "arktype"
import { quote } from "./ci-flake.ts"
import { type Generated, GENERATED_PATH, isGenerated, parseGenerated } from "./generated.ts"
import { MANIFESTS, parseManifest, resolvePinConflict } from "./pin-bump.ts"
import { ISSUE_REF } from "./refs.ts"
import {
  boundedStep,
  inScratchTree,
  LOCK,
  pushHead,
  REGENERATE_MS,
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

/**
 * A merge's result: the pushed head, whether the lock alone conflicted and which files were
 * settled when more than the lock did, or why it stopped.
 */
export type MainMerge =
  | { kind: MainMerged.Pushed; head: string; lock: boolean; settled?: string[] }
  | { kind: MainMerged.Nothing }
  | { kind: MainMerged.Landed; commit: string }
  | { kind: MainMerged.Stopped; why: string }

/** Merges the base branch into a PR's branch and answers what happened. Never throws. */
export type MergeMain = (pull: MergeMainPull) => Promise<MainMerge>

/** The names in `-z` output of git, JSON-quoted and cut, at most {@link NAMES_MAX} of them. */
export function namesOf(names: readonly string[]): string {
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

/** How the conflicts other than the lock are settled. */
interface Plan {
  /** The conflicted files on the base branch's generated list. */
  generated: string[]
  /** Each conflicted manifest's settled text. */
  manifests: Map<string, string>
  /** The base branch's list, when it has a usable one. */
  list: Generated | null
}

/** The modes of the index entries of `path`, by their stage: 1 base, 2 ours, 3 theirs. */
async function stagesOf(steps: Steps, { git }: Tree, path: string): Promise<Map<string, string>> {
  const listed = await steps.step(
    `reading a conflicted file's mode`,
    git(`--literal-pathspecs`, `ls-files`, `-s`, `-z`, `--`, path),
  )
  return new Map(
    entriesOf(listed).map((entry) => {
      const [mode, , stage] = entry.slice(0, entry.indexOf(`\t`)).split(` `)
      return [stage, mode]
    }),
  )
}

/**
 * The generated files list of the base branch at `ref`, why it is unusable, or null when the
 * branch has none. Never the PR's: it would choose which of its own files to drop.
 */
async function generatedList(
  steps: Steps,
  { git }: Tree,
  ref: string,
  repo: string,
): Promise<Generated | string | null> {
  const entry = await steps.step(
    `looking for the generated files list`,
    git(`ls-tree`, `-z`, ref, `--`, GENERATED_PATH),
  )
  if (!entry) return null
  if (!REGULAR_MODES.includes(entry.slice(0, entry.indexOf(` `)))) {
    return `the generated files list in ${repo} is no regular file`
  }
  const text = await steps.step(
    `reading the generated files list`,
    git(`show`, `${ref}:${GENERATED_PATH}`),
  )
  return parseGenerated(text, repo)
}

/** The settled text of the conflicted manifest at `path`, or null when it takes a person. */
async function manifestText(
  ports: ScratchPorts,
  steps: Steps,
  tree: Tree,
  path: string,
): Promise<string | null> {
  // Checked first: reading or writing through a symlink would leave the worktree, and the checkout
  // below takes the PR's mode, which would undo a change of it on the base.
  const modes = new Set((await stagesOf(steps, tree, path)).values())
  if (modes.size !== 1 || !REGULAR_MODES.includes([...modes][0])) return null
  // It fails for a file one side deleted.
  const marked = await steps.attempt(
    `reading the conflict`,
    tree.git(`--literal-pathspecs`, `checkout`, `--conflict=diff3`, `--`, path),
  )
  if (!marked.success) return null
  const text = await ports.files.readText(join(tree.dir, path))
  return text === null ? null : resolvePinConflict(text)
}

/**
 * How to settle `conflicted`, decided before anything is written or run. Throws a
 * {@link StepStop} naming every conflicted file when one is neither the lock, a listed generated
 * file, nor a manifest whose conflict is only pins.
 */
async function planOf(
  ports: ScratchPorts,
  steps: Steps,
  tree: Tree,
  baseRef: string,
  repo: string,
  conflicted: readonly string[],
): Promise<Plan> {
  const found = await generatedList(steps, tree, baseRef, repo)
  const plan: Plan = {
    generated: [],
    manifests: new Map(),
    list: typeof found === `string` ? null : found,
  }
  let others = false
  for (const path of conflicted.filter((path) => path !== LOCK)) {
    if (plan.list && isGenerated(plan.list, path)) {
      plan.generated.push(path)
      continue
    }
    const text = MANIFESTS.includes(path.slice(path.lastIndexOf(`/`) + 1))
      ? await manifestText(ports, steps, tree, path)
      : null
    if (text === null) others = true
    else plan.manifests.set(path, text)
  }
  if (others) {
    const why = typeof found === `string` ? `; ${found}` : ``
    throw new StepStop(`these files conflict: ${namesOf(conflicted)}${why}`)
  }
  return plan
}

/** Stops when `path`, whose git mode is `mode`, is a symlink or a submodule. */
function refuseLink(mode: string, path: string): void {
  if (REGULAR_MODES.includes(mode)) return
  throw new StepStop(`${namesOf([path])} is no regular file`)
}

/** A root manifest whose `lock` setting names no path, so `deno` writes {@link LOCK} beside it. */
const LockInPlace = type({ "lock?": type(`boolean`).or({ "path?": `never` }) })

/**
 * Stops when a `deno` command run on the merged tree `staged` could write outside the worktree:
 * - through a symlink or submodule the PR added or changed, wherever it is, since `deno` also
 *   writes to folders such as `node_modules`;
 * - through one the base at `baseRef` holds itself, when it is one of `written`, the files and
 *   folders the commands write, or lies above or under one. The base's other links are trusted;
 * - to a lock that a root manifest puts elsewhere.
 */
async function refuseEscapes(
  ports: ScratchPorts,
  steps: Steps,
  { dir, git }: Tree,
  baseRef: string,
  staged: string,
  written: readonly string[],
): Promise<void> {
  // Without `--ignore-submodules=none` the PR's `.gitmodules` could hide a submodule.
  const compare = [`diff-tree`, `-r`, `-z`, `--raw`, `--ignore-submodules=none`, `--diff-filter=d`]
  const changed = await steps.step(`comparing with the base`, git(...compare, baseRef, staged))
  const fields = entriesOf(changed)
  // Two entries a change: `:<old mode> <new mode> <old id> <new id> <status>`, then its path.
  for (let i = 0; i < fields.length; i += 2) refuseLink(fields[i].split(` `)[1], fields[i + 1])
  const roots = written.map((path) => path.endsWith(`/`) ? path : `${path}/`)
  const index = await steps.step(`reading the index`, git(`ls-files`, `-s`, `-z`))
  for (const entry of entriesOf(index)) {
    const path = entry.slice(entry.indexOf(`\t`) + 1)
    if (roots.some((root) => root.startsWith(`${path}/`) || `${path}/`.startsWith(root))) {
      refuseLink(entry.slice(0, entry.indexOf(` `)), path)
    }
  }
  for (const name of MANIFESTS) {
    const text = await ports.files.readText(join(dir, name))
    if (text !== null && !LockInPlace.allows(parseManifest(text))) {
      throw new StepStop(`${namesOf([name])} may keep its lock outside ${LOCK}`)
    }
  }
}

/**
 * Settles every conflict as `plan` says and commits the merge: the base's lock and generated
 * files, the settled manifests, then `deno install` and the list's commands as needed. A change
 * anywhere else stops it, so the reviewed part of the PR is what the gate passed.
 */
async function settle(
  ports: ScratchPorts,
  steps: Steps,
  tree: Tree,
  base: string,
  baseRef: string,
  lockConflicted: boolean,
  { generated, manifests, list }: Plan,
): Promise<void> {
  const { step } = steps
  const { dir, git } = tree
  if (lockConflicted) {
    await step(`taking ${base}'s ${LOCK}`, git(`checkout`, `--theirs`, `--`, LOCK))
  }
  for (const path of generated) {
    const stages = await stagesOf(steps, tree, path)
    if (!stages.has(`2`) || !stages.has(`3`)) {
      throw new StepStop(`${namesOf([path])} was deleted on one side`)
    }
  }
  if (generated.length) {
    await step(
      `taking ${base}'s generated files`,
      git(`--literal-pathspecs`, `checkout`, `--theirs`, `--`, ...generated),
    )
  }
  for (const [path, text] of manifests) await ports.files.writeText(join(dir, path), text)
  const taken = [...(lockConflicted ? [LOCK] : []), ...generated, ...manifests.keys()]
  await step(`staging the settled files`, git(`--literal-pathspecs`, `add`, `--`, ...taken))
  const staged = (await step(`recording the merge`, git(`write-tree`))).trim()
  const relock = lockConflicted || manifests.size > 0
  const commands = generated.length || manifests.size ? list?.run ?? [] : []
  const listed = commands.length ? list!.files : []
  await refuseEscapes(ports, steps, tree, baseRef, staged, [LOCK, ...listed])
  if (relock) await settleLock(ports, steps, dir)
  for (const argv of commands) {
    const name = `running ${namesOf([argv.join(` `)])}`
    await boundedStep(steps, name, argv, REGENERATE_MS, dir)
  }
  // A command can stage what it wrote: put the index back, so everything it changed shows.
  await step(`resetting the index`, git(`read-tree`, `-m`, staged))
  const changed = entriesOf(await step(`listing changes`, git(`diff`, `--name-only`, `-z`)))
  const added = entriesOf(
    await step(`listing new files`, git(`ls-files`, `--others`, `--exclude-standard`, `-z`)),
  )
  const written = [...changed, ...added]
  const allowed = (path: string) =>
    (relock && path === LOCK) || (commands.length > 0 && isGenerated(list!, path))
  const rest = written.filter((path) => !allowed(path))
  if (rest.length > 0) {
    const who = commands.length
      ? `the generators changed files the list does not name`
      : `deno install changed more than ${LOCK}`
    throw new StepStop(`${who}: ${namesOf(rest)}`)
  }
  if (written.length) {
    await step(`staging what was written`, git(`--literal-pathspecs`, `add`, `--`, ...written))
    // A command can leave a link where a file was; pushed, it would redirect later writes.
    const index = git(`--literal-pathspecs`, `ls-files`, `-s`, `-z`, `--`, ...written)
    for (const entry of entriesOf(await step(`reading what was written`, index))) {
      refuseLink(entry.slice(0, entry.indexOf(` `)), entry.slice(entry.indexOf(`\t`) + 1))
    }
  }
  await step(`committing the merge`, git(`commit`, `--no-edit`))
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
    const { git } = tree
    // `--no-ff`: a merge commit even when the base could fast-forward, never the base's commits
    // pushed as the branch.
    const message = `Merge ${base} into ${pull.branch}`
    const merged = await steps.attempt(
      `merging ${base}`,
      git(`merge`, `--no-ff`, `--no-edit`, `-m`, message, baseRef),
    )
    let lock = false
    let settled: string[] | undefined
    if (!merged.success) {
      const conflicted = entriesOf(
        await step(`listing the conflicts`, git(`diff`, `--name-only`, `--diff-filter=U`, `-z`)),
      )
      if (conflicted.length === 0) {
        const tail = tailOf(merged).replaceAll(pull.branch, `<branch>`)
        throw new StepStop(`the merge of ${base} failed: ${tail}`)
      }
      lock = conflicted.length === 1 && conflicted[0] === LOCK
      let plan: Plan = { generated: [], manifests: new Map(), list: null }
      if (!lock) {
        if (pull.confirmLanding) {
          const commit = await landingCommit(steps, tree, baseRef, pull.head, true).catch(() =>
            null
          )
          if (commit && await pull.confirmLanding(commit).catch(() => false)) {
            return { kind: MainMerged.Landed, commit }
          }
        }
        plan = await planOf(ports, steps, tree, baseRef, repo, conflicted)
        settled = conflicted
      }
      await settle(ports, steps, tree, base, baseRef, conflicted.includes(LOCK), plan)
    }
    const head = (await step(`reading the merge`, git(`rev-parse`, `HEAD`))).trim()
    if (!SHA.test(head)) throw new StepStop(`the merge commit could not be read`)
    // A conflicting merge was checked above: a settled tree equal to the base's proves no landing.
    if (pull.confirmLanding && merged.success) {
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
    return { kind: MainMerged.Pushed, head, lock, ...(settled ? { settled } : {}) }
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
