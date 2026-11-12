/** The project of a session in `~/sync/code` itself. */
export const WORKSPACE = `workspace`

/** The project of a session outside `~/sync/code`. */
export const OTHER = `other`

/**
 * The short project name of a run: the repository name of its issue (`spy4x/financy#12` is
 * `financy`), else the folder under `sync/code/` in `cwd`, where a worktree under
 * `worktrees/<repo>/` counts as `<repo>`. `~/sync/code` itself is {@link WORKSPACE}; a `cwd`
 * outside it is {@link OTHER}.
 */
export function projectOf(issue: string | null, cwd: string): string {
  const repo = issue?.match(/^[\w.-]+\/([\w.-]+)#\d+$/)?.[1]
  if (repo) return repo
  const parts = cwd.split(`/`).filter(Boolean)
  const at = parts.findIndex((part, i) => part === `sync` && parts[i + 1] === `code`)
  if (at === -1) return OTHER
  const rest = parts.slice(at + 2)
  if (rest[0] === `worktrees`) return rest[1] ?? WORKSPACE
  return rest[0] ?? WORKSPACE
}

/** How a project's name reads on screen. */
export function projectLabel(name: string): string {
  return name === WORKSPACE ? `Other sessions` : name === OTHER ? `Outside ~/sync/code` : name
}

/** `owner/repo#n` as its GitHub address; anything else has none. */
export function issueUrl(issue: string): string | null {
  const match = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(issue)
  return match ? `https://github.com/${match[1]}/issues/${match[2]}` : null
}

/** An address a row may link to: only `https://github.com/...`; anything else has none. */
export function githubHref(url: string | null): string | null {
  if (!url) return null
  try {
    const parsed = new URL(url)
    return parsed.origin === `https://github.com` && url.startsWith(`https://github.com/`)
      ? parsed.href
      : null
  } catch {
    return null
  }
}

/** A pull request the page links: only `https://github.com/spy4x/<repo>/pull/<n>`. */
const PR_URL = /^https:\/\/github\.com\/spy4x\/([\w.-]+)\/pull\/(\d+)$/

/** A PR address as `repo#n` with its link, or `null` when it is not one of the owner's PRs. */
export function prLink(url: string): { href: string; label: string } | null {
  const match = PR_URL.exec(url)
  return match ? { href: url, label: `${match[1]}#${match[2]}` } : null
}
