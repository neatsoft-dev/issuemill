import { ToggleChips } from "@spy4x/preact-ui/toggle-chips"
import { useAppText } from "./shell/i18n.ts"

export interface DashboardScope {
  group?: string
  allGroups?: { pressed: boolean; onToggle: () => void }
}

/** Widen the dashboard read without changing the group the picker uses for writes. */
export function DashboardGroups(
  { group, allGroups, now = false }: DashboardScope & { now?: boolean },
) {
  const t = useAppText()
  if (!allGroups) return null
  return (
    <div
      class="flex flex-wrap items-center gap-2"
      data-e2e={now ? "now-all-groups" : "dashboard-groups"}
    >
      {!now && group && <bdi class="text-sm font-medium wrap-anywhere">{group}</bdi>}
      <ToggleChips
        ariaLabel={t.t(`Now.allGroups`)}
        options={[{ value: `all`, label: t.t(`Now.allGroups`) }]}
        value={allGroups.pressed ? [`all`] : []}
        onChange={allGroups.onToggle}
        class="sm:[&>button]:min-h-9"
      />
    </div>
  )
}
