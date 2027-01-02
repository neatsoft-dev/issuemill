/**
 * The installation's own settings (docs/engine-runs.md, "The installation"): whose GitHub
 * items the engine trusts, which repositories hold its tooling, the folder that holds the main
 * checkouts, the time zone of its days and its Woodpecker server. Each comes from the
 * environment, so nothing of one person is written into the code. An engine command reads them once at its start ({@link install}), and a missing or wrong
 * value stops it there with a message naming the variable.
 *
 * @module
 */
import type postgres from "postgres"
import {
  CHECKOUT_DIR,
  isRepo,
  OLD_REPO,
  OTHER,
  projectOf,
  projectOfSlug,
  PUBLIC_REPO,
  REPO as DEFAULT_REPO,
  RepositoryName,
  WORKSPACE,
} from "@domain/engine"
import { processEnv } from "@spy4x/platform/server/process"
import type { EnvReader } from "@spy4x/platform/server/process"
import { type } from "arktype"

/** The installation's settings. */
export interface Install {
  /**
   * `ENGINE_OWNER`: the one trusted GitHub login. Only its issues are queued, only its pull
   * requests merge unattended, and only its comments count as answers or gate results.
   */
  owner: string
  /** ENGINE_CHECKOUTS overrides by repository name and by local folder. */
  checkouts: ReadonlyMap<string, { repo: string; folder: string }>
  projects: ReadonlyMap<string, string>
  /** `ENGINE_TOOLING_REPOS`: repositories of tooling and flow fixes, `owner/repo`, comma-separated. */
  toolingRepos: readonly string[]
  /** `ENGINE_CODE_ROOT`: the absolute folder that holds the main checkouts, `<root>/<repo name>`. */
  codeRoot: string
  /** `ENGINE_MEMORY_DIR`: the owner's memory checkout; `memory` in the code root when empty. */
  memoryDir: string
  /** `ENGINE_TIME_ZONE`: the IANA zone whose calendar days the engine counts in; `UTC` when empty. */
  timeZone: string
  /**
   * `ENGINE_WOODPECKER_URL`: the https origin of the installation's Woodpecker, such as
   * `https://ci.example.com`, the only server its token is sent to; `null` when empty, which turns
   * the Woodpecker-only parts off (the CI backlog, pipeline watches, restarts, webhook resends).
   */
  woodpeckerUrl: string | null
  /** Pending workflows a repository may have before full CI waits for another sweep. */
  ciPendingRepoLimit: number
  /** `ENGINE_ISSUEMILL_REPO`: the active Issuemill slug; `spy4x/issuemill` when empty. */
  issuemillRepo: string
  /** Whether `ENGINE_ISSUEMILL_REPO` was explicitly set in the environment. */
  issuemillRepoSet: boolean
}

/**
 * `ENGINE_WOODPECKER_URL` in `env`: an https origin without its trailing slashes, `null` when
 * empty. Throws, naming the variable, on anything else (plain http, a path, a query, a fragment,
 * user info, a host with anything but letters, digits, dots and dashes), because the Woodpecker
 * token is sent there.
 */
export function readWoodpeckerUrl(env: EnvReader): string | null {
  const value = (env.get(`ENGINE_WOODPECKER_URL`) ?? ``).trim().replace(/\/+$/, ``)
  if (value === ``) return null
  const wrong = new Error(
    `ENGINE_WOODPECKER_URL must be an https origin, such as https://ci.example.com`,
  )
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw wrong
  }
  const bare = url.protocol === `https:` && url.username === `` && url.password === `` &&
    url.pathname === `/` && url.search === `` && url.hash === `` && !/[?#]/.test(value) &&
    HOST.test(url.host)
  if (!bare) throw wrong
  return url.origin
}

/**
 * `ENGINE_TIME_ZONE` in `env`: an IANA zone name, `UTC` when empty. Throws, naming the variable,
 * when the runtime does not know the zone.
 */
export function readTimeZone(env: EnvReader): string {
  const zone = env.get(`ENGINE_TIME_ZONE`)?.trim() || `UTC`
  const wrong = new Error(`ENGINE_TIME_ZONE must be an IANA time zone name, such as Europe/Berlin`)
  // A name only: Postgres reads an offset such as `+07:00` the POSIX way, east and west swapped.
  if (!ZONE.test(zone)) throw wrong
  try {
    new Intl.DateTimeFormat(`en`, { timeZone: zone })
  } catch {
    throw wrong
  }
  return zone
}

