import { signal } from "@preact/signals"
import type { EngineOverview } from "@domain/engine"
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
