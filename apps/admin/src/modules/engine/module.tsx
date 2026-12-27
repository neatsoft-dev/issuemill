import type { JSX } from "preact"
import { useEffect } from "preact/hooks"
import { IconGrid } from "@spy4x/preact-icons"
import { EngineOverviewScreen } from "@ui/engine-overview-screen.tsx"
import { EngineRunScreen } from "@ui/engine-run-screen.tsx"
import { useAdminText } from "@ui/shell/i18n.ts"
import type { AdminContext, AdminModule } from "../types.ts"
import {
  createEngineRunState,
  createEngineState,
  type EngineRunState,
  type EngineState,
} from "./state.ts"

/** The Engine page. */
export const ENGINE_PATH = `/engine`

/** The page of one run, linked from the Engine page's lead runs. */
export const ENGINE_RUN_PATH = `/engine/runs/:id`

/** The address of the run `id`'s page. */
export const engineRunHref = (id: string): string => `/engine/runs/${encodeURIComponent(id)}`

/** One Engine state and one run page state per signed-in session. */
const states = new WeakMap<AdminContext, { overview: EngineState; run: EngineRunState }>()

function engineStates(context: AdminContext) {
  let state = states.get(context)
  if (!state) {
    state = {
      overview: createEngineState(context.request),
      run: createEngineRunState(context.request),
    }
    states.set(context, state)
  }
  return state
}

/** The same read-only overview as the SPA's dashboard, read when the page opens. */
function EngineView({ context }: { context: AdminContext }): JSX.Element {
  const t = useAdminText()
  const state = engineStates(context).overview
  useEffect(() => void state.refresh(), [state])
  const read = state.read.value
  return (
    <EngineOverviewScreen
      overview={read.overview}
      error={read.error}
      onRetry={() => void state.refresh()}
      title={t.t(`AdminNav.engine`)}
      links={{ runHref: engineRunHref, navigate: context.navigate }}
    />
  )
}

/** The same read-only run page as the SPA's, read when the page opens. */
function EngineRunView(
  { context, params }: { context: AdminContext; params: Record<string, string> },
): JSX.Element {
  const t = useAdminText()
  const state = engineStates(context).run
  const id = params.id ?? ``
  useEffect(() => void state.load(id), [state, id])
  const read = state.read.value
  const current = read.id === id
  return (
    <EngineRunScreen
      run={current ? read.run : null}
      // The admin's read keeps no copy and tells no refusal apart: any failure is the connection's.
      failure={current && read.error !== null ? `unreachable` : null}
      missing={current && read.missing ? id : null}
      onRetry={() => void state.load(id)}
      overviewTitle={t.t(`AdminNav.engine`)}
      overviewHref={ENGINE_PATH}
      runHref={engineRunHref}
      navigate={context.navigate}
    />
  )
}

/** The overview of the old engine's projects, from the mirror. */
export const engineModule: AdminModule = {
  id: `engine`,
  nav: { name: `AdminNav.engine`, href: ENGINE_PATH, Icon: IconGrid },
  routes: [
    { path: ENGINE_PATH, View: EngineView },
    { path: ENGINE_RUN_PATH, View: EngineRunView },
  ],
}