/** A GitHub login: letters, digits and single inner hyphens, at most 39 characters. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/
/** A GitHub repository, `owner/name`. */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}\/[A-Za-z0-9_.-]{1,100}$/
/** An IANA zone name, such as `UTC`, `Europe/Berlin` or `Etc/GMT-7`. */
const ZONE = /^[A-Za-z][\w-]*(?:\/[\w+-]+)*$/
/**
 * A host as `URL` writes it, with its port: letters, digits, dots and dashes only, so the origin
 * can go into a regular expression, a jq string and a network permission as it is.
 */
const HOST = /^[a-z0-9.-]+(?::\d{1,5})?$/
/** An absolute path on one line, with no `..` part. */
const ABSOLUTE = /^\/(?!.*(?:^|\/)\.\.(?:\/|$))[^\n\r\0]*$/

/** `ENGINE_ISSUEMILL_REPO` in `env`: `owner/repo`, defaulting to {@link DEFAULT_REPO}. */
export function readIssuemillRepo(env: EnvReader): string {
  const value = (env.get(`ENGINE_ISSUEMILL_REPO`) ?? ``).trim()
  if (value === ``) return DEFAULT_REPO
  if (!REPO.test(value)) {
    throw new Error(
      `ENGINE_ISSUEMILL_REPO must be an owner/repo slug, such as neatsoft-dev/issuemill`,
    )
  }
  return value
}

/** The active Issuemill repository slug: `ENGINE_ISSUEMILL_REPO`, or {@link DEFAULT_REPO}. */
export function issuemillRepo(): string {
  return current?.issuemillRepo ?? readIssuemillRepo(processEnv)
}

/**
 * The settings in `env`. Throws, naming the variable, when `ENGINE_OWNER` or `ENGINE_CODE_ROOT` is
 * missing or any setting is malformed. `ENGINE_TOOLING_REPOS`, `ENGINE_MEMORY_DIR`,
 * `ENGINE_WOODPECKER_URL` and `ENGINE_ISSUEMILL_REPO` may be empty. An empty
 * `ENGINE_CI_PENDING_REPO_LIMIT` reads 6.
 */
