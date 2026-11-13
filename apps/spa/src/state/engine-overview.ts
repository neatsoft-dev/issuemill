import { signal } from "@preact/signals"
import type { EngineOverview } from "@domain/engine"
import { apiFetch } from "./api.ts"

/** The API path of the overview of the old engine's projects. */
export const ENGINE_OVERVIEW_PATH = `/api/engine/overview`

/** The API path of one project's page. */
export const engineProjectPath = (name: string): string =>
  `/api/engine/projects/${encodeURIComponent(name)}`

/**
 * One read's outcome: the overview, or why it could not be read. `notFound` says no project of
 * that name has a page.
 */
export type EngineOverviewRead = { ok: true; overview: EngineOverview } | {
  ok: false
  error: string
  notFound?: boolean
}

/** What the store calls. Injected so tests need no network. */
export interface EngineOverviewDependencies {
  /** Reads all projects' overview, or `project`'s page. */
  read(project: string | null): Promise<EngineOverviewRead>
}

/** The reads of `/api/engine/overview` and `/api/engine/projects/:name`, the operator's own routes. */
export const engineOverviewHttp: EngineOverviewDependencies = {
  read: async (project) => {
    const result = await apiFetch<EngineOverview>(
      project === null ? ENGINE_OVERVIEW_PATH : engineProjectPath(project),
      {},
    )
    if (result.ok) return { ok: true, overview: result.data }
    // Below operator the view never reads, so a 404 here is a project without a page.
    return project !== null && result.error.code === `not_found`
      ? { ok: false, error: result.error.message, notFound: true }
      : { ok: false, error: result.error.message }
  },
}

/**
 * The dashboard's state, for the overview of all projects or one project's page: the scope open
 * now (`null` for all projects), its last overview read (`null` until the first one arrives), why
 * the last read failed, and whether the project has no page. It reads only while a page is open
 * (`open` returns the close), so a hint that the mirror changed costs nothing on any other page,
 * and the hint reads the open scope again. Opening another scope forgets the last one's answer. An
 * answer older than a later read, or one that arrives after the page closed, the scope changed or
 * the person signed out, is dropped.
 */
export function createEngineOverviewStore(
  dependencies: EngineOverviewDependencies = engineOverviewHttp,
) {
  const scope = signal<string | null>(null)
  const overview = signal<EngineOverview | null>(null)
  const error = signal<string | null>(null)
  const notFound = signal(false)
  let opened = 0
  let reads = 0

  async function refresh(): Promise<void> {
    if (opened === 0) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    try {
      const result = await dependencies.read(scope.value)
      if (!current()) return
      if (result.ok) overview.value = result.overview
      else if (result.notFound) overview.value = null
      notFound.value = !result.ok && result.notFound === true
      error.value = result.ok ? null : result.error
    } catch (cause) {
      if (current()) error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  /**
   * A page of `project` (all projects when `null`) opened: read now, and on every refresh until
   * the returned close runs.
   */
  function open(project: string | null = null): () => void {
    if (project !== scope.value) {
      reset()
      scope.value = project
    }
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
    overview.value = null
    error.value = null
    notFound.value = false
  }

  return { scope, overview, error, notFound, refresh, open, reset }
}

export type EngineOverviewStore = ReturnType<typeof createEngineOverviewStore>

/** The store of Now and of every project's page. */
export const engineOverviewStore = createEngineOverviewStore()

/**
 * The rail's own read of all projects, for Now's badge on every page. Kept apart from
 * {@link engineOverviewStore}, whose scope follows the open page.
 */
export const needsYouStore = createEngineOverviewStore()

/** How many things only the owner can move: the rows of Now's "Needs you". `0` before a read. */
export function needsYouCount(overview: EngineOverview | null): number {
  return overview?.waiting.rows.length ?? 0
}
