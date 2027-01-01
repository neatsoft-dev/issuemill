/**
 * The account a project runs on (docs/engine-projects.md, "Set the account"): a profile name.
 * A Claude Code account signs in with a token file `~/.config/claude-<name>/token` on the
 * engine's host, the file `claude-as <name> --setup` writes, or an Anthropic API key in
 * `~/.config/claude-<name>/api-key`.
 * Only the name travels; the sign-in never leaves the host's file and the run's own process.
 *
 * @module
 */
import { type } from "arktype"
import type { Provider } from "./provider.ts"

/**
 * A profile name: lowercase letters, digits and `-`, 1 to 40, never starting with `-`, so it is
 * never an option and never leaves its `claude-<name>` folder in a path.
 */
export const AccountName = type(/^[a-z0-9][a-z0-9-]{0,39}$/)

/** Legacy account for historical rows. New launches require a binding or an explicit name. */
export const DEFAULT_ACCOUNT = `personal`

/** The longest command a Claude account may have, in characters. */
export const ACCOUNT_COMMAND_MAX = 200

/**
 * The command the usage ping runs as a Claude Code account, such as `claude-as personal`
 * (docs/queue-dispatch.md, "Accounts"); runs do not use it: 1 to {@link ACCOUNT_COMMAND_MAX} characters with something
 * besides spaces, and no control character. It is split on spaces into the program and its
 * arguments ({@link commandArgv}), never run by a shell.
 */
export const AccountCommand = type(`string <= ${ACCOUNT_COMMAND_MAX}`).narrow((text, ctx) =>
  (text.trim() !== `` && !/\p{Cc}/u.test(text)) ||
  ctx.mustBe(`a command of printable characters`)
)

/** The program and arguments of an {@link AccountCommand}: its words between spaces. */
export const commandArgv = (command: string): string[] => command.split(` `).filter(Boolean)

/** Only an explicit API key may bypass the subscription launcher. */
export function claudeCommand(account: string | undefined, apiKey = false): string[] {
  if (AccountName(account) instanceof type.errors || !account) {
    throw new Error(`Missing or invalid Claude account`)
  }
  return apiKey ? [`claude`] : [`claude-as`, account]
}

/** Stored commands predate named launches. Never execute a different profile or extra arguments. */
export function matchesClaudeAccount(account: string, command: string[] | null): boolean {
  return !(AccountName(account) instanceof type.errors) &&
    (command === null ||
      (command.length === 2 && command[0] === `claude-as` && command[1] === account))
}

/**
 * The account `project` runs on, given the set ones by project, or `null` when it has none: such a
 * project belongs to no group and runs nothing (docs/engine-projects.md, "Groups").
 */
export const accountOf = (accounts: ReadonlyMap<string, string>, project: string): string | null =>
  accounts.get(project) ?? null

/** The audit kind of a project account set from the API; details are `{ project, old, new }`. */
export const PROJECT_ACCOUNT_SET_EVENT = `project.account_set`

/**
 * The payload of `engine.project.account` without its `name`: the new account as `value`, and the
 * one the page showed as `expected`, compared exactly. Any other key is refused.
 */
export const AccountBody = type({ "+": `reject`, value: AccountName, expected: `string` })

/** What an account set answers: the project's account now and the one before. */
export interface ProjectAccountChange {
  name: string
  account: string
  /** The account before this call; the same as `account` when the call changed nothing. */
  previous: string
}

/**
 * Why an account set or an add was refused: a value that is no {@link AccountName}, an account
 * with no sign-in on the host, or an account that is not the `expected` one any more
 * (`details.current` holds it).
 */
export type AccountErrorCode =
  | `ACCOUNT_INVALID`
  | `ACCOUNT_NOT_SIGNED_IN`
  | `ACCOUNT_CHANGED`
  | AccountGroupErrorCode

/**
 * Why a group write or an account set was refused: a payload that is no group body, a group the
 * person is no member of (or that does not exist), a group that is not the `expected` one any
 * more, an account of another group than the project's, an account or a project that belongs to
 * no group yet, and an account a project is still on.
 */
export type AccountGroupErrorCode =
  | `GROUP_INVALID`
  | `GROUP_NOT_FOUND`
  | `GROUP_CHANGED`
  | `ACCOUNT_OTHER_GROUP`
  | `ACCOUNT_NO_GROUP`
  | `PROJECT_NO_GROUP`
  | `ACCOUNT_IN_USE`

/** A group as the pages name it. */
export interface GroupRef {
  id: string
  name: string
}

/** A group the person is a member of, with its accounts the host has a sign-in for, by name. */
export interface GroupChoice extends GroupRef {
  accounts: string[]
  /** The coding agent of each of `accounts`, by name; absent from an older server. */
  agents?: Record<string, Provider>
}

/**
 * What one person may see and change: the live groups they are a member of, and whether they also
 * see what belongs to no group yet (an administrator, who assigns it). `null` where a scope is
 * taken stands for the host itself (the engine and its command line), which sees everything.
 */
export interface GroupScope {
  groups: ReadonlySet<string>
  unassigned: boolean
}

