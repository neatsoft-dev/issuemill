/**
 * The installation's own settings (docs/engine-settings.md, "Installation settings"): whose GitHub
 * items the engine trusts, which repositories hold its tooling, and the folder that holds the
 * main checkouts. Each comes from the environment, so nothing of one person is written into the
 * code. An engine command reads them once at its start ({@link install}), and a missing or wrong
 * value stops it there with a message naming the variable.
 *
 * @module
 */
import { processEnv } from "@spy4x/platform/server/process"
import type { EnvReader } from "@spy4x/platform/server/process"

/** The installation's settings. */
export interface Install {
  /**
   * `ENGINE_OWNER`: the one trusted GitHub login. Only its issues are queued, only its pull
   * requests merge unattended, and only its comments count as answers or gate results. It also
   * owns the registered repositories (`<owner>/<project>`).
   */
  owner: string
  /** `ENGINE_TOOLING_REPOS`: repositories of tooling and flow fixes, `owner/repo`, comma-separated. */
  toolingRepos: readonly string[]
  /** `ENGINE_CODE_ROOT`: the absolute folder that holds the main checkouts, `<root>/<repo name>`. */
  codeRoot: string
  /** `ENGINE_MEMORY_DIR`: the owner's memory checkout; `memory` in the code root when empty. */
  memoryDir: string
}

/** A GitHub login: letters, digits and single inner hyphens, at most 39 characters. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
/** A GitHub repository, `owner/name`. */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/[A-Za-z0-9_.-]{1,100}$/
/** An absolute path on one line, with no `..` part. */
const ABSOLUTE = /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\n\r\0]*$/

/**
 * The settings in `env`. Throws, naming the variable, when `ENGINE_OWNER` or `ENGINE_CODE_ROOT` is
 * missing or any setting is malformed. `ENGINE_TOOLING_REPOS` and `ENGINE_MEMORY_DIR` may be empty.
 */
export function readInstall(env: EnvReader): Install {
  const owner = env.get(`ENGINE_OWNER`)?.trim() ?? ``
  if (!LOGIN.test(owner)) {
    throw new Error(`ENGINE_OWNER must be the GitHub login the engine trusts, such as acme`)
  }
  const toolingRepos = (env.get(`ENGINE_TOOLING_REPOS`) ?? ``)
    .split(`,`)
    .map((repo) => repo.trim())
    .filter(Boolean)
  const wrong = toolingRepos.find((repo) => !REPO.test(repo))
  if (wrong !== undefined) {
    throw new Error(`ENGINE_TOOLING_REPOS must list owner/repo names, comma-separated`)
  }
  const codeRoot = (env.get(`ENGINE_CODE_ROOT`)?.trim() ?? ``).replace(/(.)\/+$/, `$1`)
  if (!ABSOLUTE.test(codeRoot)) {
    throw new Error(`ENGINE_CODE_ROOT must be the absolute folder that holds the checkouts`)
  }
  const memoryDir = (env.get(`ENGINE_MEMORY_DIR`)?.trim() || `${codeRoot}/memory`)
    .replace(/(.)\/+$/, `$1`)
  if (!ABSOLUTE.test(memoryDir)) throw new Error(`ENGINE_MEMORY_DIR must be absolute`)
  return { owner, toolingRepos: [...new Set(toolingRepos)], codeRoot, memoryDir }
}

let current: Install | null = null

/**
 * The installation's settings: those {@link setInstall} gave, else read from the process
 * environment once. Throws while a setting is missing or wrong, so an engine command that calls it
 * at its start stops there.
 */
export function install(): Install {
  current ??= readInstall(processEnv)
  return current
}

/** Sets the installation's settings for this process: a test's, or an entry point's own read. */
export function setInstall(value: Install): void {
  current = value
}

/** The repository name of `owner/repo`, or the whole text without a slash. */
const nameOf = (repo: string): string => repo.slice(repo.indexOf(`/`) + 1)

/** The main checkout of `repo` (`owner/name` or a bare name): `<code root>/<name>`. */
export function checkoutOf(repo: string): string {
  return `${install().codeRoot}/${nameOf(repo)}`
}

/** The registered repository of `project`: `<owner>/<project>`. */
export function ownerRepo(project: string): string {
  return `${install().owner}/${project}`
}

/** Escapes `text` for a regular expression. */
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)

/** Whether `ref` (`owner/repo#n`, `owner/repo` or `owner/repo@…`) is in one of the owner's repositories. */
export function isOwnRef(ref: string): boolean {
  return new RegExp(`^${escape(install().owner)}/[\\w.-]+(?:[#@]|$)`).test(ref)
}
