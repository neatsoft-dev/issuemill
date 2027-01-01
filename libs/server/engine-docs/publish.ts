/**
 * The nightly docs job's git work (docs/engine-docs.md): a plain copy of a repository for a run,
 * and the push of what the run corrected in it. The run has no shell, no git and no push of its
 * own: code reads its copy, takes only files that {@link docsOnlyFault} passes, and checks the
 * whole pull request once more before the push.
 *
 * @module
 */
import { basename, dirname, join } from "@std/path"
import { marked } from "marked"
import { checkoutOf, install, ownerRepo } from "@server/engine-settings/+lib.ts"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import {
  inScratchTree,
  pushHead,
  REGULAR_MODES,
  type ScratchPorts,
  type Steps,
  stepsOf,
  StepStop,
  type Tree,
} from "@server/engine-queue/scratch-tree.ts"
import { docsOnlyFault, DOCUMENT_NAME, isInstruction, namedDocuments } from "./docs-only.ts"
import { DOCS_BRANCH } from "./pulls.ts"

/** The title of every documentation pull request and of its commits. */
export const DOCS_TITLE = `docs: correct wording of merged changes`

/** The folder in a run's copy that holds what the job gives it. */
export const INPUT_DIR = `.docs-run`

const FMT_MS = 120_000
/** How long the read of a checkout's origin may take. */
const ORIGIN_MS = 10_000
/** A GitHub address `git` takes, as {@link hasOwnOrigin} knows them: its repository's name. */
const GITHUB_URL =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)[\w.-]+\/([\w.-]+?)(?:\.git)?$/i
const SHA = /^[0-9a-f]{40}$/

/** The open documentation pull request's branch and the commit it stands at. */
export interface OpenDocs {
  branch: string
  head: string
}

/** A run's copy: its folder, and the commit it was made from. */
export interface DocsCopy {
  dir: string
  tree: string
}

/** What {@link DocsGit.publish} did. */
export interface Published {
  /** The commit pushed, or null when there was nothing to push. */
  head: string | null
  branch: string
  /** The files corrected. */
  files: string[]
  /** One line for each file whose changes were thrown away, with why. */
  leftOut: string[]
}

/** The git work, for repositories named `owner/repo`. */
export interface DocsGit {
  /**
   * Copies `main`, or the open pull request's branch with `main` merged in, into a folder of the
   * run's own, with `material` in `.docs-run/material.md`.
   */
  copy(id: string, repo: string, open: OpenDocs | null, material: string): Promise<DocsCopy>
  /** Copies the open pull request's head, with its diff in `.docs-run/changes.diff`. */
  copyForReview(id: string, repo: string, open: OpenDocs): Promise<DocsCopy>
  /**
   * Pushes what run `id` corrected in its copy of `tree`; throws when a step or check fails.
   * `beforePush` runs only when there is something to push, after every check, and throws to stop
   * the push.
   */
  publish(
    id: string,
    repo: string,
    tree: string,
    open: OpenDocs | null,
    beforePush?: () => Promise<void>,
  ): Promise<Published>
  /** Removes the run's copy at `dir`; refuses a folder that is not one, or lies behind a link. */
  drop(id: string, dir: string): Promise<void>
}

/** Where the copy of run `id` lives: under the repository's worktrees, so it counts as its run. */
export const copyDir = (id: string, repo: string): string =>
  join(install().codeRoot, `worktrees`, basename(checkoutOf(repo)), `docs-nightly`, id)

/**
 * Whether `folder`, by default the checkout of `repo`, fetches from and pushes to `repo` on GitHub and nowhere else, or
 * null when `git` cannot tell. A project of another owner is live under its folder's name, which
 * would read as one of the engine's owner.
 */
