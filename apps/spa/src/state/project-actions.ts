/**
 * What a project's page changes (spy4x/ringmaster#287): its lead limit, set one step at a time
 * with the limit it replaces, and "Stop all runs", which asks each of its runs going now to stop.
 *
 * @module
 */
import { signal } from "@preact/signals"
import type { LeadLimitChange, RunningRun } from "@domain/engine"
import { RealtimeRequestError } from "@spy4x/realtime"
import { PROJECT_TEXT, type StopAllResult } from "@ui/project-text.ts"
import { callCommand } from "../modules.ts"
import { apiFetch } from "./api.ts"
import { engineOverviewStore, engineProjectPath } from "./engine-overview.ts"

/** An API answer as `apiFetch` gives it. */
export type Answer<T> = { ok: true; data: T } | {
  ok: false
  status: number
  error: { message: string; reason?: string; details?: unknown }
}

export interface ProjectActionsDependencies {
  /** `PUT /api/engine/projects/:name/lead-limit`. */
  putLeadLimit: (
    project: string,
    body: { value: number; expected: number },
  ) => Promise<Answer<LeadLimitChange>>
  /** The command `engine.run.stop`; a refusal rejects with `RealtimeRequestError`. */
  stopRun: (id: string, body: { now: boolean }) => Promise<unknown>
  /** The lead limit the API confirmed, for the page's own read to show. */
  applied: (project: string, leadLimit: number) => void
}

/** A JSON request with `method` and `body`. */
export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": `application/json` },
  body: JSON.stringify(body),
})

export const projectActionsHttp: ProjectActionsDependencies = {
  putLeadLimit: (project, body) =>
    apiFetch<LeadLimitChange>(`${engineProjectPath(project)}/lead-limit`, json(`PUT`, body)),
  stopRun: (id, body) => callCommand(`engine.run.stop`, { id, ...body }),
  applied: (project, leadLimit) => {
    const store = engineOverviewStore
    const overview = store.overview.peek()
    if (store.scope.peek() === project && overview) {
      store.overview.value = { ...overview, leadLimit }
    }
  },
}

/**
 * A lead limit change that landed: the limit before, the limit now and the runs going. `already`
 * is true when the last save changed nothing because the limit was that number already, set
 * elsewhere, so there is nothing of this page's to undo.
 */
export interface LeadLimitOutcome {
  from: number
  to: number
  running: number
  already: boolean
}

/**
 * The lead limit of one project's page, made when the page opens and disposed when it closes, so a
 * save belongs to the page that started it. `set` shows the new number at once and saves it.
 * Clicks that come while a save is on its way only move the number shown: when the save answers,
 * the next one sends the number shown with the limit the API just confirmed as `expected`, so
 * rapid clicks never send a stale `expected` and never race. A 409 shows the limit now and the
 * API's words; any other refusal puts the last confirmed limit back with the API's words. Once
 * disposed, a save still on its way finishes, but `set` resolves with `null`, so the page that
 * follows hears nothing of it.
 */
export function createLeadLimit(
  project: string,
  dependencies: ProjectActionsDependencies = projectActionsHttp,
) {
  /** The number shown while a change is on its way; `null` shows the page's read. */
  const value = signal<number | null>(null)
  /** Why the last change was not saved, or `null`. */
  const message = signal<string | null>(null)
  let saving = false
  let disposed = false

  /**
   * Shows `next` and saves it over `known`, the limit the page shows now. Resolves with what
   * landed once every queued click is saved, or `null` when nothing changed, a change was refused,
   * a save already on its way takes this click along, or the page has closed.
   */
  async function set(next: number, known: number): Promise<LeadLimitOutcome | null> {
    message.value = null
    value.value = next
    if (saving) return null
    saving = true
    let confirmed = known
    let running = 0
    let already = false
    try {
      while (value.peek() !== null && value.peek() !== confirmed) {
        const wanted = value.peek()!
        const answer = await dependencies.putLeadLimit(project, {
          value: wanted,
          expected: confirmed,
        })
        if (answer.ok) {
          confirmed = answer.data.leadLimit
          running = answer.data.running
          already = answer.data.previous === answer.data.leadLimit
          dependencies.applied(project, confirmed)
          continue
        }
        const current = (answer.error.details as { current?: unknown } | undefined)?.current
        if (answer.status === 409 && typeof current === `number`) {
          dependencies.applied(project, current)
        }
        message.value = answer.error.message || PROJECT_TEXT.leadLimitFailed
        return null
      }
    } catch {
      message.value = PROJECT_TEXT.leadLimitFailed
      return null
    } finally {
      saving = false
      value.value = null
    }
    if (disposed || confirmed === known) return null
    return { from: known, to: confirmed, running, already }
  }

  /** Closes the page's lead limit: a save still on its way reports nothing. */
  function dispose(): void {
    disposed = true
  }

  return { value, message, set, dispose }
}

export type LeadLimit = ReturnType<typeof createLeadLimit>

/**
 * Asks each run of `project` among `runs` to wrap up and stop, all at once, and counts how that
 * went: asked, already ended (`RUN_ENDED`), or failed with the API's words. Runs of
 * other projects are never touched.
 */
export async function stopProjectRuns(
  project: string,
  runs: readonly RunningRun[],
  dependencies: Pick<ProjectActionsDependencies, `stopRun`> = projectActionsHttp,
): Promise<StopAllResult> {
  const mine = runs.filter((run) => run.project === project)
  const answers = await Promise.allSettled(
    mine.map((run) => dependencies.stopRun(run.id, { now: false })),
  )
  const result: StopAllResult = { asked: 0, ended: 0, failed: [] }
  for (const answer of answers) {
    const cause: unknown = answer.status === `rejected` ? answer.reason : null
    if (answer.status === `fulfilled`) result.asked++
    else if (cause instanceof RealtimeRequestError && cause.reason === `RUN_ENDED`) result.ended++
    else result.failed.push(cause instanceof Error ? cause.message : String(cause))
  }
  return result
}
