/// <reference lib="deno.ns" />
/**
 * A restore ends every session, token, code and open request the backup holds
 * (infra/backup/end-access.sql, docs/restore.md). Only a person can tell whether a new table lets
 * someone in, so every table of the migrated schema is either ended there or named below.
 */

import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createTestDatabase, dropTestDatabase } from "./test-database.ts"

/**
 * Tables with no row that lets anyone in by itself. The ways to sign in (`auth_keys`,
 * `auth_passkeys`, `auth_email_owners`, `user_totp`), the roles, the memberships and the
 * registered apps stay: nobody could sign in without them. docs/restore.md says how to check them.
 *
 * `migrations` is created by the migration runner rather than by the migration files, and holds
 * no credentials or access tokens.
 */
const GIVES_NO_ACCESS = new Set(
  `
  auth_users auth_email_owners auth_keys auth_passkeys user_totp users groups group_members
  app_credentials
  account_deletions account_restorations admin_billing_actions api_calls_daily audit_events
  auth_audits backup_status billing_customers billing_duplicate_subscriptions billing_events
  billing_founding_places billing_gifts billing_handed_over_customers billing_purchases billing_refunds
  billing_replaced_subscriptions blog_channels blog_comments blog_images blog_post_revisions
  blog_post_shares blog_posts blog_share_results blog_slug_redirects catalog_ai_quota
  catalog_categories catalog_item_colours catalog_item_sizes catalog_items catalog_link_sources
  catalog_photos catalog_sold_out catalog_tracking_links contact_links data_exports demo_seeds
  departed_group_cohorts dev_mail email_code_failures feedback feedback_replies file_deletions
  file_uploads group_change_tombstones group_invitation_acceptances guest_events guest_reminders
  idempotency_keys image_variants images import_records imports note_attachments
  note_tags notes notifications outbox_events password_check_failures password_failures
  post_video_sends post_video_uploads post_videos push_messages referral_credits referral_links
  referrals search_counts sign_in_method_changes starter_data_requests subscriber_issue_content
  subscriber_send_failures subscriber_send_locks subscriber_send_recipients subscriber_sends
  subscriber_unsubscribes subscribers subscription_requests subscriptions tags telegram_messages
  user_billing_customers user_preferences user_settings user_subscriptions weekly_digests
  `.trim().split(/\s+/),
)

/**
 * Issuemill's engine tables: work, its history and its settings. Nobody signs in with a row of
 * them: an open question is answered by a signed-in person or an installed Slack app, and the
 * restore ends both.
 */
const ENGINE_GIVES_NO_ACCESS = `
  account_commands account_groups ask_answers asks chat_images chat_turns chats ci_red_heads
  contact_messages digests docs_runs engine_account_holds engine_account_pauses engine_accounts
  daily_digests
  engine_api_call_bins engine_api_calls engine_asks engine_budget_changes engine_ceiling
  engine_checkouts engine_events engine_expired_messages engine_expired_transcripts
  engine_group_pauses engine_import_completion engine_issue_links engine_lessons engine_limit_changes
  engine_load_holds engine_load_limits engine_messages engine_meta engine_pause engine_pr_stats
  engine_priority_policy engine_project_limits engine_project_priorities engine_projects
  engine_push_state engine_push_tests engine_pushes engine_queue engine_quota_history
  engine_red_mains engine_releases engine_runs engine_session_prs engine_sessions
  engine_standstill_causes engine_standstills engine_time_zone engine_tool_calls
  engine_transcript_files engine_usage engine_waiting engine_waiting_checks
  engine_workstation_cpu engine_workstation_cpu_status file_reservations gate_adoptions gate_sweep
  group_daily_limits initial_planning issue_links lessons project_accounts project_lead_limits
  project_priorities project_reviews project_stops projects_added pull_steps pushes
  queue_evidence queue_items queue_plan queue_projects queue_releases recovery_claims
  red_diagnoses red_main_streaks retained_run_prs retained_runs run_events runs tick_decisions
  tick_load_holds tick_parked_events tick_passes tick_plan_inputs tick_push_marks tick_red_mains
  tick_release_steps waiting waiting_checks waiting_triage weekly_message_ideas weekly_messages
  `.trim().split(/\s+/)
for (const table of ENGINE_GIVES_NO_ACCESS) GIVES_NO_ACCESS.add(table)

const tablesIn = (sql: string, pattern: RegExp) =>
  new Set([...sql.matchAll(pattern)].map(([, table]) => table!))

Deno.test("a restore ends the access in every table that gives any", async () => {
  const settings = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...settings, max: 1, onnotice: () => {} })
  const database = `restore_access_${uuidV7().replaceAll(`-`, ``)}`
  await createTestDatabase(admin, database)
  const sql = postgres({ ...settings, database, max: 1, onnotice: () => {} })
  try {
    const rows = await sql<{ tablename: string }[]>`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public'
    `
    const schema = new Set(rows.map((row) => row.tablename))
    const ended = tablesIn(
      await Deno.readTextFile(`infra/backup/end-access.sql`),
      /'(?:UPDATE|DELETE FROM) (\w+)/g,
    )
    expect(
      [...schema].filter((table) => !ended.has(table) && !GIVES_NO_ACCESS.has(table)),
      `A restore must not bring back access: add each table below to infra/backup/end-access.sql when a row of it lets someone in (a session, a token, a code, an open request), else to GIVES_NO_ACCESS in tests/integration/restore-access.integration.test.ts.`,
    ).toEqual([])
    expect(
      [...ended, ...GIVES_NO_ACCESS].filter((table) => !schema.has(table)),
      `infra/backup/end-access.sql and GIVES_NO_ACCESS in tests/integration/restore-access.integration.test.ts name only tables of the migrated schema: rename or remove each one below.`,
    ).toEqual([])
    expect(
      [...ended].filter((table) => GIVES_NO_ACCESS.has(table)),
      `infra/backup/end-access.sql ends the access in each table below: remove it from GIVES_NO_ACCESS in tests/integration/restore-access.integration.test.ts.`,
    ).toEqual([])
  } finally {
    await sql.end({ timeout: 5 })
    await dropTestDatabase(admin, database)
    await admin.end({ timeout: 5 })
  }
})