export async function hasOwnOrigin(
  run: ScratchPorts[`run`],
  repo: string,
  folder: string = checkoutOf(repo),
): Promise<boolean | null> {
  const own = [`git@github.com:`, `ssh://git@github.com/`, `https://github.com/`]
    .map((host) => `${host}${repo}`.toLowerCase())
  for (const direction of [[], [`--push`]]) {
    const argv = [`git`, `-C`, folder, `remote`, `get-url`, ...direction, `--all`]
    const result = await run([...argv, `origin`], { signal: AbortSignal.timeout(ORIGIN_MS) })
      .catch(() => null)
    if (!result?.success) return null
    const urls = result.stdout.trim().toLowerCase().split(`\n`)
    if (!urls.every((url) => own.includes(url.replace(/\.git$/, ``)))) return false
  }
  return true
}

/**
 * The repository of the engine's owner that `project`'s checkout names as `origin`, or null when that is
 * another owner's or no GitHub address. A project keeps its name when its repository is renamed, so
 * the name alone does not tell. A checkout `git` cannot read answers the project's own name: its
 * work then stops at the origin check, and the owner hears of it.
 */
export async function docsRepo(run: ScratchPorts[`run`], project: string): Promise<string | null> {
  const named = ownerRepo(project)
  const folder = checkoutOf(named)
  const result = await run([`git`, `-C`, folder, `remote`, `get-url`, `origin`], {
    signal: AbortSignal.timeout(ORIGIN_MS),
  }).catch(() => null)
  if (!result?.success) return named
  const name = GITHUB_URL.exec(result.stdout.trim())?.[1]
  if (!name) return null
  // The origin check refuses another owner's address.
  const repo = `${install().owner}/${name}`
  return await hasOwnOrigin(run, repo, folder) === false ? null : repo
}

/** One entry of `git diff --raw -z`. */
interface RawChange {
  path: string
  status: string
  modes: [string, string]
}

/** The entries of a `git diff --raw --no-renames -z` listing. */
function rawChanges(listing: string): RawChange[] {
  const fields = listing.split(`\0`)
  const changes: RawChange[] = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [before, after, , , status] = fields[i].replace(/^:/, ``).split(` `)
    changes.push({ path: fields[i + 1], status, modes: [before, after] })
  }
  return changes
}

/** Why an entry is not a change to a regular file that stays one, or null. */
const entryFault = ({ status, modes: [before, after] }: RawChange): string | null =>
  status !== `M`
    ? `is added, deleted or changed in kind`
    : before !== after || !REGULAR_MODES.includes(before)
    ? `is no regular file`
    : null

/** Plain readings: a link is a file holding its target, and the copy's file modes do not count. */
const PLAIN = [`-c`, `core.symlinks=false`, `-c`, `core.fileMode=false`]
const RAW = [`diff`, `--raw`, `--no-abbrev`, `--no-renames`, `-z`]

const guide = (path: string) => path.startsWith(`docs/`) && path.endsWith(`.md`)

