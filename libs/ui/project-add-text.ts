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
  placeholder: `financy`,
  hint:
    `A GitHub repository with a checkout on this machine. It starts with lead limit 0, so the lead does nothing there until you raise it.`,
  submit: `Add project`,
  submitting: `Adding…`,
  cancel: `Cancel`,
  offlineTitle: `You're offline`,
  offline: `Connect to add a project.`,
  invalid:
    `Use the repository name only: letters, digits, dots, dashes and underscores, up to 100 characters.`,
  failed: `The project was not added. Try again.`,
} as const

/** Why a name was refused, or why the add did not go through. */
export type ProjectAddErrorKind = `invalid` | `exists` | `no_checkout` | `offline` | `failed`

/** A refusal and the name it is about, as typed when it was refused. */
export interface ProjectAddError {
  kind: ProjectAddErrorKind
  name: string
}

/** The kinds the name field owns; the others show under the form. */
export const FIELD_ERRORS: readonly ProjectAddErrorKind[] = [`invalid`, `exists`, `no_checkout`]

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
  }
}

/** The toast after an add, before the person lands on the project's page. */
export const projectAddedMessage = (name: string): string =>
  `Added ${name}. The lead starts no runs here until you raise its lead limit.`
