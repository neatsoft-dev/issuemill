import { type } from "arktype"
import { AccountName } from "./account.ts"
import { HoldReason, storable } from "./pause.ts"

/** The project of a session in the code root itself. */
export const WORKSPACE = `workspace`

/** The project of a session outside the code root. */
export const OTHER = `other`

/**
 * The short project name of a run: the repository name of its issue (`acme/shop#12` is `shop`),
 * else the folder under `root`, the code root (`ENGINE_CODE_ROOT`), in `cwd`, where a worktree
 * under `worktrees/<repo>/` counts as `<repo>`. `root` itself is {@link WORKSPACE}; a `cwd` outside
 * it, or any `cwd` when `root` is empty, is {@link OTHER}.
 */
export function projectOf(
  issue: string | null,
  cwd: string,
  root: string,
  projects?: ReadonlyMap<string, string>,
): string {
  const repo = issue?.match(/^[\w.-]+\/([\w.-]+)#\d+$/)?.[1]
  if (repo) return repo
  const base = root.replace(/\/+$/, ``)
  if (base === `` || (cwd !== base && !cwd.startsWith(`${base}/`))) return OTHER
  const rest = cwd.slice(base.length).split(`/`).filter(Boolean)
  const folder = rest[0] === `worktrees` ? rest[1] : rest[0]
  return folder ? projects?.get(folder) ?? folder : WORKSPACE
}

/**
 * The short project name of a Claude Code project folder slug, the session's `cwd` with every
 * character but a letter or a digit turned into `-` (`-home-u-code-shop` under the code root
 * `/home/u/code`). A slug cannot tell a dash in a name from a folder break, so the longest name in
 * `known` that the rest equals or starts with, followed by a dash, wins; with none, the rest up to
 * its first dash. No slug, or one outside `root`, is {@link OTHER}.
 */
export function projectOfSlug(slug: string | null, known: readonly string[], root: string): string {
  const base = root.replace(/\/+$/, ``).replace(/[^A-Za-z0-9]/g, `-`)
  if (slug === null || base === `` || (slug !== base && !slug.startsWith(`${base}-`))) return OTHER
  let rest = slug.slice(base.length).replace(/^-/, ``)
  if (rest === ``) return WORKSPACE
  if (rest.startsWith(`worktrees-`)) rest = rest.slice(`worktrees-`.length)
  const match = [...known]
    .sort((a, b) => b.length - a.length)
    .find((name) => {
      const dashed = name.replaceAll(`.`, `-`)
      return rest === dashed || rest.startsWith(`${dashed}-`)
    })
  return match ?? rest.split(`-`)[0]
}

/**
 * A project's name as an address may carry it: 1 to 100 letters, digits, `_`, `.` or `-`, the
 * characters and the length of a GitHub repository's name ({@link projectOf} reads no other), so
 * every name {@link RepositoryName} registers has a page.
 */
export const ProjectName = type(/^[\w.-]{1,100}$/)

/**
 * A name "Add project" registers as `<owner>/<name>`, the old engine's `PROJECT_NAME`: letters,
 * digits, `_`, `.` and `-`, up to 100, never starting with `.` or `-`, so it is never `.`, `..` or
 * a command-line option. The same rule picks the folders the mirror records as checkouts.
 */
export const RepositoryName = type(/^[A-Za-z0-9_][\w.-]{0,99}$/)

/**
 * The payload of `engine.project.add`: the repository name and the account its runs sign in
 * as (`account.ts`). Any other key is refused.
 */
export const AddProjectBody = type({ "+": `reject`, name: RepositoryName, account: AccountName })

/**
 * Why "Add project" refused a name, each with its own words on screen: not a
 * {@link RepositoryName}, registered already (by the old engine or here), or no checkout of
 * `<owner>/<name>` on this machine as the mirror last saw it.
 */
export type ProjectAddErrorCode =
  | `PROJECT_NAME_INVALID`
  | `PROJECT_EXISTS`
  | `PROJECT_NO_CHECKOUT`

/**
 * What a name would come to if added now: `free` to add, `exists`, or `no_checkout`. A registered
 * name is `exists` whether or not it has a checkout, so "Nothing changed" is the first answer.
 */
export type ProjectCheck = `free` | `exists` | `no_checkout`

/** The audit kind of a registration. */
export const PROJECT_ADDED_EVENT = `project.added`

/** The audit kind of a lead limit set from the API; its details are `{ project, old, new }`. */
export const LEAD_LIMIT_SET_EVENT = `project.lead_limit_set`

/**
 * The most lead runs one project may have going at once: the old engine's
 * `AGENT_RUN_MAX_PROJECT_LEADS`, 10 by default. 0 removes the project cap.
 */
export const MAX_PROJECT_LEADS = 10

/**
 * The payload of `engine.project.lead-limit` without its `name` (docs/engine-projects.md): the new
 * `value`, a whole number from 0 to {@link MAX_PROJECT_LEADS}, and the limit the page showed as
 * `expected`, any whole number from 0, so a page that shows a mirrored limit above the maximum can
 * still lower it. Any other key is refused.
 */
export const LeadLimitBody = type({
  "+": `reject`,
  value: type(`number.integer`).atLeast(0).atMost(MAX_PROJECT_LEADS),
  expected: type(`number.integer`).atLeast(0),
})

/** What a lead limit set answers: the limit now, the one before, and the project's runs going now. */
export interface LeadLimitChange {
  name: string
  leadLimit: number
  /** The limit before this call; the same as `leadLimit` when the call changed nothing. */
  previous: number
  /** Its runs going now; above `leadLimit`, they finish and no new one starts. */
  running: number
}

/**
 * Why a lead limit set was refused: a body that is no {@link LeadLimitBody}, or a limit that is not
 * the `expected` one any more (`details.current` holds it).
 */
export type LeadLimitErrorCode = `LEAD_LIMIT_INVALID` | `LEAD_LIMIT_CHANGED`

/** The audit kind of a project set live or back to shadow; its details are `{ project, old, new }`. */
export const PROJECT_LIVE_SET_EVENT = `project.live_set`

/**
 * The payload of `engine.project.live` without its `name` (docs/engine-projects.md): `live` is
 * true to let the new engine start runs in the project, false to put it back in shadow mode. Any
 * other key is refused.
 */
export const ProjectLiveBody = type({ "+": `reject`, live: `boolean` })

/** What a live set answers: whether the project is live now, and whether it was before. */
export interface ProjectLiveChange {
  name: string
  live: boolean
  /** Before this call; the same as `live` when the call changed nothing. */
  previous: boolean
}

/** Why a live set was refused: besides `name`, a body that is no {@link ProjectLiveBody}. */
export type ProjectLiveErrorCode = `PROJECT_LIVE_INVALID`

/** The audit kind of a project's cloud runs turned on or off; its details are `{ project, old, new }`. */
export const PROJECT_CLOUD_SET_EVENT = `project.cloud_set`

/**
 * The payload of `engine.project.cloud` without its `name`: `cloud` is true to allow cloud runs
 * in the project, false to turn them off. Any other key is refused.
 */
export const ProjectCloudBody = type({ "+": `reject`, cloud: `boolean` })

/** What a cloud set answers: whether cloud runs are enabled now, and whether they were before. */
export interface ProjectCloudChange {
  name: string
  cloud: boolean
  /** Before this call; the same as `cloud` when the call changed nothing. */
  previous: boolean
}

/** Why a cloud set was refused: besides `name`, a body that is no {@link ProjectCloudBody}. */
export type ProjectCloudErrorCode = `PROJECT_CLOUD_INVALID`

/**
 * The audit kind of a project's check rule set; its details are `{ project, old, new }`, each a
 * {@link ProjectChecks}.
 */
export const PROJECT_CHECKS_SET_EVENT = `project.checks_set`

/** The most required checks a project lists, and the longest name of one. */
export const REQUIRED_CHECKS_MAX = 20
export const CHECK_NAME_MAX = 200

/** The longest deno task name accepted for `trunkCheck`. */
export const TRUNK_CHECK_MAX = 64

/**
 * A deno task name for trunk-based landings: 1 to 64 ASCII characters starting with a letter or
 * digit, so it can never be read as an option or carry whitespace, control characters or shell
 * metacharacters.
 */
export const TrunkCheckName = type(/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,63}$/)

