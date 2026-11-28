import { signal } from "@preact/signals"
import type {
  AccountUsage,
  EngineProjectList,
  GroupChoice,
  ProjectListRow,
  SettingChanges,
} from "@domain/engine"
import { apiFetch } from "./api.ts"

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
  read(): Promise<EngineProjectsRead>
}

/** The read of `GET /api/engine/projects`. */
export const engineProjectsHttp: EngineProjectsDependencies = {
  read: async () => {
    const result = await apiFetch<EngineProjectList>(ENGINE_PROJECTS_PATH, {})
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
 */
export function createEngineProjectsStore(
  dependencies: EngineProjectsDependencies = engineProjectsHttp,
) {
  const projects = signal<ProjectListRow[] | null>(null)
  const engine = signal<EngineSettings | null>(null)
  // Who changed each Limits setting last; `null` until a read carries it (an older server never does).
  const changes = signal<SettingChanges | null>(null)
  // Every account with its usage; empty until a read carries them (an older server never does).
  const accounts = signal<AccountUsage[]>([])
  // The groups the person may put an account or a project in; empty until a read carries them.
  const groups = signal<GroupChoice[]>([])
  const error = signal<string | null>(null)
  let opened = 0
  let reads = 0

  async function refresh(): Promise<void> {
    if (opened === 0) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    try {
      const result = await dependencies.read()
      if (!current()) return
      if (result.ok) {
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
        error.value = null
      } else error.value = result.error
    } catch (cause) {
      if (current()) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  /** The page opened: read now, and on every refresh until the returned close runs. */
  function open(): () => void {
    opened++
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
    }
  }

  function reset(): void {
    reads++
    projects.value = null
    engine.value = null
    changes.value = null
    accounts.value = []
    groups.value = []
    error.value = null
  }

  return { projects, engine, changes, accounts, groups, error, refresh, open, reset }
}

export type EngineProjectsStore = ReturnType<typeof createEngineProjectsStore>

/** The app's one Projects page store. */
export const engineProjectsStore = createEngineProjectsStore()
