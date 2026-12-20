import { computed, signal } from "@preact/signals"
import { isRefusal, ReadRefused } from "@spy4x/realtime/read-cache"
import type { EngineOverview } from "@domain/engine"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { copyTime, failureOf, type ReadFailure } from "./engine-read.ts"
import { watchPauseEnd } from "./pause-end.ts"
import { READ_KEYS } from "./read-keys.ts"

/** The API path of the overview of the old engine's projects. */
export const ENGINE_OVERVIEW_PATH = `/api/engine/overview`

/** The API path of one project's page. */
export const engineProjectPath = (name: string): string =>
  `/api/engine/projects/${encodeURIComponent(name)}`

/**
 * One read's outcome: the overview, or why it could not be read. `notFound` says no project of
 * that name has a page.
 */
export type EngineOverviewRead = { ok: true; overview: EngineOverview } | EngineOverviewFailure

/** Why a read failed, with the HTTP status and error code that tell the device what to do. */
export interface EngineOverviewFailure {
  ok: false
  error: string
  notFound?: boolean
  status?: number
  code?: string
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
    const failure = {
      ok: false as const,
      error: result.error.message,
      status: result.status,
      code: result.error.code,
    }
    // Below operator the view never reads, so a 404 here is a project without a page.
    return project !== null && result.error.code === `not_found`
      ? { ...failure, notFound: true }
      : failure
  },
}

/**
 * The dashboard's state, for the overview of all projects or one project's page: the scope open
 * now (`null` for all projects), its last overview read (`null` until the first one arrives), why
 * the last read failed (`error`, the server's words, and `failure`: refused or unreachable), when
 * the device's copy shown was taken (`readAt`, `null` while the overview shown is the server's
 * answer), and whether the project has no page. It reads only while a page is open
 * (`open` returns the close), so a hint that the mirror changed costs nothing on any other page,
 * and the hint reads the open scope again. Opening another scope forgets the last one's answer. An
 * answer older than a later read, or one that arrives after the page closed, the scope changed or
 * the person signed out, is dropped. The device's last copy of the scope shows at once, until the
 * server's answer replaces it.
 */
export function createEngineOverviewStore(
  dependencies: EngineOverviewDependencies = engineOverviewHttp,
  device: LocalReads = noLocalReads,
) {
  const scope = signal<string | null>(null)
  const overview = signal<EngineOverview | null>(null)
  const error = signal<string | null>(null)
  const failure = signal<ReadFailure | null>(null)
  // When the device's copy shown was taken (ISO); `null` while the overview shown is fresh, or none.
  const readAt = signal<string | null>(null)
  const notFound = signal(false)
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0

  /** Shows `shown`, the device's copy taken at `copiedAt`, or the server's answer when `null`. */
  function show(shown: EngineOverview | null, copiedAt: string | null = null): void {
    overview.value = shown
    readAt.value = shown ? copiedAt : null
  }

  async function refresh(): Promise<void> {
    if (!isOpen()) return
    const read = ++reads
    const current = () => read === reads && opened > 0
    const asked = scope.value
    try {
      const answer = await device.through(
        READ_KEYS.engineOverview(asked),
        async () => {
          const result = await dependencies.read(asked)
          if (result.ok) return result.overview
          throw new ReadRefused(result, result.status ?? 0, result.code)
        },
        (copy) => {
          if (!current() || (copy && overview.value !== null)) return false
          show(copy?.value ?? null, copy ? copyTime(copy) : null)
        },
      )
      if (!current()) return
      show(answer.value, copyTime(answer))
      notFound.value = false
      error.value = null
      failure.value = null
    } catch (cause) {
      if (!current()) return
      failure.value = failureOf(cause)
      if (cause instanceof ReadRefused) {
        const refused = cause.failure as EngineOverviewFailure
        if (isRefusal(cause)) show(null)
        notFound.value = refused.notFound === true
        error.value = refused.error
      } else error.value = cause instanceof Error ? cause.message : String(cause)
    }
  }

  // A device copy from an older build may hold no banner.
  const pausedUntil = computed(() => overview.value?.banner?.pausedUntil)
  let stopPauseEnd: (() => void) | null = null

  /** A timed pause's end passed while a page is open: show it ended, then read what holds now. */
  function pauseEnded(): void {
    const shown = overview.peek()
    if (shown?.banner?.pausedUntil) {
      overview.value = { ...shown, banner: { ...shown.banner, paused: null, pausedUntil: null } }
    }
    void refresh()
  }

  /**
   * A page of `project` (all projects when `null`) opened: read now, on every refresh and when a
   * timed pause ends ({@link watchPauseEnd}), until the returned close runs.
   */
  function open(project: string | null = null): () => void {
    if (project !== scope.value) {
      reset()
      scope.value = project
    }
    opened++
    stopPauseEnd ??= watchPauseEnd(pausedUntil, pauseEnded)
    void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
      if (opened === 0) {
        stopPauseEnd?.()
        stopPauseEnd = null
      }
    }
  }

  function reset(): void {
    reads++
    show(null)
    error.value = null
    failure.value = null
    notFound.value = false
  }

  return { scope, overview, readAt, error, failure, notFound, isOpen, refresh, open, reset }
}

export type EngineOverviewStore = ReturnType<typeof createEngineOverviewStore>

/** The store of Now and of every project's page. */
export const engineOverviewStore = createEngineOverviewStore(engineOverviewHttp, localReads)

/**
 * The rail's own read of all projects, for Now's badge on every page. Kept apart from
 * {@link engineOverviewStore}, whose scope follows the open page.
 */
export const needsYouStore = createEngineOverviewStore(engineOverviewHttp, localReads)
