/**
 * The merge of the base branch into a gate-passed PR that GitHub calls `CONFLICTING`
 * (docs/queue-conflicts.md, "A conflicting PR"), ported from the old engine's `mergeBase` in
 * `src/merge-ready.ts`. In a scratch worktree (`scratch-tree.ts`) detached at the gate's head, it
 * merges `origin/<base>` with a merge commit, never a rebase. A clean merge is pushed as it is.
 * Three kinds of conflict are settled and committed: the root `deno.lock` or `bun.lock` takes the
 * base branch's lock and `deno install` or `bun install` settles it; a file on the base branch's
 * generated list (`generated.ts`) takes the base's side and the list's commands (`deno` or
 * `bun run`, after `bun install`) write it again; a `deno.json(c)` whose conflict is only exact
 * pins takes the higher version of each. Anything else pushes nothing and answers why, for a lead
 * run. A merge that conflicts with what landed on the base meanwhile is not pushed either: it
 * answers {@link MainMerged.Stale}, for a later try.
 *
 * The branch names, the file names git prints and the PR's fields come from GitHub and are
 * untrusted: both branch names pass `safeBranch` before any git command sees them, the head
 * branch's name never reaches the answer, and file names are JSON-quoted and cut (`quote`).
 *
 * @module
 */
import { delay } from "@std/async"
import { join } from "@std/path"
import { entriesOf, MANIFESTS, namesOf, refuseEscapes, refuseLink } from "./escapes.ts"
import { type Generated, GENERATED_PATH, isGenerated, parseGenerated } from "./generated.ts"
import { resolvePinConflict } from "./pin-bump.ts"
import { ISSUE_REF } from "./refs.ts"
import {
  boundedStep,
  BUN_LOCK,
  inScratchTree,
  installBunFrozen,
  LOCK,
  LOCKS,
  type PrPushPorts,
  pushPrHead,
  REGENERATE_MS,
  REGULAR_MODES,
  safeBranch,
  type ScratchPorts,
  settleBunLock,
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
/** Whether `path` is one of the root lockfiles the engine settles in code. */
const isLock = (path: string) => (LOCKS as readonly string[]).includes(path)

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
  /** The base moved on meanwhile in a file the pull request changes: nothing was pushed. */
  Stale,
}

/**
 * A merge's result: the pushed head, whether the lock alone conflicted and which files were
 * settled when more than the lock did, or why it stopped.
 */
export type MainMerge =
  | { kind: MainMerged.Pushed; head: string; lock: boolean; locks?: string[]; settled?: string[] }
  | { kind: MainMerged.Nothing }
  | { kind: MainMerged.Landed; commit: string }
  | { kind: MainMerged.Stale }
  | { kind: MainMerged.Stopped; why: string }