/** Break only single spaces outside links, preserving the rendered Markdown and existing lines. */
function wrapGuide(path: string, before: string, text: string, problems: string[]): string {
  // Bound the extra Markdown parses. Larger guides still pass when they need no correction.
  if (Math.max(before.length, text.length) > 128 * 1024) {
    throw new StepStop(`not pushed: ${problems[0]}`)
  }
  const existing = new Set(before.split(`\n`))
  const lines = text.split(`\n`)
  for (const problem of problems) {
    const index = Number.parseInt(problem.slice(path.length + 1)) - 1
    let line = lines[index]
    const stop = new StepStop(`not pushed: ${problem}`)
    if (existing.has(line) || !/^[\p{L}\d\[`]/u.test(line) || /[|<>\\]|``|^\d+[.)]\s/.test(line)) {
      throw stop
    }
    const parts = []
    while (line.length > 100) {
      let cut = -1
      let depth = 0
      let code = false
      for (let i = 0; i <= 100; i++) {
        if (line[i] === "`") code = !code
        if (code) continue
        if (`[(`.includes(line[i])) depth++
        if (`])`.includes(line[i])) depth--
        if (
          depth === 0 && line[i] === ` ` && !/\s/.test(line[i - 1]) &&
          /[\p{L}\[`]/u.test(line[i + 1])
        ) cut = i
      }
      if (cut < 1) throw stop
      parts.push(line.slice(0, cut))
      line = line.slice(cut + 1)
    }
    lines[index] = [...parts, line].join(`\n`)
  }
  const wrapped = lines.join(`\n`)
  const render = (md: string) => marked.parse(md, { async: false }).replaceAll(`\n`, ` `)
  if (render(text) !== render(wrapped)) throw new StepStop(`not pushed: ${problems[0]}`)
  return wrapped
}

/** {@link DocsGit} over `ports`; the host supplies its own trusted guide check. */
export function docsGit(
  ports: ScratchPorts,
  scan: SecretScan,
  guideProblems: (path: string, text: string) => string[],
): DocsGit {
  const { files } = ports
  const refsOf = (id: string) => ({
    main: `refs/ringmaster-next/docs/${id}/main`,
    branch: `refs/ringmaster-next/docs/${id}/branch`,
  })

  /** Throws unless `origin` is the repository itself: every copy and push goes through it. */
  const checkOrigin = async (repo: string, folder?: string) => {
    if (await hasOwnOrigin(ports.run, repo, folder) !== true) {
      throw new StepStop(`the checkout's origin is not ${repo} on GitHub, or cannot be read`)
    }
  }

  /** Runs `work` in a scratch worktree at `at`, with `main` and the open branch fetched. */
  const inTree = async <T>(
    id: string,
    repo: string,
    open: OpenDocs | null,
    at: string | null,
    work: (steps: Steps, tree: Tree, main: string) => Promise<T>,
  ): Promise<T> => {
    const steps = stepsOf(ports.run)
    const refs = refsOf(id)
    if (open && (!open.branch.startsWith(DOCS_BRANCH) || !SHA.test(open.head))) {
      throw new StepStop(`the open documentation pull request is on a branch of someone else`)
    }
    await checkOrigin(repo)
    const fetch = [`+refs/heads/main:${refs.main}`]
    if (open) fetch.push(`+refs/heads/${open.branch}:${refs.branch}`)
    const spec = {
      repo,
      fetch,
      refs: open ? [refs.main, refs.branch] : [refs.main],
      at: at ?? open?.head ?? refs.main,
      fetchStep: `fetching the branches`,
    }
    return await inScratchTree(ports, steps, spec, (tree) => work(steps, tree, refs.main))
  }

  const headOf = async (steps: Steps, tree: Tree): Promise<string> => {
    const head = (await steps.step(`reading the commit`, tree.git(`rev-parse`, `HEAD`))).trim()
    if (!SHA.test(head)) throw new StepStop(`the commit could not be read`)
    return head
  }

  /** Writes the worktree's files to the run's folder, without git, and the job's `input` file. */
  const exportTree = async (
    steps: Steps,
    tree: Tree,
    dir: string,
    input: { name: string; text: string },
  ) => {
    await files.mkdirp(join(dir, INPUT_DIR))
    const copy = tree.git(...PLAIN, `checkout-index`, `-a`, `-f`, `--prefix=${dir}/`)
    await steps.step(`copying the files`, copy)
    await files.writeText(join(dir, INPUT_DIR, input.name), input.text)
  }

  /** Merges `main` into the worktree; where both changed a line or a file, `main` wins. */
  const mergeMain = async (steps: Steps, tree: Tree, main: string) => {
    const message = `Merge main into the documentation branch`
    const merge = tree.git(`merge`, `--no-ff`, `--no-edit`, `-X`, `theirs`, `-m`, message, main)
    const merged = await steps.attempt(`merging main`, merge)
    if (merged.success) return
    const list = tree.git(`diff`, `--name-only`, `--diff-filter=U`, `-z`)
    const paths = (await steps.step(`listing the conflicts`, list)).split(`\0`).filter(Boolean)
    if (paths.length === 0) throw new StepStop(`main could not be merged`)
    for (const path of paths) {
      const kept = await steps.attempt(
        `reading main`,
        tree.git(`cat-file`, `-e`, `${main}:${path}`),
      )
      await steps.step(
        `taking main's version`,
        kept.success
          ? tree.git(`checkout`, main, `--`, path)
          : tree.git(`rm`, `-q`, `-f`, `--`, path),
      )
    }
    await steps.step(`committing the merge`, tree.git(`commit`, `--no-edit`))
  }

  /** The text of `path` at `commit`. */
  const textAt = (steps: Steps, tree: Tree, commit: string, path: string): Promise<string> =>
    steps.step(`reading a file`, tree.git(`show`, `${commit}:${path}`))

  /** Recognize the hook in fetched main without running or importing target code. */
  const checksGuides = async (steps: Steps, tree: Tree, main: string) => {
    const hook = `.githooks/pre-push`
    const script = `infra/scripts/early-guards.ts`
    const paths = await steps.step(
      `reading the guide check`,
      tree.git(`ls-tree`, `--name-only`, main, `--`, hook, script),
    )
    if (!paths.includes(hook) || !paths.includes(script)) return false
    const source = await textAt(steps, tree, main, script)
    return (await textAt(steps, tree, main, hook)).includes(script) &&
      source.includes(`...guideProblems(path,`) && source.includes(`wrap prose at 100 columns.`)
  }

  /**
   * The documents that `main`'s instructions for agents name, so that agents follow them too: a
   * change to one is a change to how agents work, never this run's.
   */
  const followed = async (steps: Steps, tree: Tree, main: string): Promise<Set<string>> => {
    const grep = [`grep`, `-I`, `-o`, `-E`, `--null`, DOCUMENT_NAME, main, `--`, `*.md`]
    const found = await steps.attempt(`reading the instructions`, tree.git(...grep))
    // 1 means that no document names another.
    if (!found.success && found.code !== 1) {
      throw new StepStop(`the instructions for agents could not be read`)
    }
    return new Set(
      found.stdout.split(`\n`).filter(Boolean).flatMap((line) => {
        const [at, name] = line.split(`\0`)
        const from = at.slice(main.length + 1)
        return isInstruction(from) ? namedDocuments(from, name) : []
      }),
    )
  }
  const FOLLOWED = `is a document that agents follow`

  /** Copies the run's corrections into the worktree; the files taken, and those left out. */
  const takeEdits = async (steps: Steps, tree: Tree, dir: string, kept: Set<string>) => {
    const diff = tree.git(...PLAIN, `--work-tree=${dir}`, ...RAW, `HEAD`)
    const taken: string[] = []
    const leftOut: string[] = []
    for (const entry of rawChanges(await steps.step(`reading the changes`, diff))) {
      const { path } = entry
      let fault = entryFault(entry) ?? (kept.has(path) ? FOLLOWED : null)
      if (fault === null) {
        const before = await textAt(steps, tree, `HEAD`, path)
        const after = await files.readText(join(dir, path))
        fault = docsOnlyFault({ path, before, after })
        if (fault === null) {
          await files.writeText(join(tree.dir, path), after!)
          taken.push(path)
        }
      }
      if (fault !== null) leftOut.push(`${path} ${fault}`)
    }
    return { taken, leftOut }
  }

  /** Throws unless everything between `main` and `HEAD` is documentation, and holds no secret. */
  const checkAll = async (
    steps: Steps,
    tree: Tree,
    main: string,
    kept: Set<string>,
    guarded: boolean,
  ) => {
    const base = (await steps.step(`finding the base`, tree.git(`merge-base`, main, `HEAD`))).trim()
    const listing = await steps.step(`listing the changes`, tree.git(...RAW, base, `HEAD`))
    for (const entry of rawChanges(listing)) {
      const { path } = entry
      const blocked = entryFault(entry) ?? (kept.has(path) ? FOLLOWED : null)
      if (blocked) throw new StepStop(`not pushed: ${path} ${blocked}`)
      const after = await textAt(steps, tree, `HEAD`, path)
      const fault = docsOnlyFault({
        path,
        before: await textAt(steps, tree, base, path),
        after,
      })
      if (fault !== null) throw new StepStop(`not pushed: ${path} ${fault}`)
      if (guarded && guide(path)) {
        const [problem] = guideProblems(path, after)
        if (problem) throw new StepStop(`not pushed: ${problem}`)
      }
    }
    const patch = await steps.step(`reading the patch`, tree.git(`diff`, base, `HEAD`))
    if (!await scan(patch)) throw new StepStop(`not pushed: the secret scan refused the changes`)
    return patch
  }

  return {
    copy: (id, repo, open, material) =>
      inTree(id, repo, open, null, async (steps, tree, main) => {
        if (open) await mergeMain(steps, tree, main)
        const dir = copyDir(id, repo)
        await exportTree(steps, tree, dir, { name: `material.md`, text: material })
        return { dir, tree: await headOf(steps, tree) }
      }),

    copyForReview: (id, repo, open) =>
      inTree(id, repo, open, null, async (steps, tree, main) => {
        const kept = await followed(steps, tree, main)
        const patch = await checkAll(steps, tree, main, kept, await checksGuides(steps, tree, main))
        const dir = copyDir(id, repo)
        await exportTree(steps, tree, dir, { name: `changes.diff`, text: patch })
        return { dir, tree: await headOf(steps, tree) }
      }),

    publish: (id, repo, at, open, beforePush) =>
      inTree(id, repo, open, at, async (steps, tree, main) => {
        const branch = open?.branch ?? `${DOCS_BRANCH}${id}`
        const kept = await followed(steps, tree, main)
        const { taken, leftOut } = await takeEdits(steps, tree, copyDir(id, repo), kept)
        const guarded = await checksGuides(steps, tree, main)
        if (taken.length > 0) {
          // Formatting that fails is no stop: the repository's own pre-push check decides.
          await steps.attempt(
            `formatting`,
            [`timeout`, `--kill-after=5s`, `${FMT_MS / 1000}s`, `deno`, `fmt`, `-q`, ...taken],
            FMT_MS + 10_000,
            tree.dir,
          ).catch(() => null)
          if (guarded) {
            for (const path of taken.filter(guide)) {
              const file = join(tree.dir, path)
              const text = await files.readText(file)
              if (text === null) throw new StepStop(`could not read ${path}`)
              const problems = guideProblems(path, text)
              if (!problems.length) continue
              const before = await textAt(steps, tree, `HEAD`, path)
              await files.writeText(file, wrapGuide(path, before, text, problems))
            }
          }
          await steps.step(`staging the changes`, tree.git(`add`, `--`, ...taken))
        }
        const staged = await steps.step(
          `reading the staged files`,
          tree.git(`diff`, `--cached`, `--name-only`, `-z`),
        )
        const changed = staged.split(`\0`).filter(Boolean)
        if (changed.length > 0) {
          await steps.step(`committing the changes`, tree.git(`commit`, `-m`, DOCS_TITLE))
          if (!open) {
            // Its copy may be older than `main`, or come from a pull request merged meanwhile.
            const change = await headOf(steps, tree)
            await steps.step(`moving to main`, tree.git(`checkout`, `--detach`, main))
            const pick = tree.git(`cherry-pick`, `-X`, `ours`, change)
            await steps.step(`applying the changes to main`, pick)
          }
        }
        const head = await headOf(steps, tree)
        // An open branch also gets the merge of `main` made for the copy, so it stays mergeable.
        if (open ? head === open.head : changed.length === 0) {
          return { head: null, branch, files: changed, leftOut }
        }
        await checkAll(steps, tree, main, kept, guarded)
        await beforePush?.()
        // Read where the push runs, because git's settings may differ from folder to folder.
        await checkOrigin(repo, tree.dir)
        await pushHead(ports, steps, tree, branch, `pushing the documentation`)
        return { head, branch, files: changed, leftOut }
      }),

    drop: async (id, dir) => {
      const own = [`worktrees`, basename(dirname(dirname(dir))), `docs-nightly`, id]
      let at = install().codeRoot
      if (dir !== join(at, ...own)) throw new Error(`${dir} is not the copy of run ${id}`)
      for (const name of own) {
        const entry = (await files.readDir(at)).find((found) => found.name === name)
        if (!entry) return
        at = join(at, name)
        // A link is no directory here, and what it leads to is not the run's.
        if (!entry.isDirectory) throw new Error(`${at} is not a folder of run ${id}`)
      }
      await files.removeTree(dir)
    },
  }
}
