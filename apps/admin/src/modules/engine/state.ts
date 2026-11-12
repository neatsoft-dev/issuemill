import { signal } from "@preact/signals"
import type { EngineOverview, EngineRunPage } from "@domain/engine"
import type { AdminFetch } from "../../state.ts"

/** The overview's last reading and why the last read failed. */
export interface EngineReadState {
  overview: EngineOverview | null
  error: string | null
}

/**
 * The Engine module's state: the overview of the old engine's projects, read each time the page
 * opens and on "Try again". It does not follow the mirror live: the SPA's dashboard does.
 */
export function createEngineState(request: AdminFetch) {
  const read = signal<EngineReadState>({ overview: null, error: null })
  return {
    read,
    /** Reads the overview again. The last reading stays on screen until the new one arrives. */
    async refresh(): Promise<void> {
      const result = await request<EngineOverview>(`/api/admin/engine/overview`)
      read.value = result.ok
        ? { overview: result.data, error: null }
        : { ...read.value, error: result.error.message }
    },
  }
}

export type EngineState = ReturnType<typeof createEngineState>

/** A run page's last reading: the run, why the last read failed, or the id of no such run. */
export interface EngineRunReadState {
  id: string | null
  run: EngineRunPage | null
  error: string | null
  missing: boolean
}

/**
 * The state of one run's page in the admin app, read each time the page opens and on "Try again",
 * not live: the SPA's run page follows the mirror. An answer for a run other than the one last
 * asked for is dropped, so a quick switch between runs never shows the wrong one.
 */
export function createEngineRunState(request: AdminFetch) {
  const read = signal<EngineRunReadState>({ id: null, run: null, error: null, missing: false })
  return {
    read,
    /** Reads run `id`. Another run's reading is cleared first; the same run's stays on screen. */
    async load(id: string): Promise<void> {
      if (read.value.id !== id) read.value = { id, run: null, error: null, missing: false }
      const result = await request<EngineRunPage>(
        `/api/admin/engine/runs/${encodeURIComponent(id)}`,
      )
      if (read.value.id !== id) return
      read.value = result.ok
        ? { id, run: result.data, error: null, missing: false }
        : result.status === 404
        ? { id, run: null, error: null, missing: true }
        : { ...read.value, error: result.error.message }
    },
  }
}

export type EngineRunState = ReturnType<typeof createEngineRunState>
