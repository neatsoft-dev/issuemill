/**
 * The Claude account a project runs on (docs/engine-projects.md, "Set the account"): a profile
 * name with a token file `~/.config/claude-<name>/token` on the engine's host, the file
 * `claude-as <name> --setup` writes. Only the name travels; the token never leaves the host's file
 * and the run's own process.
 *
 * @module
 */
import { type } from "arktype"

/**
 * A profile name: lowercase letters, digits and `-`, 1 to 40, never starting with `-`, so it is
 * never an option and never leaves its `claude-<name>` folder in a path.
 */
export const AccountName = type(/^[a-z0-9][a-z0-9-]{0,39}$/)

/** The account of a project with none set, and of a run that belongs to no project. */
export const DEFAULT_ACCOUNT = `personal`

/**
 * The one account whose usage is also read without a run: its weekly usage, through the host's
 * default `claude` login with no token, which is assumed to be `personal`. A setup token cannot
 * read limits, so the other accounts' usage comes only from their runs, and unknown usage holds
 * only this account (docs/engine-queue.md, "Accounts").
 */
export const USAGE_ACCOUNT = DEFAULT_ACCOUNT

/** The account `project` runs on, given the set ones by project: its own, else `personal`. */
export const accountOf = (accounts: ReadonlyMap<string, string>, project: string): string =>
  accounts.get(project) ?? DEFAULT_ACCOUNT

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
export type AccountErrorCode = `ACCOUNT_INVALID` | `ACCOUNT_NOT_SIGNED_IN` | `ACCOUNT_CHANGED`

/** Why nothing of a project starts while its account has no sign-in on the host. */
export const noSignIn = (account: string): string => `No sign-in for account ${account}`

/** Session usage at or above this percent stops every start of its account, in a live pass. */
export const SESSION_STOP = 90
/** Weekly usage at or above this percent stops every start of its account, in a live pass. */
export const WEEKLY_STOP = 95

/** One account's usage, as the Limits page shows it. */
export interface AccountUsage {
  name: string
  /** Whether the host has a non-empty token file for it now. */
  signedIn: boolean
  /** The projects on it, in the projects' order. */
  projects: string[]
  /** Its last usage reading in percent and when, ISO 8601; `null` before the first one. */
  usage: { session: number; weekly: number; readAt: string } | null
  /** The limit refusal that holds it now, with its end, ISO 8601; `null` for none. */
  hold: { until: string; reason: string } | null
}
