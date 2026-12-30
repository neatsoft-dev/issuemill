import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"

/** One entry of a `repos:` line; `.` or `..` as a name would turn the checkout into a parent. */
const RepoEntry = type(/^[A-Za-z0-9-]+\/(?!\.\.?$)([A-Za-z0-9._-]+|\*)$/)

/** Where a direction file may sit: directly in `directions/` or in `directions/clients/`. */
const FILE_PATH = /^directions\/((?:clients\/)?([^/]+))\.md$/

/** The ids of the direction files in `paths`, never a README. */
export function directionIds(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const match = path.match(FILE_PATH)
    return match && match[2].toLowerCase() !== `readme` ? [match[1]] : []
  })
}

/** The entries of a file's first `repos:` line, or why it has none that may be used. */
export function reposOf(text: string): string[] | { refused: string } {
  const line = text.split(`\n`).find((row) => row.startsWith(`repos:`))
  const entries = (line ?? ``).slice(`repos:`.length).split(`,`).map((entry) => entry.trim())
    .filter(Boolean)
  if (entries.length === 0) return { refused: `it has no repos: line naming owner/repo or owner/*` }
  if (entries.some((entry) => RepoEntry(entry) instanceof type.errors)) {
    return { refused: `an entry of its repos: line is not owner/repo or owner/*` }
  }
  return entries
}

/**
 * Select only this repository's directions from a single fetched revision. Never return a git
 * diagnostic to the run log. The index contains repository names, so it also stays private.
 */
export async function projectDirections(
  repo: string,
  git: (args: string[]) => Promise<RunCommandResult>,
): Promise<string> {
  const failed = `Could not read the project direction`
  const read = async (...args: string[]) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await git(args).catch(() => null)
      if (args[0] === `grep` && result?.code === 1 && !result.stderr) return ``
      if (result?.success) return result.stdout
    }
    throw new Error(`${failed}: git ${args[0]} failed`)
  }
  await read(`fetch`, `-q`, `origin`, `main`)
  const sha = (await read(`rev-parse`, `origin/main`)).trim()
  const index = await read(`grep`, `^repos:`, sha, `--`, `directions/`)
  const slug = repo.toLowerCase()
  const wildcard = slug.split(`/`)[0] + `/*`
  const matched: string[] = []
  const seen = new Set<string>()
  for (const line of index.split(`\n`)) {
    const [, path, ...header] = line.split(`:`)
    if (!path || seen.has(path) || !directionIds([path]).length) continue
    seen.add(path)
    const repos = reposOf(header.join(`:`))
    if (!Array.isArray(repos)) throw new Error(`${failed}: invalid repos header`)
    if (repos.some((item) => [slug, wildcard].includes(item.toLowerCase()))) {
      matched.push(await read(`show`, `${sha}:${path}`))
    }
  }
  return matched.join(`\n\n`)
}
