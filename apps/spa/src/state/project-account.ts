/**
 * The group of a project's page: picked from the permitted live groups (including empty ones),
 * confirmed by button, and saved with the group it replaces as `expected`.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { ProjectGroupChange } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { appText } from "../i18n.ts"
import { callCommand } from "../modules.ts"
import { engineOverviewStore } from "./engine-overview.ts"
import { refusal } from "./project-actions.ts"

export interface ProjectGroupDependencies {
  /** The command `engine.project.group`; a refusal rejects with `RealtimeRequestError`. */
  setGroup: (
    project: string,
    body: { group: string; expected: string | null },
  ) => Promise<ProjectGroupChange>
  /** Updates the page's read after a confirmed move or conflict. */
  applied: (project: string, groupId: string | null) => void
  /** Refreshes the page's overview so `problem` and group names match the server. */
  refresh: () => void
}

export const projectGroupHttp: ProjectGroupDependencies = {
  setGroup: (project, body) => callCommand(`engine.project.group`, { name: project, ...body }),
  applied: (project, groupId) => {
    const store = engineOverviewStore
    if (store.scope.peek() !== project) return
    store.saved()
    const overview = store.overview.peek()
    if (!overview?.account) return
    const next = groupId === null
      ? null
      : overview.account.groups.find((item) => item.id === groupId) ?? null
    store.overview.value = {
      ...overview,
      account: {
        ...overview.account,
        group: next ? { id: next.id, name: next.name } : overview.account.group,
        deletedGroup: groupId === null ? overview.account.deletedGroup : null,
      },
    }
  },
  refresh: () => void engineOverviewStore.refresh(),
}

/** A group move that landed; `conflict` distinguishes a 409 from a transient refusal. */
export interface GroupMoveResult {
  change: ProjectGroupChange | null
  conflict: boolean
}

/**
 * The group control of one project's page, made when the page opens and disposed when it closes.
 * `set` saves `group` over `expected`. A second call while one is in flight is ignored so two
 * saves never race. A 409 conflict refreshes the overview and returns `{ change: null, conflict:
 * true }`. Once disposed, a save still in flight reports nothing.
 */
export function createProjectGroup(
  project: string,
  dependencies: ProjectGroupDependencies = projectGroupHttp,
  failed: string = appText(`Project.groupFailed`),
) {
  /** The target group id while a move is in flight; `null` when idle. */
  const value = signal<string | null>(null)
  /** Why the last move was not saved, or `null`. */
  const message = signal<string | null>(null)
  let disposed = false

  /** Moves `project` to `group` over `expected`. */
  async function set(group: string, expected: string | null): Promise<GroupMoveResult> {
    if (value.peek() !== null) return { change: null, conflict: false }
    message.value = null
    value.value = group
    try {
      const change = await dependencies.setGroup(project, { group, expected })
      dependencies.applied(project, change.group)
      dependencies.refresh()
      return disposed ? { change: null, conflict: false } : { change, conflict: false }
    } catch (cause) {
      const conflict = cause instanceof RealtimeRequestError && cause.code === `conflict`
      if (conflict) dependencies.refresh()
      if (!disposed) message.value = refusal(cause, failed).message
      return { change: null, conflict }
    } finally {
      value.value = null
    }
  }

  /** Closes the page's group control: a save still in flight reports nothing. */
  function dispose(): void {
    disposed = true
  }

  return { value, message, set, dispose }
}

export type ProjectGroup = ReturnType<typeof createProjectGroup>