/** One required check's name: a check run's name or a status's context, as GitHub shows it. */
export const CheckName = type(`string`).atLeastLength(1).atMostLength(CHECK_NAME_MAX)
  .narrow((name) => storable(name) && !/\p{Cc}/u.test(name) && name.trim() === name)

/**
 * The payload of `engine.project.checks` without its `name` (docs/engine-projects.md, "Set a
 * project's checks"): `required` are the checks a pull request's head must have green by name
 * before merge on green merges it, at most {@link REQUIRED_CHECKS_MAX}; `withoutCi` lets a head
 * with no checks at all merge, for a project with no CI; `merging`, when sent, switches merge on
 * green for the project, and when left out keeps the switch as it is. Any other key is refused.
 */
export const ProjectChecksBody = type({
  "+": `reject`,
  required: CheckName.array().atMostLength(REQUIRED_CHECKS_MAX),
  withoutCi: `boolean`,
  "merging?": `boolean`,
})

/** A project's check rule (docs/queue-merge.md, "Merge on green"). */
export interface ProjectChecks {
  required: string[]
  withoutCi: boolean
  /** Whether merge on green merges its green, gate-passed PRs; off on a new project. */
  merging: boolean
  /** CLI trial. Only present on projects merging all ready PRs per green main. */
  mergeAll?: boolean
  /** Only a person may merge a PR, including release bumps. */
  manualOnly?: boolean
  /** Restart a failed push build on the default branch once on a known passing fault. */
  restartMain?: boolean
  /** Whether leads reserve files they plan to change and see overlapping reservations. */
  reserveFiles?: boolean
  /** The checks that stay red until a person approves the head; only present when it has some. */
  approvals?: string[]
  /** The deno task name for trunk-based landings; only present when set. */
  trunkCheck?: string
}

