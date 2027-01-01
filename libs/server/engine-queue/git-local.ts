/**
 * The merge checks answered from the project's main checkout: git says in milliseconds what GitHub
 * takes several calls to say. Only main's tip is still read from GitHub. When git cannot answer,
 * the client's own method does.
 *
 * @module
 */
import { checkoutOf } from "@server/engine-settings/install.ts"
import { type GitHub, MAX_OVERLAPS, parts } from "./github.ts"
import { overlappingMigrations } from "./migration-overlap.ts"
import { safeBranch, type ScratchRun } from "./scratch-tree.ts"
import { oneLine } from "./starter.ts"

/** How long one local git command may take. */
const GIT_TIMEOUT_MS = 10_000
/** How long the fetch of missing commits may take. */
const FETCH_TIMEOUT_MS = 20_000
/** How long a repository is not fetched after a fetch timed out: a pass has no time to wait again. */
const FETCH_PAUSE_MS = 5 * 60_000
/** How long the read of main's tip may take. */
const TIP_TIMEOUT_MS = 30_000

const SHA = /^[0-9a-f]{40}$/

/** Main is not where the caller saw it: an answer of its own, which GitHub must not replace. */
class MainMoved extends Error {}

/**
 * `github` with `overlaps`, `migrationsGained` and `workflowsGained` answered from local git, to
 * the contracts `GitHub` documents. Whatever git cannot answer goes to the method of `github`, and
 * `log` gets one line the first time a repository does.
 */
