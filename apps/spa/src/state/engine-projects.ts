import { computed, effect, type ReadonlySignal, signal, untracked } from "@preact/signals"
import type {
  AccountUsage,
  EngineProjectList,
  GroupChoice,
  GroupLimit,
  ProjectListRow,
  SettingChanges,
} from "@domain/engine"
import { createReadLifetime } from "@spy4x/realtime/read-cache"
import { type LocalReads, localReads, noLocalReads } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { createDataAge } from "./data-age.ts"
import {
  type EngineReadFailure,
  failedRead,
  failureOf,
  type ReadFailure,
  readFailure,
  refusedRead,
} from "./engine-read.ts"
import { watchPauseEnd } from "./pause-end.ts"
import { READ_KEYS } from "./read-keys.ts"
import { dashboardReadGroup } from "./now-scope.ts"

/** The API path of every project's row, as the Projects page lists them. */
export const ENGINE_PROJECTS_PATH = `/api/engine/projects`

/**
 * The engine-wide part of the read: its own pause, the lead ceiling and the CPU limit, which
 * Limits sets, the priorities, which Priorities sets, and the planning orders it shows (the last
 * three absent from an older server).
 */
export type EngineSettings = Pick<
  EngineProjectList,
  | `pause`
  | `pauseUntil`
  | `ceiling`
  | `loadLimits`
  | `priorities`
  | `plans`
  | `workstationCpu`
  | `runningCount`
>

/** One read's outcome: every project's row and the engine's settings, or why it failed. */
export type EngineProjectsRead = ({ ok: true } & EngineProjectList) | EngineReadFailure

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
    return result.ok ? { ok: true, ...result.data } : readFailure(result)
  },
}

/**
 * The Projects and Limits pages' state: the last read of every project and of the engine's settings
 * (each `null` until the first one arrives), why the last read failed (`error`, the server's words,
 * and `failure`: refused or unreachable), and when the device's copy shown was taken (`readAt`,
 * `null` while the rows shown are the server's answer). It reads only while a
 * page is open (`open` returns the close), so a hint that the mirror changed costs nothing on any
 * other page. An answer older than a later
 * read, or one that arrives after the page closed or the person signed out, is dropped. An answer
 * that arrives after a saved change was shown (`saved`) may predate it, so it is dropped too and
 * the rows are read again. A failed read keeps the projects already shown, unless the server
 * refused this person.
 *
 * The rows, accounts and group limits are those of the `selected` group (`null`: every group).
 * While a page is open, choosing another group reads again and clears the rows, accounts and group
 * limits shown, so no group's rows show under another's name; an answer for a group no longer
 * selected is dropped. The device
 * keeps each group's last answer; it shows at once while no rows of that group are shown, until the
 * server's answer replaces it.
 */