/** What a checks set answers: the project's rule now, and the one before. */
export interface ProjectChecksChange extends ProjectChecks {
  name: string
  /** Before this call; the same as the rule when the call changed nothing. */
  previous: ProjectChecks
}

/** Why a checks set was refused: besides `name`, a body that is no {@link ProjectChecksBody}. */
export type ProjectChecksErrorCode = `PROJECT_CHECKS_INVALID`

/** The audit kind of a project stop set or cleared; its details are `{ project, old, new }`. */
export const PROJECT_STOP_SET_EVENT = `project.stop_set`

/**
 * The payload of `engine.project.stop` without its `name` (docs/engine-projects.md, "Stop a
 * project"): `value` is the reason to stop the project for, as a pause's reason, or `null` to
 * clear the stop. `expected` is the reason the caller last saw, `null` for none, compared exactly.
 * Any other key is refused.
 */
export const ProjectStopBody = type({
  "+": `reject`,
  value: HoldReason.or(`null`),
  expected: `string | null`,
})

/** What a stop set answers: the project's stop reason now and the one before, `null` for none. */
export interface ProjectStopChange {
  name: string
  /** Why the project is stopped now; `null` when it is not. */
  reason: string | null
  /** The reason before this call; the same as `reason` when the call changed nothing. */
  previous: string | null
}

/**
 * Why a stop set was refused: besides `name`, a body that is no {@link ProjectStopBody}, or a
 * reason that is not the `expected` one any more (`details.current` holds it, `null` for none).
 */
export type ProjectStopErrorCode = `PROJECT_STOP_INVALID` | `PROJECT_STOP_CHANGED`

/**
 * The projects that get a page: every project with a run, a queue item, a stored lead limit or a
 * registration, most runs first, then by name. Work in the code root `root` itself and outside it
 * has no page of its own.
 */
export function projectNames(
  runs: readonly { issue: string | null; cwd: string }[],
  queueIssues: readonly string[],
  registered: readonly string[],
  root: string,
  projects?: ReadonlyMap<string, string>,
  resolve: (name: string) => string = (name) => name,
): string[] {
  const counts = new Map<string, number>()
  for (const run of runs) {
    const raw = projectOf(run.issue, run.cwd, root, projects)
    const name = raw === WORKSPACE || raw === OTHER ? raw : resolve(raw)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  for (
    const name of [
      ...queueIssues.map((issue) => resolve(projectOf(issue, ``, ``))),
      ...registered.map((name) => resolve(name)),
    ]
  ) {
    counts.set(name, counts.get(name) ?? 0)
  }
  counts.delete(WORKSPACE)
  counts.delete(OTHER)
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name)
}

/** How a project's name reads on screen. */
export function projectLabel(name: string): string {
  return name === WORKSPACE ? `Other sessions` : name === OTHER ? `Outside the code folder` : name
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

/** A pull request the page links: only `https://github.com/<owner>/<repo>/pull/<n>`. */
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)$/

/** A PR address as `repo#n` with its link, or `null` when it is not a GitHub pull request. */
export function prLink(url: string): { href: string; label: string } | null {
  const match = PR_URL.exec(url)
  return match ? { href: url, label: `${match[1]}#${match[2]}` } : null
}
