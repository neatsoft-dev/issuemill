import { type GroupScope, inScope, type ProjectGroup } from "@server/engine-settings/groups.ts"

/**
 * What `scope` sees of the projects, by their `groups` (a project absent from it belongs to no
 * group): `sees` a project when it sees its group, and `seesAll` when it sees every group and no
 * group, so nothing of any project is hidden from it. A `null` scope, the host's, sees all.
 */
export function projectScope(
  scope: GroupScope | null,
  groups: ReadonlyMap<string, ProjectGroup>,
): { sees: (project: string) => boolean; seesAll: boolean } {
  return {
    sees: (project) => inScope(scope, groups.get(project)?.group.id ?? null),
    seesAll: inScope(scope, null) &&
      [...groups.values()].every((one) => inScope(scope, one.group.id)),
  }
}
