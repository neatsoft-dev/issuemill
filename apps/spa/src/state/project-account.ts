/**
 * The account of a project's page (spy4x/ringmaster#358): picked from the accounts the
 * host has a sign-in for, saved at once with the account it replaces as `expected`.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { ProjectAccountChange, ProjectGroupChange } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { appText } from "../i18n.ts"
import { callCommand } from "../modules.ts"
import { engineOverviewStore } from "./engine-overview.ts"
import { refusal } from "./project-actions.ts"

export interface ProjectAccountDependencies {
  /** The command `engine.project.account`; a refusal rejects with `RealtimeRequestError`. */
  setAccount: (
    project: string,
    body: { value: string; expected: string },
  ) => Promise<ProjectAccountChange>
  /** The command `engine.project.group`; a refusal rejects with `RealtimeRequestError`. */
  setGroup: (
    project: string,
    body: { group: string; account: string; expected: string | null },
  ) => Promise<ProjectGroupChange>
  /** The account the API confirmed, for the page's own read to show. */
  applied: (project: string, account: string) => void
}

export const projectAccountHttp: ProjectAccountDependencies = {
  setAccount: (project, body) => callCommand(`engine.project.account`, { name: project, ...body }),
  setGroup: (project, body) => callCommand(`engine.project.group`, { name: project, ...body }),
  applied: (project, name) => {
    const store = engineOverviewStore
    if (store.scope.peek() !== project) return
    store.saved()
    const overview = store.overview.peek()
    if (!overview?.account) return
    const offered = overview.account.offered
    store.overview.value = {
      ...overview,
      account: { ...overview.account, name, signedIn: offered.includes(name), problem: null },
    }
  },
}

/** An account change that landed; `already` when it was that account already, set elsewhere. */
export interface AccountOutcome {
  from: string
  to: string
  already: boolean
}

/**
 * The account of one project's page, made when the page opens and disposed when it closes. `set`
 * shows the picked account at once and saves it over `known`, the account the page shows. A pick
 * while a save is on its way is refused, so two saves never race. A 409 shows the account now and
 * the API's words; any other refusal puts the page's account back with the words of
 * {@link refusal}, `failed` being its fallback. Once disposed, a save still on its way resolves
 * with `null`.
 */
export function createProjectAccount(
  project: string,
  dependencies: ProjectAccountDependencies = projectAccountHttp,
  failed: string = appText(`Project.accountFailed`),
) {
  /** The account shown while a change is on its way; `null` shows the page's read. */
  const value = signal<string | null>(null)
  /** Why the last change was not saved, or `null`. */
  const message = signal<string | null>(null)
  let disposed = false

  /** Saves `next` over `known`; resolves with what landed, or `null` when nothing did. */
  async function set(next: string, known: string): Promise<AccountOutcome | null> {
    if (value.peek() !== null || next === known) return null
    message.value = null
    value.value = next
    try {
      const change = await dependencies.setAccount(project, { value: next, expected: known })
      dependencies.applied(project, change.account)
      if (disposed) return null
      return { from: known, to: change.account, already: change.previous === change.account }
    } catch (cause) {
      const current = cause instanceof RealtimeRequestError && cause.code === `conflict`
        ? (cause.details as { current?: unknown } | undefined)?.current
        : undefined
      if (typeof current === `string`) dependencies.applied(project, current)
      message.value = refusal(cause, failed).message
      return null
    } finally {
      value.value = null
    }
  }

  /**
   * Puts a project of no group on `account` of `group`; the page's next read shows it there.
   * Resolves with the change, or `null` when nothing landed, with the words of {@link refusal}.
   */
  async function assign(group: string, account: string): Promise<ProjectGroupChange | null> {
    if (value.peek() !== null) return null
    message.value = null
    value.value = `${group} ${account}`
    try {
      const change = await dependencies.setGroup(project, { group, account, expected: null })
      return disposed ? null : change
    } catch (cause) {
      message.value = refusal(cause, failed).message
      return null
    } finally {
      value.value = null
    }
  }

  /** Closes the page's account: a save still on its way reports nothing. */
  function dispose(): void {
    disposed = true
  }

  return { value, message, set, assign, dispose }
}

export type ProjectAccount = ReturnType<typeof createProjectAccount>
