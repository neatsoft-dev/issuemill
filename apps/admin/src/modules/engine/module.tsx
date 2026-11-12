import type { JSX } from "preact"
import { useEffect } from "preact/hooks"
import { IconGrid } from "@spy4x/preact-icons"
import { EngineOverviewScreen } from "@ui/engine-overview-screen.tsx"
import { TEXT } from "@ui/engine-overview-text.ts"
import type { AdminContext, AdminModule } from "../types.ts"
import { createEngineState, type EngineState } from "./state.ts"

/** The Engine page. */
export const ENGINE_PATH = `/engine`

/** One Engine state per signed-in session. */
const states = new WeakMap<AdminContext, EngineState>()

function engineState(context: AdminContext): EngineState {
  let state = states.get(context)
  if (!state) {
    state = createEngineState(context.request)
    states.set(context, state)
  }
  return state
}

/** The same read-only overview as the SPA's dashboard, read when the page opens. */
function EngineView({ context }: { context: AdminContext }): JSX.Element {
  const state = engineState(context)
  useEffect(() => void state.refresh(), [state])
  const read = state.read.value
  return (
    <EngineOverviewScreen
      overview={read.overview}
      error={read.error}
      onRetry={() => void state.refresh()}
      title={TEXT.adminTitle}
    />
  )
}

/** The overview of the old engine's projects, from the mirror. */
export const engineModule: AdminModule = {
  id: `engine`,
  nav: { name: `AdminNav.engine`, href: ENGINE_PATH, Icon: IconGrid },
  routes: [{ path: ENGINE_PATH, View: EngineView }],
}