export function createEngineProjectsStore(
  dependencies: EngineProjectsDependencies = engineProjectsHttp,
  selected: ReadonlySignal<string | null | undefined> = signal(null),
  device: LocalReads = noLocalReads,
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
  const failure = signal<ReadFailure | null>(null)
  const age = createDataAge()
  // When the device's copy shown was taken (ISO); `null` while fresh or within the grace period.
  const readAt = age.readAt
  const refreshing = signal(false)
  const lifetime = createReadLifetime()
  const isOpen = () => lifetime.isOpen
  let saves = 0
  // The group the rows shown were read for; `undefined` while none are shown.
  let shownFor: string | null | undefined
  let stopWatching: (() => void) | null = null

  /**
   * Shows `list`, read for `group`: the device's copy taken at `savedAt`, or the server's answer
   * when `null`; a `null` list shows nothing.
   */
  function show(
    list: EngineProjectList | null,
    group: string | null,
    savedAt: number | null = null,
  ): void {
    shownFor = list ? group : undefined
    if (!list) age.reset()
    else if (savedAt === null) age.fresh()
    else age.copied(savedAt)
    projects.value = list?.projects ?? null
    engine.value = list
      ? {
        pause: list.pause,
        pauseUntil: list.pauseUntil,
        ceiling: list.ceiling,
        loadLimits: list.loadLimits,
        priorities: list.priorities,
        plans: list.plans,
        workstationCpu: list.workstationCpu,
        runningCount: list.runningCount,
      }
      : null
    changes.value = list?.changes ?? null
    accounts.value = list?.accounts ?? []
    groups.value = list?.groups ?? []
    groupLimits.value = list?.groupLimits ?? []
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
    const current = lifetime.begin()
    const savesBefore = saves
    const startedAt = Date.now()
    const group = selected.peek()
    if (group === undefined) return
    refreshing.value = true
    try {
      const answer = await device.through(
        READ_KEYS.engineProjects(group),
        async () => {
          const result = await dependencies.read(group)
          if (!result.ok) return refusedRead(result)
          const { ok: _, ...list } = result
          return list
        },
        (copy) => {
          if (!current() || (copy && shownFor === group)) return false
          show(copy?.value ?? null, group, copy ? copy.savedAt : null)
        },
      )
      if (!current()) return
      if (saves !== savesBefore) return refresh()
      if (answer.fresh) show(answer.value, group, null)
      else if (shownFor !== group) show(answer.value, group, answer.savedAt)
      else age.failed(startedAt)
      error.value = null
      failure.value = null
    } catch (cause) {
      if (!current()) return
      const failed = failedRead(cause)
      if (failed.refused) show(null, group)
      else if (shownFor === group) age.failed(startedAt)
      error.value = failed.error
      failure.value = failureOf(cause)
    } finally {
      if (current()) refreshing.value = false
    }
  }

  const pauseUntil = computed(() => {
    const ends = [
      engine.value?.pauseUntil,
      ...accounts.value.map((account) => account.pause?.until),
    ].filter((end): end is string => typeof end === `string`)
    if (ends.length === 0) return undefined
    return ends.reduce((earliest, current) =>
      Date.parse(current) < Date.parse(earliest) ? current : earliest
    )
  })

  /** A timed pause's end passed while a page is open: show it ended, then read what holds now. */
  function pauseEnded(): void {
    const now = Date.now()
    const settings = engine.peek()
    if (settings?.pauseUntil && Date.parse(settings.pauseUntil) <= now) {
      engine.value = { ...settings, pause: null, pauseUntil: null }
    }
    const list = accounts.peek()
    if (list.some((account) => account.pause?.until && Date.parse(account.pause.until) <= now)) {
      accounts.value = list.map((account) =>
        account.pause?.until && Date.parse(account.pause.until) <= now
          ? { ...account, pause: null }
          : account
      )
    }
    void refresh()
  }

  /**
   * The page opened: read now, on every refresh, whenever the selected group changes and when a
   * timed pause ends ({@link watchPauseEnd}), until the returned close runs.
   */
  function open(): () => void {
    const close = lifetime.open()
    if (stopWatching === null) {
      const stopPauseEnd = watchPauseEnd(pauseUntil, pauseEnded)
      const stopGroup = effect(() => {
        const group = selected.value
        untracked(() => {
          if (shownFor !== undefined && shownFor !== group) {
            reset()
          }
          void refresh()
        })
      })
      stopWatching = () => {
        stopGroup()
        stopPauseEnd()
      }
    } else void refresh()
    return () => {
      close()
      if (!lifetime.isOpen) {
        stopWatching?.()
        stopWatching = null
      }
    }
  }

  function reset(): void {
    lifetime.invalidate()
    refreshing.value = false
    shownFor = undefined
    projects.value = null
    age.reset()
    engine.value = null
    changes.value = null
    accounts.value = []
    groups.value = []
    groupLimits.value = []
    error.value = null
    failure.value = null
  }

  return {
    projects,
    readAt,
    refreshing,
    engine,
    changes,
    accounts,
    groups,
    groupLimits,
    error,
    failure,
    isOpen,
    refresh,
    saved,
    open,
    reset,
  }
}

export type EngineProjectsStore = ReturnType<typeof createEngineProjectsStore>

/** The app's one Projects page store, following the dashboard scope, over the device. */
export const engineProjectsStore = createEngineProjectsStore(
  engineProjectsHttp,
  dashboardReadGroup,
  localReads,
)

/**
 * The All groups page's store: the same read with no group selected, so every group the person
 * sees, whatever the rail's picker holds (spy4x/ringmaster#442).
 */
export const allGroupsStore = createEngineProjectsStore(
  engineProjectsHttp,
  signal(null),
  localReads,
)
