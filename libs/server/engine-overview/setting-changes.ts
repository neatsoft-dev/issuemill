import type postgres from "postgres"
import {
  CEILING_SET_EVENT,
  LEAD_LIMIT_SET_EVENT,
  LOAD_LIMITS_SET_EVENT,
  PAUSE_SET_EVENT,
  PROJECT_LIVE_SET_EVENT,
  type SettingChange,
  type SettingChanges,
  WORKSTATION_CPU_SET_EVENT,
} from "@domain/engine"

/** One setting's newest audit row as read. */
interface ChangeRow {
  kind: string
  project: string | null
  at: Date
  by: string | null
  engine: boolean
}

/**
 * The newest audit row of each Limits setting (`audit_events`, written by each setter in the same
 * transaction), in one query: per event kind, and per project for the lead limit and live switch;
 * of two rows at the same instant the higher id wins. `by` is the person's name, else the first
 * sign-in address of that user, as the group activity log names an actor. A request with no
 * identifiable actor has an unknown source. Only rows with neither actor nor request count as
 * engine changes. Lead limit and live rows are kept only for the projects `sees` lets through,
 * also one without a page: the page only looks up its own rows.
 */
export async function readSettingChanges(
  db: postgres.Sql,
  sees: (project: string) => boolean,
): Promise<SettingChanges> {
  const rows = await db<ChangeRow[]>`
    SELECT DISTINCT ON (audit_events.event_kind, audit_events.details->>'project')
      audit_events.event_kind AS kind,
      audit_events.details->>'project' AS project,
      audit_events.created_at AS at,
      coalesce(
        nullif(btrim(concat_ws(' ', users.first_name, users.last_name)), ''),
        (
          SELECT auth_keys.email FROM auth_keys
          WHERE auth_keys.user_id = audit_events.actor_user_id AND auth_keys.email IS NOT NULL
          ORDER BY auth_keys.id LIMIT 1
        )
      ) AS "by",
      (audit_events.actor_user_id IS NULL AND audit_events.request_id IS NULL) AS "engine"
    FROM audit_events
    LEFT JOIN users ON users.id = audit_events.actor_user_id
    WHERE audit_events.event_kind IN (
      ${PAUSE_SET_EVENT}, ${CEILING_SET_EVENT},
      ${LEAD_LIMIT_SET_EVENT}, ${PROJECT_LIVE_SET_EVENT}, ${LOAD_LIMITS_SET_EVENT},
      ${WORKSTATION_CPU_SET_EVENT}
    )
    ORDER BY audit_events.event_kind, audit_events.details->>'project',
      audit_events.created_at DESC, audit_events.id DESC`
  const changes: SettingChanges = {
    pause: null,
    ceiling: null,
    loadLimits: null,
    workstationCpu: null,
    leadLimit: {},
    live: {},
  }
  for (const row of rows) {
    const change: SettingChange = {
      at: new Date(row.at).toISOString(),
      by: row.by,
      engine: row.engine,
    }
    if (row.kind === PAUSE_SET_EVENT) changes.pause = change
    else if (row.kind === CEILING_SET_EVENT) changes.ceiling = change
    else if (row.kind === LOAD_LIMITS_SET_EVENT) changes.loadLimits = change
    else if (row.kind === WORKSTATION_CPU_SET_EVENT) changes.workstationCpu = change
    else if (row.project !== null && sees(row.project)) {
      const byProject = row.kind === LEAD_LIMIT_SET_EVENT ? changes.leadLimit : changes.live
      byProject[row.project] = change
    }
  }
  return changes
}
