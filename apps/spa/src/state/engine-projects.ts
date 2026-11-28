import { effect, type ReadonlySignal, signal, untracked } from "@preact/signals"
import type {
  AccountUsage,
  EngineProjectList,
  GroupChoice,
  GroupLimit,
  ProjectListRow,
  SettingChanges,
} from "@domain/engine"
import { apiFetch } from "./api.ts"
import { selectionStore } from "./selection.ts"

/** The API path of every project's row, as the Projects page lists them. */
export const ENGINE_PROJECTS_PATH = `/api/engine/projects`

/**
 * The engine-wide part of the read: its own pause, the lead ceiling and the load limits, which
 * Limits sets, and the priorities, which Priorities sets (the last two absent from an older server).
 */
export type EngineSettings = Pick<
  EngineProjectList,
  `pause` | `ceiling` | `loadLimits` | `priorities`
>

/** One read's outcome: every project's row and the engine's settings, or why it failed. */
export type EngineProjectsRead = ({ ok: true } & EngineProjectList) | {
  ok: false
  error: string
}

/** What the store calls. Injected so tests need no network. */
export interface EngineProjectsDependencies {
  /** Reads the rows of `group` (`null`: of every group the person sees). */
  read(group: string | null): Promise<EngineProjectsRead>
}

/** The read of `GET /api/engine/projects`, with `?group=` when one is selected. */
export const engineProjectsHttp: EngineProjectsDependencies = {
  read: async (group) => {
    const path = group === null
      ? ENGINE_PROJECTS_PATH
      : `${ENGINE_PROJECTS_PATH}?${new URLSearchParams({ group })}`
    const result = await apiFetch<EngineProjectList>(path, {})
    return result.ok ? { ok: true, ...result.data } : { ok: false, error: result.error.message }
  },
}

/**
 * The Projects and Limits pages' state: the last read of every project and of the engine's settings
 * (each `null` until the first one arrives) and why the last read failed. It reads only while a
 * page is open (`open` returns the close), so a hint that the mirror changed costs nothing on any
 * other page. An answer older than a later
 * read, or one that arrives after the page closed or the person signed out, is dropped. A failed
 * read keeps the projects already shown.
 *
 * The rows and accounts are those of the `selected` group (`null`: every group). While a page is
 * open, choosing another group reads again and clears the rows and accounts shown, so no group's
 * rows show under another's name; an answer for a group no longer selected is dropped.
 */
export function createEngineProjectsStore(
  dependencies: EngineProjectsDependencies = engineProjectsHttp,
  selected: ReadonlySignal<string | null> = signal(null),
) {
  const projects = signal<ProjectListRow[] | null>(null)
  const engine = signal<EngineSettings | null>(null)
  // Who changed each Limits setting last; `null` until a read carries it (an older server never does).
  const changes = signal<SettingChanges | null>(null)
  // Every account with its usage; empty until a read carries them (an older server never does).
  const accounts = signal<AccountUsage[]>([])
  // The groups the person may put an account or a project in; empty until a read carries them.
  const groups = signal<GroupChoice[]>([])
  // Each group's daily limit and spend today, for Limits; empty until a read carries them.
  const groupLimits = signal<GroupLimit[]>([])
  const error = signal<string | null>(null)
  let opened = 0
  let reads = 0
  // The group the rows shown were read for; `undefined` while none are shown.
  let shownFor: string | null | undefined
  let stopWatching: (() => void) | null = null

  async function refresh(): Promise<void> {
    if (opened === 0) return
    const read = ++reads
    const group = selected.peek()
    const current = () => read === reads && opened > 0
    try {
      const result = await dependencies.read(group)
      if (!current()) return
      if (result.ok) {
        shownFor = group
        projects.value = result.projects
        engine.value = {
          pause: result.pause,
          ceiling: result.ceiling,
          loadLimits: result.loadLimits,
          priorities: result.priorities,
        }
        changes.value = result.changes ?? null
        accounts.value = result.accounts ?? []
        groups.value = result.groups ?? []
        groupLimits.value = result.groupLimits ?? []
        error.value = null
      } else error.value = result.error
    } catch (cause) {
      if (current()) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  /**
   * The page opened: read now, on every refresh and whenever the selected group changes, until the
   * returned close runs.
   */
  function open(): () => void {
    opened++
    if (stopWatching === null) {
      stopWatching = effect(() => {
        const group = selected.value
        untracked(() => {
          if (shownFor !== undefined && shownFor !== group) {
            shownFor = undefined
            projects.value = null
            accounts.value = []
          }
          void refresh()
        })
      })
    } else void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
      if (opened === 0) {
        stopWatching?.()
        stopWatching = null
      }
    }
  }

  function reset(): void {
    reads++
    shownFor = undefined
    projects.value = null
    engine.value = null
    changes.value = null
    accounts.value = []
    groups.value = []
    groupLimits.value = []
    error.value = null
  }

  return { projects, engine, changes, accounts, groups, groupLimits, error, refresh, open, reset }
}

export type EngineProjectsStore = ReturnType<typeof createEngineProjectsStore>

/** The app's one Projects page store, scoped to the group chosen in the rail. */
export const engineProjectsStore = createEngineProjectsStore(
  engineProjectsHttp,
  selectionStore.groupId,
)
