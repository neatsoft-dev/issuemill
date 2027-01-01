import type postgres from "postgres"
import { readRunPage } from "@server/engine-overview/runs.ts"
import { readEngineSpend } from "@server/engine-overview/read-spend.ts"
import { readProjectList } from "@server/engine-overview/project-list.ts"
import { readQuotaPools } from "@server/engine-runs/quota-pools.ts"
import { readSelectedScope } from "@server/engine-settings/+lib.ts"
import type { EngineRouteDependencies } from "../../routes/engine.ts"

/** Dashboard pages share the same group selection and live membership checks. */
export function dashboardReads(
  sql: postgres.Sql,
): Pick<EngineRouteDependencies, `projects` | `quota` | `runs` | `spend`> {
  return {
    projects: async (now, viewer, group) => {
      const scope = await readSelectedScope(sql, viewer.id, viewer.role, group)
      return scope && readProjectList(sql, now, scope.rows, scope.choices)
    },
    quota: async (now, viewer, group) => {
      const scope = await readSelectedScope(sql, viewer.id, viewer.role, group)
      return scope && readQuotaPools(sql, scope.rows, now)
    },
    runs: async (request, format, language, viewer, group) => {
      const scope = await readSelectedScope(sql, viewer.id, viewer.role, group)
      return scope && readRunPage(sql, scope.rows, request, format, language)
    },
    spend: async (now, range, viewer, group) => {
      const scope = await readSelectedScope(sql, viewer.id, viewer.role, group)
      return scope && readEngineSpend(sql, now, range, scope.rows)
    },
  }
}