export function withLocalGit(
  github: GitHub,
  run: ScratchRun,
  log: (line: string) => void,
  now: () => number = Date.now,
): GitHub {
  const overlapping = new Map<string, Promise<boolean>>()
  const fallingBack = new Set<string>()
  /** When each repository whose fetch timed out may be fetched again. */
  const fetchAgainAt = new Map<string, number>()

  /** A failed command's error: `what`, then a timeout, the first line of stderr or `silent`. */
  const failed = (
    what: string,
    { signal, stderr }: { signal?: string; stderr: string },
    silent = `no error output`,
  ) => new Error(`${what} failed: ${signal ? `timed out` : stderr.trim().split(`\n`)[0] || silent}`)
  const command = (checkout: string, args: string[], timeoutMs = GIT_TIMEOUT_MS) =>
    run(
      [`git`, `-C`, checkout, `-c`, `core.hooksPath=/dev/null`, `--no-replace-objects`, ...args],
      { signal: AbortSignal.timeout(timeoutMs) },
    )
  const git = async (checkout: string, args: string[], timeoutMs?: number): Promise<string> => {
    const out = await command(checkout, args, timeoutMs)
    if (out.success) return out.stdout
    throw failed(`git ${args[0]}`, out)
  }

  /**
   * The checkout of `repo`, the merge base of `tip` and `head` in it, and `changed`, the paths that
   * differ between two commits (with `added`, only the new ones; a rename lists both names).
   * Commits the checkout lacks are fetched once, unless a fetch timed out a short time ago.
   */
  const sinceFork = async (repo: string, tip: string, head: string) => {
    const checkout = checkoutOf(repo)
    const shallow = await git(checkout, [`rev-parse`, `--is-shallow-repository`])
    if (shallow.trim() !== `false`) throw new Error(`the checkout is a shallow clone`)
    let merged = await command(checkout, [`merge-base`, tip, head])
    // 128 is git's "no such commit"; 1, no common ancestor, is no reason to fetch.
    if (merged.code === 128) {
      if (now() < (fetchAgainAt.get(repo) ?? 0)) throw new Error(`a recent git fetch timed out`)
      // Objects only: no ref and no FETCH_HEAD, so it cannot race another fetch.
      const fetched = await command(checkout, [
        `fetch`,
        `--no-write-fetch-head`,
        `--no-tags`,
        `--refmap=`,
        `--no-recurse-submodules`,
        `--no-auto-maintenance`,
        `origin`,
        tip,
        head,
      ], FETCH_TIMEOUT_MS)
      if (fetched.signal) fetchAgainAt.set(repo, now() + FETCH_PAUSE_MS)
      if (!fetched.success) throw failed(`git fetch`, fetched)
      merged = await command(checkout, [`merge-base`, tip, head])
    }
    if (!merged.success) throw failed(`git merge-base`, merged, `no common ancestor`)
    const fork = merged.stdout.trim()
    const changed = async (from: string, to: string, added = false) => {
      const filter = added ? [`--diff-filter=A`] : []
      const args = [`diff-tree`, `-r`, `--name-only`, `--no-renames`, `-z`, ...filter, from, to]
      return (await git(checkout, args)).split(`\0`).filter(Boolean)
    }
    return { fork, changed }
  }

  /** Main's tip as GitHub has it: a local ref may be behind. */
  const tipOf = async (repo: string, base: string): Promise<string> => {
    const argv = [`gh`, `api`, `repos/${repo}/git/ref/heads/${base}`, `--jq`, `.object.sha`]
    const out = await run(argv, { signal: AbortSignal.timeout(TIP_TIMEOUT_MS) })
    const tip = out.stdout.trim()
    if (out.success && SHA.test(tip)) return tip
    throw failed(`gh api git/ref`, out)
  }

  const orFallBack = async <T>(
    repo: string,
    local: () => Promise<T>,
    original: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await local()
    } catch (error) {
      if (error instanceof MainMoved) throw error
      if (!fallingBack.has(repo)) {
        fallingBack.add(repo)
        const why = (error as Error).message
        log(oneLine(`${repo}: merge checks ask GitHub, local git cannot answer: ${why}`))
      }
      return await original()
    }
  }

  /** The same refusals as `github`'s own, before any command: the checked repository. */
  const checkBranch = (repo: string, base: string, head: string): string => {
    const [checked] = parts(`${repo}#1`)
    if (!safeBranch(base) || /[#?]/.test(base)) {
      throw new Error(`${base.slice(0, 120)} is no branch name`)
    }
    if (!SHA.test(head)) throw new Error(`${head.slice(0, 40)} is no commit sha`)
    return checked
  }

  return {
    ...github,
    async overlaps(repo, tip, head) {
      const [checked] = parts(`${repo}#1`)
      if (!SHA.test(tip) || !SHA.test(head)) throw new Error(`expected commit shas`)
      const local = async () => {
        const { fork, changed } = await sinceFork(checked, tip, head)
        const landed = new Set(await changed(fork, tip))
        if (landed.size === 0) return false
        return (await changed(fork, head)).some((path) => !path.endsWith(`.md`) && landed.has(path))
      }
      // Two commits compare the same for ever, and a pull request that waits asks in every pass.
      const key = `${checked} ${tip} ${head}`
      const known = overlapping.get(key)
      if (known) return known
      if (overlapping.size >= MAX_OVERLAPS) overlapping.clear()
      const answer = orFallBack(checked, local, () => github.overlaps(repo, tip, head))
      overlapping.set(key, answer)
      answer.catch(() => overlapping.delete(key))
      return answer
    },
    async migrationsGained(repo, base, head, expectedTip) {
      const checked = checkBranch(repo, base, head)
      return await orFallBack(checked, async () => {
        const tip = await tipOf(checked, base)
        if (expectedTip && tip !== expectedTip) {
          throw new MainMoved(`main moved during the file comparison`)
        }
        const { fork, changed } = await sinceFork(checked, tip, head)
        if (tip === fork) return []
        const added = async (at: string) =>
          (await changed(fork, at, true)).filter((path) =>
            /(^|\/)migrations\/[^/]+\.sql$/.test(path)
          )
        const mine = await added(head)
        if (mine.length === 0) return []
        return await overlappingMigrations(
          { commit: head, paths: mine },
          { commit: tip, paths: await added(tip) },
          (commit, path) => git(checkoutOf(checked), [`cat-file`, `blob`, `${commit}:${path}`]),
        )
      }, () => github.migrationsGained(repo, base, head, expectedTip))
    },
    async workflowsGained(repo, base, head) {
      const checked = checkBranch(repo, base, head)
      return await orFallBack(checked, async () => {
        const tip = await tipOf(checked, base)
        const { fork, changed } = await sinceFork(checked, tip, head)
        return (await changed(fork, tip, true)).filter((path) =>
          /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
        )
      }, () => github.workflowsGained(repo, base, head))
    },
  }
}