/** Merges the base branch into a PR's branch and answers what happened. Never throws. */
export type MergeMain = (pull: MergeMainPull) => Promise<MainMerge>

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
  for (const path of conflicted.filter((path) => !isLock(path))) {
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
  conflictedLocks: readonly string[],
  { generated, manifests, list }: Plan,
): Promise<string[]> {
  const { step } = steps
  const { dir, git } = tree
  const denoLockConflicted = conflictedLocks.includes(LOCK)
  const bunLockConflicted = conflictedLocks.includes(BUN_LOCK)
  for (const lockFile of conflictedLocks) {
    await step(`taking ${base}'s ${lockFile}`, git(`checkout`, `--theirs`, `--`, lockFile))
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
  const taken = [...conflictedLocks, ...generated, ...manifests.keys()]
  await step(`staging the settled files`, git(`--literal-pathspecs`, `add`, `--`, ...taken))
  const staged = (await step(`recording the merge`, git(`write-tree`))).trim()
  const relockDeno = denoLockConflicted || manifests.size > 0
  const relockBun = bunLockConflicted
  const commands = generated.length || manifests.size ? list?.run ?? [] : []
  const listed = commands.length ? list!.files : []
  const needsBunPackages = commands.some((argv) => argv[0] === `bun`)
  const guarded = [
    ...(relockDeno || !relockBun || commands.some((argv) => argv[0] === `deno`) ? [LOCK] : []),
    ...(relockBun || needsBunPackages ? [BUN_LOCK] : []),
    ...(needsBunPackages ? [`node_modules`] : []),
    ...listed,
  ]
  await refuseEscapes(ports, steps, tree, baseRef, staged, guarded)
  if (relockDeno) await settleLock(ports, steps, dir)
  if (relockBun) await settleBunLock(ports, steps, dir)
  if (needsBunPackages) await installBunFrozen(steps, dir)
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
    (relockDeno && path === LOCK) ||
    (relockBun && path === BUN_LOCK) ||
    (commands.length > 0 && isGenerated(list!, path))
  const rest = written.filter((path) => !allowed(path))
  if (rest.length > 0) {
    const who = commands.length
      ? `the generators changed files the list does not name`
      : relockDeno && relockBun
      ? `deno install and bun install changed more than ${LOCK} and ${BUN_LOCK}`
      : relockBun
      ? `bun install changed more than ${BUN_LOCK}`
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
  return [...(relockDeno ? [LOCK] : []), ...(relockBun ? [BUN_LOCK] : [])]
}

/** The one merge {@link mergeMainer} makes, in steps; a failed step throws a {@link StepStop}. */
async function merge(ports: PrPushPorts, pull: MergeMainPull): Promise<MainMerge> {
  // Both fetches share their step's deadline across attempts. Never replay a push or a hook.
  const steps = stepsOf(async (argv, options) => {
    let result = await ports.run(argv, options)
    if (argv[0] === `git` && argv[1] === `-C` && argv[3] === `fetch`) {
      for (let retry = 0; !result.success && retry < 2; retry++) {
        await delay(250, { signal: options.signal })
        options.signal.throwIfAborted()
        result = await ports.run(argv, options)
      }
    }
    return result
  })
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
    let locks: string[] | undefined
    let settled: string[] | undefined
    if (!merged.success) {
      const conflicted = entriesOf(
        await step(`listing the conflicts`, git(`diff`, `--name-only`, `--diff-filter=U`, `-z`)),
      )
      if (conflicted.length === 0) {
        const tail = tailOf(merged, [pull.branch])
        throw new StepStop(`the merge of ${base} failed: ${tail}`)
      }
      const conflictedLocks = conflicted.filter(isLock)
      lock = conflicted.length > 0 && conflicted.every(isLock)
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
      const settledLocks = await settle(ports, steps, tree, base, baseRef, conflictedLocks, plan)
      if (settledLocks.includes(BUN_LOCK)) locks = settledLocks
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
    // Other pull requests merge while this runs. When one changed a file this one changes too, the
    // merge is of no use: its CI run would test a stale file. So is one that would conflict again,
    // as when one side has a file where the other has a folder. A failed look counts as stale too.
    // Main can still move while the push runs. The check before the merge
    // ({@link GitHub.overlaps}) then sends the pull request here again.
    const stale = async () => {
      const base = (await step(`reading the merged base`, git(`rev-parse`, baseRef))).trim()
      await step(
        `fetching the base again`,
        git(`fetch`, `--refmap=`, `origin`, `+refs/heads/${pull.base}:${baseRef}`),
      )
      const since = async (ref: string) =>
        entriesOf(
          await step(
            `listing the changed files`,
            git(`diff`, `--name-only`, `--no-renames`, `-z`, base, ref),
          ),
        )
      const landed = new Set(await since(baseRef))
      await step(`merging the base again`, git(`merge-tree`, `--write-tree`, `HEAD`, baseRef))
      return landed.size > 0 && (await since(`HEAD`)).some((path) => landed.has(path))
    }
    if (await stale().catch(() => true)) return { kind: MainMerged.Stale }
    await pushPrHead(ports, steps, tree, repo, pull.branch, `pushing the merge`)
    return {
      kind: MainMerged.Pushed,
      head,
      lock,
      ...(locks ? { locks } : {}),
      ...(settled ? { settled } : {}),
    }
  })
}

/**
 * This host's merge of the base branch into a conflicting PR, through `ports`. The push is never
 * forced, and runs the pre-push hook only where {@link pushPrHead} keeps it; a stop at any step,
 * the push included, answers that step, with every `<!--` broken up so it cannot pose as a gate
 * marker.
 */
export function mergeMainer(ports: PrPushPorts): MergeMain {
  return async (pull) => {
    try {
      return await merge(ports, pull)
    } catch (error) {
      const why = error instanceof StepStop ? error.message : String(error).slice(-TAIL_CHARS)
      return { kind: MainMerged.Stopped, why: why.replaceAll(`<!--`, `<! --`) }
    }
  }
}