/** Whether `scope` sees what belongs to `group` (`null`: no group). A `null` scope sees all. */
export function inScope(scope: GroupScope | null, group: string | null): boolean {
  if (scope === null) return true
  return group === null ? scope.unassigned : scope.groups.has(group)
}

/** The audit kind of an account assigned or moved to a group; details `{ account, old, new }`. */
export const ACCOUNT_GROUP_SET_EVENT = `account.group_set`

/** The audit kind of an account's command set or cleared; details `{ account, old, new }`. */
export const ACCOUNT_COMMAND_SET_EVENT = `account.command_set`

/**
 * The audit kind of one account paused or resumed; details `{ account, old, new, oldUntil, until }`,
 * the reasons and the ends.
 */
export const ACCOUNT_PAUSE_SET_EVENT = `account.pause_set`

/**
 * The audit kind of a project moved to a group; details `{ project, old, new, oldAccount,
 * newAccount }`, the groups by id.
 */
export const PROJECT_GROUP_SET_EVENT = `project.group_set`

const GroupId = type(`string.uuid`)

/**
 * The payload of `engine.account.group`: the account, the group it moves to, and the group the
 * page showed as `expected` (`null`: none). Any other key is refused.
 */
export const AccountGroupBody = type({
  "+": `reject`,
  account: AccountName,
  group: GroupId,
  expected: GroupId.or(`null`),
})

/**
 * The payload of `engine.project.group` without its `name`: the group it moves to, the account of
 * that group it runs on there, and the group the page showed as `expected` (`null`: none).
 */
export const ProjectGroupBody = type({
  "+": `reject`,
  group: GroupId,
  account: AccountName,
  expected: GroupId.or(`null`),
})

/** What `engine.account.group` answers: the account's group now and the one before. */
export interface AccountGroupChange {
  account: string
  group: string
  /** The group before this call, `null` for none; equal to `group` when nothing changed. */
  previous: string | null
}

/** What `engine.project.group` answers: the project's group and account now and before. */
export interface ProjectGroupChange {
  name: string
  group: string
  account: string
  /** The group before this call, `null` for none; equal to `group` when nothing changed. */
  previous: string | null
  /** The account before this call, `null` for none. */
  previousAccount: string | null
}

/** Why nothing of a project starts while it has no account, so no group: it never falls back. */
export const noAccount = (project: string): string =>
  `Project ${project} belongs to no group and has no account`

/** Why nothing of a project starts while its group is deleted: it runs again once it moves. */
export const groupDeleted = (group: string): string => `Group ${group} was deleted`

/** Why nothing of a project starts while its account belongs to another group than it does. */
export const accountOutsideGroup = (account: string): string =>
  `Account ${account} does not belong to the project's group`

/**
 * Why nothing of a project starts while its account has no sign-in on the host, with the cause
 * when the host's reader names one (never the sign-in file's value).
 */
export const noSignIn = (account: string, cause?: string): string =>
  `No sign-in for account ${account}${cause ? `: ${cause}` : ``}`

/** One account's usage, as the Limits page shows it. */
export interface AccountUsage {
  name: string
  /** Whether the host has a sign-in for it now. */
  signedIn: boolean
  /** The coding agent it is signed in to, while signed in; absent otherwise and from an older server. */
  provider?: Provider
  /** The group it belongs to; `null` while none, when it is offered to no project. */
  group: GroupRef | null
  /** The projects on it, in the projects' order. */
  projects: string[]
  /** Its fresh usage in percent and when it was read, ISO 8601. */
  usage: {
    session: number
    weekly: number
    readAt: string
    /** When weekly usage was read, ISO 8601. Null if unknown, absent from older servers. */
    weeklyReadAt?: string | null
  } | null
  /**
   * The hold on it now, with its end, ISO 8601; `null` for none. `failures`: a hold after two
   * failed lead runs, else a limit refusal's; `signIn`: its provider refused the sign-in.
   */
  hold: { until: string; reason: string; failures: boolean; signIn: boolean } | null
  /**
   * The owner's pause on it now, with its end, ISO 8601 (`null`: until resumed); `null` when not
   * paused, absent from an older server.
   */
  pause?: { reason: string; until: string | null } | null
  /** Its runs, merged PRs and spend today and in 7 days; absent from an older server: no line. */
  stats?: AccountStats
  /**
   * Its weekly window from the stored reading of any age ({@link accountWeek}); `null` while the
   * reset is unknown or more than a week ahead, absent from an older server: no line.
   */
  week?: AccountWeek | null
}

/**
 * One account's weekly window: when it resets, ISO 8601, the percent of the week's quota left
 * (rounded) and the pace the ranking reads ({@link weeklyPace}): above 0 while it lags behind.
 */
export interface AccountWeek {
  resetsAt: string
  left: number
  pace: number
}

/**
 * One account's activity on the engine day of the read (`…Today`) and in the 7 × 24 hours before
 * it (`…7`): both engines' runs started, the distinct merged PRs its new-engine runs name, by when
 * they merged, and what its runs cost in micros, each at its cost or, without one, at its estimate.
 */
export interface AccountStats {
  runsToday: number
  runs7: number
  mergedToday: number
  merged7: number
  spendTodayMicros: number
  spend7Micros: number
}
