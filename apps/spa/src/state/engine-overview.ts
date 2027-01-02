import { computed, effect, type ReadonlySignal, signal, untracked } from "@preact/signals"
import { isRefusal, ReadRefused } from "@spy4x/realtime/read-cache"
import type { EngineOverview } from "@domain/engine"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { createDataAge } from "./data-age.ts"
import { failureOf, type ReadFailure } from "./engine-read.ts"
import { watchPauseEnd } from "./pause-end.ts"
import { dashboardReadGroup } from "./now-scope.ts"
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
  /**
   * Reads the overview of `group` (`null`: of every group), or `project`'s page, which has no
   * group.
   */
  read(project: string | null, group: string | null): Promise<EngineOverviewRead>
}

/**
 * The reads of `/api/engine/overview`, with `?group=` when one is asked for, and of
 * `/api/engine/projects/:name`, the operator's own routes.
 */
export const engineOverviewHttp: EngineOverviewDependencies = {
  read: async (project, group) => {
    const path = project !== null
      ? engineProjectPath(project)
      : group === null
      ? ENGINE_OVERVIEW_PATH
      : `${ENGINE_OVERVIEW_PATH}?${new URLSearchParams({ group })}`
    const result = await apiFetch<EngineOverview>(path, {})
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
 * The dashboard's state, for Now's overview or one project's page: the scope open now (`null`
 * for Now, whose projects are those of `group`), its last overview read (`null` until the first one arrives), why
 * the last read failed (`error`, the server's words, and `failure`: refused or unreachable), when
 * the device's copy shown was taken (`readAt`, `null` while the overview shown is the server's
 * answer), and whether the project has no page. It reads only while a page is open
 * (`open` returns the close), so a hint that the mirror changed costs nothing on any other page,
 * and the hint reads the open scope again. Opening another scope forgets the last one's answer. An
 * answer older than a later read, or one that arrives after the page closed, the scope changed or
 * the person signed out, is dropped. An answer that arrives after a saved change was shown
 * (`saved`) may predate it, so it is dropped too and the scope is read again. The device's last
 * copy of the scope shows at once, until the server's answer replaces it.
 *
 * Now's overview is that of the `group` signal's group (`null`: every group). While Now is open,
 * choosing another group clears what was shown (rows, copy time, error) and reads again, and an
 * answer for a group no longer chosen is dropped; the device keeps each group's last answer. A
 * project's page has no group and ignores the signal.
 */
export function createEngineOverviewStore(
  dependencies: EngineOverviewDependencies = engineOverviewHttp,
  device: LocalReads = noLocalReads,
  group: ReadonlySignal<string | null | undefined> = signal(null),
) {
  const scope = signal<string | null>(null)
  const overview = signal<EngineOverview | null>(null)
  const error = signal<string | null>(null)
  const failure = signal<ReadFailure | null>(null)
  const age = createDataAge()
  // When the device's copy shown was taken (ISO); `null` while fresh or within the grace period.
  const readAt = age.readAt
  const refreshing = signal(false)
  const notFound = signal(false)
  let opened = 0
  const isOpen = () => opened > 0
  let reads = 0
  let saves = 0
  // The group Now's last read was for; `undefined` while none was, or after a project's page's.
  let readFor: string | null | undefined
  let stopGroup: (() => void) | null = null

  /** Shows `shown`, the device's copy taken at `savedAt`, or the server's answer when `null`. */
  function show(shown: EngineOverview | null, savedAt: number | null = null): void {
    overview.value = shown
    if (!shown) age.reset()
    else if (savedAt === null) age.fresh()
    else age.copied(savedAt)
  }

  /**
   * A saved change is about to be shown: the answer of a read already on its way may predate it,
   * so it is dropped and read again.
   */
  function saved(): void {
    saves++
  }

  async function refresh(): Promise<void> {
    if (!isOpen()) return
    const read = ++reads
    const savesBefore = saves
    const startedAt = Date.now()
    const current = () => read === reads && opened > 0
    const asked = scope.value
    const askedGroup = asked === null ? group.peek() : null
    if (askedGroup === undefined) return
    readFor = asked === null ? askedGroup : undefined
    refreshing.value = true
    try {
      const answer = await device.through(
        READ_KEYS.engineOverview(asked, askedGroup),
        async () => {
          const result = await dependencies.read(asked, askedGroup)
          if (result.ok) return result.overview
          throw new ReadRefused(result, result.status ?? 0, result.code)
        },
        (copy) => {
          if (!current() || (copy && overview.value !== null)) return false
          show(copy?.value ?? null, copy ? copy.savedAt : null)
        },
      )
      if (!current()) return
      if (saves !== savesBefore) return refresh()
      if (answer.fresh) show(answer.value, null)
      else if (overview.value === null) show(answer.value, answer.savedAt)
      else age.failed(startedAt)
      notFound.value = false
      error.value = null
      failure.value = null
    } catch (cause) {
      if (!current()) return
      failure.value = failureOf(cause)
      if (cause instanceof ReadRefused) {
        const refused = cause.failure as EngineOverviewFailure
        if (isRefusal(cause)) show(null)
        else if (overview.value !== null) age.failed(startedAt)
        notFound.value = refused.notFound === true
        error.value = refused.error
      } else {
        if (overview.value !== null) age.failed(startedAt)
        error.value = cause instanceof Error ? cause.message : String(cause)
      }
    } finally {
      if (current()) refreshing.value = false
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
   * A page of `project` (Now, of `group`'s projects, when `null`) opened: read now, on every refresh and when a
   * timed pause ends ({@link watchPauseEnd}), until the returned close runs.
   */
  function open(project: string | null = null): () => void {
    if (project !== scope.value) {
      reset()
      scope.value = project
    }
    opened++
    stopPauseEnd ??= watchPauseEnd(pausedUntil, pauseEnded)
    const watching = stopGroup !== null
    // On Now it clears what another group left and reads; on a project's page it does nothing.
    stopGroup ??= effect(() => {
      const next = group.value
      untracked(() => {
        if (scope.value !== null) return
        if (readFor !== undefined && readFor !== next) reset()
        void refresh()
      })
    })
    if (watching || scope.value !== null) void refresh()
    let closed = false
    return () => {
      if (closed) return
      closed = true
      opened--
      if (opened === 0) {
        stopPauseEnd?.()
        stopPauseEnd = null
        stopGroup?.()
        stopGroup = null
      }
    }
  }

  function reset(): void {
    reads++
    refreshing.value = false
    show(null)
    error.value = null
    failure.value = null
    notFound.value = false
  }

  return {
    scope,
    overview,
    readAt,
    refreshing,
    error,
    failure,
    notFound,
    isOpen,
    refresh,
    saved,
    open,
    reset,
  }
}

export type EngineOverviewStore = ReturnType<typeof createEngineOverviewStore>

/** The store of every project's page. */
export const engineOverviewStore = createEngineOverviewStore(engineOverviewHttp, localReads)

/**
 * The read of Now's groups, shared by Now, the rail's badge and the decision
 * dock on every page. Kept apart from {@link engineOverviewStore}, whose scope is a project.
 */
export const needsYouStore = createEngineOverviewStore(
  engineOverviewHttp,
  localReads,
  dashboardReadGroup,
)
