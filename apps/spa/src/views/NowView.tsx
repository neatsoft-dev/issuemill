import { signal } from "@preact/signals"
import { useEffect } from "preact/hooks"
import { useLocation } from "wouter-preact"
import { createOnlineStatus } from "@spy4x/preact-signals/online"
import { waitingKey, type WaitingRow } from "@domain/engine"
import { singleKeys } from "@platform/shortcuts.ts"
import { NowScreen } from "@ui/now-screen.tsx"
import { runPath } from "@ui/progressive.tsx"
import { connectionDisplay } from "../modules.ts"
import { engineOverviewStore as store } from "../state/engine-overview.ts"
import { groupsStore } from "../state/groups.ts"
import { allMyGroups, nowGroup } from "../state/now-scope.ts"
import { sessionState } from "../state/session.ts"
import { dockActions } from "./DecisionDockView.tsx"

const network = createOnlineStatus()

/** Opens a GitHub address in a new tab; the screen hands only `https://github.com/` ones here. */
function openUrl(url: string): void {
  globalThis.open(url, `_blank`, `noopener`)
}

/**
 * Now's "Needs you" rows and what opens the decision dock on one of them, by its `waitingKey`,
 * while Now is open: the palette's Answer and Mark done commands. `null` on every other page.
 */
export const nowPageActions = signal<
  { rows: readonly WaitingRow[]; openAsk(key: string): void } | null
>(null)

/**
 * Wires Now (`/`) to the engine overview store, which the project pages share: it shows the group
 * the picker holds, or every group while "All my groups" is pressed ({@link nowGroup}). It reads
 * while the page is open and again on every hint that the mirror changed the old engine's tables.
 * The last overview stays while offline, so the page shows what was running then; going offline
 * reads again, so the device's copy answers and the page says it shows one. Only the operator
 * gets here (`HomePage` in `app.tsx`).
 *
 * Answering is the decision dock's (`DecisionDockView`), which `AppShell` mounts on Now too: Answer
 * next and a click on a row hand the question to it, and it binds Ctrl+Z.
 */
export function NowView() {
  const [, navigate] = useLocation()
  useEffect(() => store.open(null), [])
  useEffect(() => network.watch(), [])
  // Gone offline: read again, so the device's copy answers and the page says what it shows is one.
  const online = network.online.value
  useEffect(() => void (online || store.refresh()), [online])
  // Until the open above runs, the store may still hold a project's page.
  const mine = store.scope.value === null
  const rows = mine ? store.overview.value?.waiting.rows : undefined
  useEffect(() => {
    nowPageActions.value = { rows: rows ?? [], openAsk: (key) => dockActions.value?.openRow(key) }
  }, [rows])
  useEffect(() => () => nowPageActions.value = null, [])
  const groups = groupsStore.groups.value
  return (
    <NowScreen
      group={groups.find((group) => group.id === nowGroup.value)?.name}
      allGroups={groups.length >= 2
        ? { pressed: allMyGroups.value, onToggle: () => allMyGroups.value = !allMyGroups.value }
        : undefined}
      overview={mine ? store.overview.value : null}
      failure={mine ? store.failure.value : null}
      readAt={mine ? store.readAt.value : null}
      onRetry={() => void store.refresh()}
      online={online}
      connection={connectionDisplay(sessionState.value)}
      runHref={runPath}
      onOpenUrl={openUrl}
      navigate={navigate}
      singleKeys={singleKeys.on.value}
      onAnswerNext={() => dockActions.value?.answerNext()}
      onOpenRow={(row) => dockActions.value?.openRow(waitingKey(row))}
    />
  )
}
