/**
 * The "Add project" page's words. English only, as the rest of Ringmaster's screens
 * (`engine-overview-text.ts`): the page joins the catalogs when Ringmaster is translated.
 *
 * @module
 */
import { PROJECT_OWNER } from "@domain/engine"

export const PROJECT_ADD_TEXT = {
  title: `Add project`,
  back: `Projects`,
  label: `Repository name`,
  placeholder: `pursekin`,
  hint:
    `A GitHub repository with a checkout on this machine. It starts with lead limit 0, so the lead does nothing there until you raise it.`,
  account: `Claude account`,
  accountHint: `Its runs sign in as this account, and count against its limits.`,
  groupHint: `The project joins the account's group, and is offered only that group's accounts.`,
  accountInGroup: (account: string, group: string) => `${account} · ${group}`,
  accountsLoading: `Reading the accounts on this machine…`,
  // Without the API's words: for a server fault they end in "Try again", which the button says.
  accountsFailed: `The accounts on this machine were not read.`,
  retry: `Try again`,
  noAccounts:
    `No account of your groups has a sign-in on this machine. Run claude-as <name> --setup, assign it to a group on Limits, then reload this page.`,
  submit: `Add project`,
  submitting: `Adding…`,
  cancel: `Cancel`,
  offlineTitle: `You're offline`,
  offline: `Connect to add a project.`,
  invalid:
    `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`,
  failed: `The project was not added. Try again.`,
  pickAccount: `Choose the Claude account its runs sign in as.`,
} as const

/** Why a name was refused, or why the add did not go through. */
export type ProjectAddErrorKind =
  | `invalid`
  | `exists`
  | `no_checkout`
  | `offline`
  | `failed`
  | `no_account`
  | `not_signed_in`
  | `no_group`

/** A refusal and the name it is about, as typed when it was refused. */
export interface ProjectAddError {
  kind: ProjectAddErrorKind
  name: string
}

/** The kinds the name field owns; the others show under the form. */
export const FIELD_ERRORS: readonly ProjectAddErrorKind[] = [`invalid`, `exists`, `no_checkout`]

/** The refusals that belong to the account chips, shown under them and tied to each one. */
export const ACCOUNT_ERRORS: readonly ProjectAddErrorKind[] = [
  `no_account`,
  `not_signed_in`,
  `no_group`,
]

/** What a refusal says, with its name in it. */
export function projectAddMessage({ kind, name }: ProjectAddError): string {
  switch (kind) {
    case `invalid`:
      return PROJECT_ADD_TEXT.invalid
    case `exists`:
      return `${name} is already a project. Nothing changed.`
    case `no_checkout`:
      return `There's no checkout of ${PROJECT_OWNER}/${name} on this machine. Check the name, or clone the repository first.`
    case `offline`:
      return PROJECT_ADD_TEXT.offline
    case `failed`:
      return PROJECT_ADD_TEXT.failed
    case `no_account`:
      return PROJECT_ADD_TEXT.pickAccount
    case `not_signed_in`:
      return `That account has no sign-in on this machine any more. Choose another one.`
    case `no_group`:
      return `That account belongs to no group yet. Assign it to one on Limits, or choose another.`
  }
}

/** The toast after an add, before the person lands on the project's page. */
export const projectAddedMessage = (name: string): string =>
  `Added ${name}. The lead starts no runs here until you raise its lead limit.`