export function readInstall(env: EnvReader): Install {
  const owner = env.get(`ENGINE_OWNER`)?.trim() ?? ``
  if (!LOGIN.test(owner)) {
    throw new Error(`ENGINE_OWNER must be the GitHub login the engine trusts, such as acme`)
  }
  const checkouts = new Map<string, { repo: string; folder: string }>()
  const projects = new Map<string, string>()
  const names = new Set([WORKSPACE, OTHER, `worktrees`])
  const mappings = env.get(`ENGINE_CHECKOUTS`)?.trim()
  for (const entry of mappings ? mappings.split(`,`) : []) {
    const [repo, folder, extra] = entry.trim().split(`=`)
    const [login, project, path] = repo.split(`/`)
    if (
      extra !== undefined || path !== undefined || !LOGIN.test(login) ||
      !RepositoryName.allows(project) || !RepositoryName.allows(folder) ||
      names.has(project.toLowerCase()) || names.has(folder.toLowerCase())
    ) {
      throw new Error(
        `ENGINE_CHECKOUTS must list distinct owner/repo=folder entries, comma-separated`,
      )
    }
    names.add(project.toLowerCase())
    names.add(folder.toLowerCase())
    checkouts.set(project, { repo, folder })
    projects.set(folder, project)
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
  const timeZone = readTimeZone(env)
  const woodpeckerUrl = readWoodpeckerUrl(env)
  const activeRepo = readIssuemillRepo(env)
  const issuemillRepoSet = (env.get(`ENGINE_ISSUEMILL_REPO`) ?? ``).trim() !== ``
  const rawLimit = env.get(`ENGINE_CI_PENDING_REPO_LIMIT`)?.trim()
  const limit = rawLimit ? type(`string.integer.parse`).to(`number.integer >= 0`)(rawLimit) : 6
  if (limit instanceof type.errors) {
    throw new Error(`ENGINE_CI_PENDING_REPO_LIMIT must be a whole number of 0 or more`)
  }
  return {
    owner,
    checkouts,
    projects,
    toolingRepos: [...new Set(toolingRepos)],
    codeRoot,
    memoryDir,
    timeZone,
    woodpeckerUrl,
    ciPendingRepoLimit: limit,
    issuemillRepo: activeRepo,
    issuemillRepoSet,
  }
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

/**
 * The zone of the engine's days: the installation's once read or set, else `ENGINE_TIME_ZONE` of
 * the process alone, so a page that counts days works without the other settings.
 */
export function engineTimeZone(): string {
  return current?.timeZone ?? readTimeZone(processEnv)
}

/**
 * Stores {@link engineTimeZone} in `engine_time_zone`, which `engine_local_day` reads when the
 * connection has no `issuemill.time_zone` ({@link publishTimeZone}), so the views count the same
 * days as the code. Writes only a changed value.
 */
export async function recordTimeZone(sql: postgres.Sql): Promise<void> {
  const zone = engineTimeZone()
  await sql`
    INSERT INTO engine_time_zone (zone) VALUES (${zone})
    ON CONFLICT (id) DO UPDATE SET zone = EXCLUDED.zone
    WHERE engine_time_zone.zone IS DISTINCT FROM EXCLUDED.zone
  `
}

/**
 * {@link engineTimeZone}, or a throw naming `ENGINE_TIME_ZONE` when it is no IANA name exactly as
 * {@link readTimeZone} reads one: a zone given to {@link setInstall} skips that read.
 */
function ianaTimeZone(): string {
  const zone = engineTimeZone()
  if (readTimeZone({ get: () => zone }) !== zone) {
    throw new Error(`ENGINE_TIME_ZONE must be an IANA time zone name, such as Europe/Berlin`)
  }
  return zone
}

/**
 * Makes {@link engineTimeZone} the database's default `issuemill.time_zone`, which
 * `engine_local_day` reads before `engine_time_zone`, without a table read per row. Only
 * connections opened afterwards get it: a pooled connection keeps the zone it started with until it
 * reconnects. Database-wide, so never for a test's schema. Throws before any SQL when the zone is
 * no IANA name, since `ALTER DATABASE` takes no bind parameters.
 */
export async function publishTimeZone(sql: postgres.Sql): Promise<void> {
  const zone = ianaTimeZone()
  const [{ name }] = await sql<{ name: string }[]>`SELECT current_database() AS name`
  const database = `"${name.replaceAll(`"`, `""`)}"`
  await sql.unsafe(
    `ALTER DATABASE ${database} SET issuemill.time_zone TO '${zone.replaceAll(`'`, `''`)}'`,
  )
}

/**
 * The API's start for the engine zone: checks {@link engineTimeZone}, stores it
 * ({@link recordTimeZone}), then makes it the database default ({@link publishTimeZone}). Rejects,
 * and so stops the start, when the zone is unknown or either write fails; it never catches.
 */
export async function startTimeZone(sql: postgres.Sql): Promise<void> {
  ianaTimeZone()
  await recordTimeZone(sql)
  await publishTimeZone(sql)
}

/** The main checkout of a repository or a bare project name. Never reuse another project's folder. */
export function checkoutOf(repo: string): string {
  const { codeRoot, checkouts, projects, issuemillRepo: activeRepo, issuemillRepoSet } = install()
  const name = repo.slice(repo.indexOf(`/`) + 1)
  const lowerName = name.toLowerCase()
  const lowerRepo = repo.toLowerCase()
  const isThisRepo = isRepo(
    repo.includes(`/`) ? repo : `${OLD_REPO.split(`/`)[0]}/${repo}`,
    activeRepo,
  )
  // Preserve exact legacy routing when ENGINE_ISSUEMILL_REPO is unset and at its default.
  if (!issuemillRepoSet && activeRepo.toLowerCase() === DEFAULT_REPO && isThisRepo) {
    return `${codeRoot}/${CHECKOUT_DIR}`
  }
  const mapped = checkouts.get(name) ??
    [...checkouts.entries()].find(([key]) => key.toLowerCase() === lowerName)?.[1]
  // When Stage 2 sets ENGINE_ISSUEMILL_REPO, explicit ENGINE_CHECKOUTS entries win so paused
  // ringmaster and neatsoft-dev/issuemill can live side by side in distinct folders.
  if (mapped) {
    if (lowerRepo === lowerName || lowerRepo === mapped.repo.toLowerCase()) {
      return `${codeRoot}/${mapped.folder}`
    }
    throw new Error(`No checkout for ${repo}`)
  }
  if (isThisRepo) return `${codeRoot}/${CHECKOUT_DIR}`
  const hasProject = [...projects.keys()].some((key) => key.toLowerCase() === lowerName)
  if (!RepositoryName.allows(name) || hasProject) {
    throw new Error(`No checkout for ${repo}`)
  }
  return `${codeRoot}/${name}`
}

/** The configured repository of a project, defaulting to the trusted login's repository. */
export function ownerRepo(project: string): string {
  return install().checkouts.get(project)?.repo ?? `${install().owner}/${project}`
}

/** The project of a run. An issue already gives the repository name, a folder may differ. */
export function codeProject(issue: string | null, cwd: string): string {
  return projectOf(issue, cwd, install().codeRoot, folderProjects())
}

/**
 * The folder-to-project map for runs and sessions: explicit `ENGINE_CHECKOUTS` entries take
 * precedence, with the default checkout falling back to `issuemill` when `ENGINE_ISSUEMILL_REPO`
 * is `neatsoft-dev/issuemill` and to the legacy `ringmaster` project otherwise. It is not part of
 * `install().projects`, which {@link isOwnRef} reads.
 */
export function folderProjects(): ReadonlyMap<string, string> {
  const { projects, issuemillRepo: activeRepo } = install()
  const fallback = activeRepo.toLowerCase() === PUBLIC_REPO
    ? PUBLIC_REPO.split(`/`)[1]
    : OLD_REPO.split(`/`)[1]
  return new Map([[CHECKOUT_DIR, fallback], ...projects])
}

/** Match the local folder in session slugs, including worktrees named after the repository. */
export function slugProject(slug: string | null, known: readonly string[]): string {
  const { codeRoot } = install()
  const projects = folderProjects()
  const name = projectOfSlug(slug, [...known, ...projects.keys()], codeRoot)
  return projects.get(name) ?? name
}

/** Escapes `text` for a regular expression. */
export const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`)

/** Whether `ref` (`owner/repo#n`, `owner/repo` or `owner/repo@…`) is in a configured repository. */
export function isOwnRef(ref: string): boolean {
  const match = /^([\w.-]+\/([\w.-]+))(?:[#@]|$)/.exec(ref)
  if (!match) return false
  const [, repo, name] = match
  const folderProject = install().projects.get(name)
  return (!folderProject || folderProject === name) && ownerRepo(name) === repo
}

/**
 * Why `owner` (`ENGINE_OWNER`) is not `login`, GitHub's spelling of that user, or null when they
 * are the same. The engine compares logins exactly, so a wrong case trusts and merges nothing.
 */
export function ownerCasingWarning(owner: string, login: string): string | null {
  if (owner === login) return null
  if (owner.toLowerCase() === login.toLowerCase()) {
    return `ENGINE_OWNER is ${owner}, but GitHub spells it ${login}: the engine compares logins ` +
      `exactly, so it trusts and merges nothing until ENGINE_OWNER is ${login}`
  }
  return `ENGINE_OWNER is ${owner}, but GitHub's login for ${owner} is ${login}`
}

/** How long the start-up owner check waits for `gh`. */
const OWNER_CHECK_TIMEOUT_MS = 15_000

/**
 * Asks GitHub for the owner's login through `run` (`gh api users/<owner>`) and logs
 * {@link ownerCasingWarning} when it differs. Fail-open: a failed or missing `gh`, or an owner
 * that cannot be read, logs nothing and does not throw.
 */
export async function warnOwnerCasing(
  run: (argv: string[], options: { signal: AbortSignal }) => Promise<{
    success: boolean
    stdout: string
  }>,
  log: (line: string) => void,
): Promise<void> {
  try {
    const owner = install().owner
    const signal = AbortSignal.timeout(OWNER_CHECK_TIMEOUT_MS)
    const result = await run([`gh`, `api`, `users/${owner}`, `--jq`, `.login`], { signal })
    const login = result.stdout.trim()
    const warning = result.success && login ? ownerCasingWarning(owner, login) : null
    if (warning) log(warning)
  } catch {
    // The check only warns; the engine runs without it.
  }
}
