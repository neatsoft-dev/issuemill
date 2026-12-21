import { computed, effect, type ReadonlySignal, signal } from "@preact/signals"
import { groupsStore } from "./groups.ts"
import { selectionStore } from "./selection.ts"

/**
 * Which groups Now shows: the selected group, or every group the person sees while they have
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
  const nowGroup = computed(() =>
    allMyGroups.value && groupCount.value >= 2 ? null : selected.value
  )
  let chosen = selected.peek()
  effect(() => {
    const next = selected.value
    if (next !== null && next !== chosen) allMyGroups.value = false
    chosen = next
  })
  return { allMyGroups, nowGroup }
}

/** The SPA's one Now scope, which Now's store and the rail's store both follow. */
export const { allMyGroups, nowGroup } = createNowScope(
  selectionStore.groupId,
  computed(() => groupsStore.groups.value.length),
)
