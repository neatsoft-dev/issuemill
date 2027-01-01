/**
 * The "Add project" page's words. English only, as other Issuemill screens still are
 * (`limits-text.ts`): the page joins the `app` catalog when it is translated, as a project's page
 * did (`Project.*`).
 *
 * @module
 */
export const PROJECT_ADD_TEXT = {
  title: `Add project`,
  back: `Projects`,
  label: `Repository name`,
  placeholder: `shop`,
  hint:
    `A GitHub repository with a checkout on this machine. Automation is off by default. Turn it on to allow new runs and automatic merges.`,
  account: `Account`,
  accountHint: `Its runs sign in as this account, and count against its limits.`,
  groupHint: `The project joins the account's group, and is offered only that group's accounts.`,
  accountsLoading: `Reading the accounts on this machine…`,
  // None says "Try again": the button under it does.
  accountsRefused: `The accounts on this machine were not read: the server refused to show them.`,
  accountsOffline: `The accounts on this machine were not read: this device is offline.`,
  accountsUnreachable:
    `The accounts on this machine were not read: the server could not be reached, or it failed.`,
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
  pickAccount: `Choose the account its runs sign in as.`,
  openProject: (name: string) => `Open ${name}`,
  openProjects: `Open Projects`,
} as const

/** Why a name was refused, or why the add did not go through. */
export type ProjectAddErrorKind =
  | `invalid`
  | `exists`
  | `no_checkout`
  | `offline`
  | `failed`
  | `added`
  | `unknown`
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
      return `There's no checkout of ${name} on this machine. Check the name, or clone the repository first.`
    case `offline`:
      return PROJECT_ADD_TEXT.offline
    case `failed`:
      return PROJECT_ADD_TEXT.failed
    case `added`:
      return `The server's answer didn't arrive, but ${name} is a project now.`
    case `unknown`:
      return `The server's answer didn't arrive, so ${name} may have been added. Check Projects before you try again.`
    case `no_account`:
      return PROJECT_ADD_TEXT.pickAccount
    case `not_signed_in`:
      return `That account has no sign-in on this machine any more. Choose another one.`
    case `no_group`:
      return `That account belongs to no group yet. Assign it to one on Limits, or choose another.`
  }
}

/**
 * Why the accounts were not read: the server refused, or it was not reached, which on a device
 * with no network is the device's doing.
 */
export function accountsFailedMessage(
  failure: `refused` | `unreachable`,
  offline: boolean,
): string {
  if (failure === `refused`) return PROJECT_ADD_TEXT.accountsRefused
  return offline ? PROJECT_ADD_TEXT.accountsOffline : PROJECT_ADD_TEXT.accountsUnreachable
}

/** The toast after an add, wherever the person is by then. */
export const projectAddedMessage = (name: string): string =>
  `Added ${name}. Turn on Automation to allow new runs and automatic merges.`
