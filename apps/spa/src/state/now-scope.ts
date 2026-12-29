import { computed, effect, type ReadonlySignal, signal } from "@preact/signals"
import { groupsStore } from "./groups.ts"
import { selectionStore } from "./selection.ts"

/**
 * Which groups the dashboard shows: the selected group, or every group the person sees while they have
 * pressed "All my groups" and have two groups or more (`nowGroup`: `null` is every group). It is
 * also `null` while no group is selected yet. Choosing another group in the picker, here or on
 * another device, turns "All my groups" off, so the choice always shows that group.
 * `allMyGroups` lives in memory only: Now opens on the selected group after a reload.
 */
export function createNowScope(
  selected: ReadonlySignal<string | null>,
  groupCount: ReadonlySignal<number>,
) {
  const allMyGroups = signal(false)
  const combined = computed(() => allMyGroups.value && groupCount.value >= 2)
  const nowGroup = computed(() => combined.value ? null : selected.value)
  let chosen = selected.peek()
  effect(() => {
    const next = selected.value
    if (next !== null && next !== chosen) allMyGroups.value = false
    chosen = next
  })
  return { allMyGroups, nowGroup, combined }
}

/** The scope shared by dashboard reads and the rail. */
const scope = createNowScope(
  selectionStore.groupId,
  computed(() => groupsStore.groups.value.length),
)
export const { allMyGroups, nowGroup } = scope

/** Wait for the saved selection unless the person explicitly chose all groups. */
export const dashboardReadGroup = computed(() =>
  selectionStore.known.value || scope.combined.value ? nowGroup.value : undefined
)

/** Name the selected group and offer the combined read only when it can widen the list. */
export const dashboardScope = computed(() => {
  const groups = groupsStore.groups.value
  return {
    group: groups.find((group) => group.id === nowGroup.value)?.name,
    allGroups: groups.length >= 2
      ? { pressed: allMyGroups.value, onToggle: () => allMyGroups.value = !allMyGroups.value }
      : undefined,
  }
})
