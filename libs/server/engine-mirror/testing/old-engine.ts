/// <reference lib="deno.ns" />
/**
 * A SQLite database shaped like the old engine's, for tests: the DDL, one realistic row per
 * mirrored table, and a generic insert.
 *
 * @module
 */
import { DatabaseSync } from "node:sqlite"
import { OLD_ENGINE_DDL } from "./old-schema.ts"

/** The ids the sample rows use. */
export const RUN_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`
export const OTHER_RUN_ID = `01a1cc62-7632-750d-be7e-f3d10bd7a56e`

/** The transcript sessions: the headless run's, its two subagents', and an interactive one. */
export const IMPLEMENTER = `${RUN_ID}:a5e1c0de`
export const REVIEWER = `${RUN_ID}:a7f2c0de`
export const INTERACTIVE = `01a1cc70-0000-7000-8000-000000000001`

/** A merged pull request the headless run opened first. */
export const PR_URL = `https://github.com/spy4x/ringmaster-next/pull/23`

const CI_WAIT_INPUT = `{"command":"gh pr checks 23 --watch","description":"Wait for CI"}`
/** An escaped backslash before `u0000`: not a NUL, so Postgres can read it. */
const ESCAPED_INPUT = `{"command":"printf '\\\\u0000' | od -c"}`
/** A release recipe as the old engine stores it at the merge. */
const RELEASE_RECIPE =
  `{"bump":["deno","task","bump","{version}"],"checks":[["deno","task","check"]],"tag":"v{version}","jsr":["@spy4x/platform"]}`

function session(id: string, values: Partial<SqliteRow>): SqliteRow {
  return {
    id,
    transcript_session: RUN_ID,
    parent_id: null,
    is_subagent: 0,
    agent_type: null,
    description: null,
    spawn_tool_use_id: null,
    project: `ringmaster`,
    cwd: `/srv/code`,
    git_branch: `feat/transcript-mirror`,
    entrypoint: `sdk-cli`,
    title: null,
    started_at: `2026-11-11T20:00:00.000Z`,
    ended_at: `2026-11-11T21:10:00.500Z`,
    ...values,
  }
}

function apiCall(
  message_id: string,
  session_id: string,
  at: string,
  cost: number | null,
): SqliteRow {
  return {
    message_id,
    session_id,
    at,
    model: `claude-opus-5-5`,
    input_tokens: 4,
    output_tokens: 1200,
    cache_read_tokens: 216_558,
    cache_write_5m_tokens: 0,
    cache_write_1h_tokens: 3000,
    cost_micros: cost,
  }
}

function toolCall(id: string, session_id: string, values: Partial<SqliteRow>): SqliteRow {
  return {
    id,
    session_id,
    name: `Bash`,
    input: `{"command":"ls"}`,
    started_at: `2026-11-11T20:20:00.000Z`,
    ended_at: `2026-11-11T20:20:01.000Z`,
    duration_ms: 1000,
    is_error: 0,
    output: `ok`,
    resumed_agent_id: null,
    ...values,
  }
}

function message(uuid: string, session_id: string, at: string): SqliteRow {
  return { uuid, session_id, at, role: `assistant`, message_id: null, model: null, text: `Done.` }
}

/** A row of a table, by SQLite column name. */
export type SqliteRow = Record<string, string | number | null>

/** One row per mirrored table, as the old engine writes them. */
export const SAMPLE_ROWS: Record<string, SqliteRow[]> = {
  runs: [{
    id: RUN_ID,
    name: `tick`,
    mode: 3,
    model: `opus`,
    effort: `medium`,
    cwd: `/srv/code`,
    parent: null,
    issue: `spy4x/ringmaster#49`,
    deadline_sec: 10800,
    budget_usd: 19.99,
    max_turns: 0,
    allow: `["Bash(gh issue view *)"]`,
    started_at: `2026-11-11T20:52:52.552Z`,
    ended_at: null,
    status: `running`,
    activity: `Claiming #49.`,
    cost_micros: 1_250_000,
    turns: 12,
    result: `{"status":"done","summary":"ok"}`,
    events_offset: 74738,
    project: `ringmaster`,
    cause: `merge`,
  }],
  events: [
    { run_id: RUN_ID, at: `2026-11-11T20:55:57.115Z`, kind: `start`, detail: `started` },
    { run_id: RUN_ID, at: `2026-11-11T20:55:57.137Z`, kind: `tool`, detail: `Bash: status` },
  ],
  queue: [{
    issue: `spy4x/ringmaster#62`,
    title: `Rebuild 15`,
    source: `milestone:Ringmaster on Seed`,
    rank: 19,
    status: `waiting`,
    reason: `blocked by spy4x/ringmaster#61`,
    attempts: 0,
    lease_until: null,
    run_id: RUN_ID,
    planned_at: `2026-11-11T20:50:47.819Z`,
    updated_at: `2026-11-11T20:53:48.459Z`,
    handoff: null,
    waits_on: `["spy4x/ringmaster#61"]`,
    exclusive: 1,
    merges: null,
    watches:
      `[{"pipeline":"https://ci.example.com/repos/7/pipeline/901","after":"Check the deploy."}]`,
    merge_after: 0,
    merge_stopped: 1,
  }],
  projects: [{
    name: `seed`,
    repo: `spy4x/seed`,
    added_at: `2026-11-07T22:17:41.362Z`,
    position: 4,
  }],
  project_limits: [{ project: `seed`, max_leads: 1, updated_at: `2026-11-11T20:40:51.725Z` }],
  project_priorities: [{
    project: `seed`,
    weight: 3,
    focus_until: `2026-11-20`,
    updated_at: `2026-11-15T12:21:51.145Z`,
  }],
  limit_changes: [{
    id: `01a1b6d2-d7cf-7580-bf9c-222915188203`,
    project: `seed`,
    old: 0,
    new: 1,
    at: `2026-11-07T16:23:53.530Z`,
  }],
  budget_changes: [{
    id: `01a1bc82-9e89-70aa-8105-8161264c8f66`,
    old: 300,
    new: 350,
    at: `2026-11-08T18:53:59.299Z`,
  }],
  load_holds: [
    { at: `2026-11-11T19:39:09.178Z`, signal: `load`, value: 16.04, lim: null, let_through: null },
    {
      at: `2026-11-18T03:10:00.000Z`,
      signal: `cpu-pressure`,
      value: 42.5,
      lim: 30,
      let_through: `["merge spy4x/seed#9"]`,
    },
  ],
  waiting: [{
    project: `seed`,
    kind: `question`,
    title: `A question`,
    url: `https://github.com/spy4x/seed/issues/1`,
    reason: `An agent asked you a question.`,
    author: `spy4x`,
    since: `2026-11-10T19:29:27Z`,
  }],
  waiting_checks: [{ repo: `spy4x/seed`, checked_at: `2026-11-11T20:45:54.012Z`, error: null }],
  asks: [{
    id: `0190f5c2-0000-7000-8000-0000000000a1`,
    project: `seed`,
    issue: null,
    run_id: OTHER_RUN_ID,
    source: OTHER_RUN_ID,
    kind: `decision`,
    question: `Keep the name?`,
    options: `[{"label":"Keep","detail":"No work."}]`,
    context: ``,
    url: null,
    created_at: `2026-11-11T20:53:47.992Z`,
    answer: null,
    answered_at: null,
    closed_at: null,
    commented_at: null,
  }],
  issue_links: [{
    from_issue: `spy4x/seed#2`,
    to_issue: `spy4x/seed#1`,
    kind: `related`,
    open: null,
    seen_at: `2026-11-07T19:41:48.673Z`,
    title: `The first step`,
  }],
  lessons: [{
    id: `01a1cc63-6434-74be-9626-93239735c2a6`,
    run_id: RUN_ID,
    at: `2026-11-11T20:53:48.212Z`,
    kind: `ci-wait`,
    minutes: 12.5,
    tokens: 4200,
    detail: `Waited on CI.`,
    status: `open`,
    closed_reason: null,
  }],
  pushes: [{
    id: `01a1b1cf-88b2-73b3-9519-fa6ed661612d`,
    at: `2026-11-06T17:02:10.610Z`,
    kind: `urgent`,
    title: `Background lead paused`,
    run_id: null,
  }],
  red_mains: [{ repo: `spy4x/seed`, pipeline: 412, issue: `spy4x/seed#880`, alerted: 1 }],
  releases: [
    {
      id: 1,
      source: `spy4x/ts-libs#310`,
      repo: `spy4x/ts-libs`,
      issue: `spy4x/ts-libs#305`,
      level: `minor`,
      recipe: RELEASE_RECIPE,
      version: `1.4.0`,
      stage: `tag-build`,
      pr: `spy4x/ts-libs#311`,
      head: `4f1c2a9d7e3b6c58a0d1e2f3b4c5d6e7f8a9b0c1`,
      bump: `{"pr":"spy4x/ts-libs#311","head":"4f1c2a9d7e3b6c58a0d1e2f3b4c5d6e7f8a9b0c1"}`,
      merge_commit: `9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b`,
      tag: `v1.4.0`,
      pipeline: `https://ci.example.com/repos/7/pipeline/902`,
      since: `2026-11-11T20:40:00.000Z`,
      after: null,
      error: null,
      joined_to: null,
      created_at: `2026-11-11T20:10:00.000Z`,
      updated_at: `2026-11-11T20:40:00.000Z`,
    },
    {
      id: 2,
      source: `spy4x/ts-libs#312`,
      repo: `spy4x/ts-libs`,
      issue: `spy4x/ts-libs#306`,
      level: `patch`,
      recipe: RELEASE_RECIPE,
      version: null,
      stage: `joined`,
      pr: null,
      head: null,
      bump: null,
      merge_commit: null,
      tag: null,
      pipeline: null,
      since: null,
      after: `Restart the service.`,
      error: null,
      joined_to: 1,
      created_at: `2026-11-11T20:20:00.000Z`,
      updated_at: `2026-11-11T20:21:00.000Z`,
    },
  ],
  meta: [{ key: `daily_budget_usd`, value: `200` }],
  sessions: [
    session(RUN_ID, { title: `Rebuild 3` }),
    session(IMPLEMENTER, {
      parent_id: RUN_ID,
      is_subagent: 1,
      agent_type: `implementer`,
      description: `Build the views`,
      spawn_tool_use_id: `toolu_01spawn`,
      started_at: `2026-11-11T20:05:00.000Z`,
      ended_at: `2026-11-11T20:45:00.000Z`,
    }),
    session(REVIEWER, {
      parent_id: RUN_ID,
      is_subagent: 1,
      agent_type: `reviewer`,
      started_at: `2026-11-11T20:50:00.000Z`,
      ended_at: `2026-11-11T21:00:00.000Z`,
    }),
    session(INTERACTIVE, {
      transcript_session: INTERACTIVE,
      started_at: `2026-11-11T03:00:00.000Z`,
      ended_at: `2026-11-11T03:30:00.000Z`,
    }),
  ],
  messages: [
    message(`01a1cc70-0000-7000-8000-0000000000a1`, RUN_ID, `2026-11-11T20:00:01.000Z`),
    // 901.25 seconds later: a stall.
    message(`01a1cc70-0000-7000-8000-0000000000a2`, RUN_ID, `2026-11-11T20:15:02.250Z`),
    message(`01a1cc70-0000-7000-8000-0000000000a3`, INTERACTIVE, `2026-11-11T03:00:00.000Z`),
    // 1200.5 seconds later: a stall whose length rounds on its half second.
    {
      ...message(`01a1cc70-0000-7000-8000-0000000000a4`, INTERACTIVE, `2026-11-11T03:20:00.500Z`),
      role: `user`,
      text: null,
    },
    message(`01a1cc70-0000-7000-8000-0000000000a5`, INTERACTIVE, `2026-11-11T03:20:30.000Z`),
  ],
  api_calls: [
    apiCall(`msg_01first`, RUN_ID, `2026-11-11T20:00:02.000Z`, 120_000),
    {
      ...apiCall(`msg_01afterci`, RUN_ID, `2026-11-11T20:30:00.000Z`, 33_333),
      model: `claude-sonnet-5`,
    },
    apiCall(`msg_01implementer`, IMPLEMENTER, `2026-11-11T20:10:00.000Z`, 50_001),
    apiCall(`msg_01interactive`, INTERACTIVE, `2026-11-11T03:00:05.000Z`, 7),
    apiCall(`msg_01unpriced`, INTERACTIVE, `2026-11-11T03:20:31.000Z`, null),
  ],
  tool_calls: [
    // 61.65 seconds is stored as 61.6499...: SQLite's round() gives 61.6, not 61.7.
    toolCall(`toolu_01ciwait`, RUN_ID, {
      input: CI_WAIT_INPUT,
      ended_at: `2026-11-11T20:21:01.650Z`,
      duration_ms: 61_650,
    }),
    toolCall(`toolu_01agent`, RUN_ID, {
      name: `Agent`,
      input: `{"subagent_type":"implementer-xhigh","prompt":"Build it"}`,
      output: ` \n\tAgent terminated early due to an API error: overloaded`,
    }),
    toolCall(`toolu_01resume`, RUN_ID, {
      name: `SendMessage`,
      input: `{"to":"a7f2c0de","message":"Check again"}`,
      duration_ms: 500,
      resumed_agent_id: `a7f2c0de`,
    }),
    toolCall(`toolu_01revert`, RUN_ID, {
      input: `{"command":"git revert HEAD"}`,
      started_at: `2026-11-11T20:40:00.000Z`,
      duration_ms: 2000,
      is_error: 1,
    }),
    // 1.25 seconds is exact in binary, so it rounds up to 1.3. The output holds a NUL, as 4 live
    // outputs do; node:sqlite reads TEXT only up to it.
    toolCall(`toolu_01escaped`, INTERACTIVE, {
      input: ESCAPED_INPUT,
      started_at: `2026-11-11T03:10:00.000Z`,
      duration_ms: 1250,
      output: `bin\0ary`,
    }),
    toolCall(`toolu_01repeat`, INTERACTIVE, {
      input: ESCAPED_INPUT,
      started_at: `2026-11-11T03:11:00.000Z`,
      ended_at: null,
      duration_ms: null,
      is_error: null,
      output: null,
    }),
    // No duration: the wait lasts until its session ends.
    toolCall(`toolu_01watch`, IMPLEMENTER, {
      input: `{"command":"gh run watch 42"}`,
      started_at: `2026-11-11T20:44:59.123Z`,
      ended_at: null,
      duration_ms: null,
    }),
    toolCall(`toolu_01read`, IMPLEMENTER, {
      name: `Read`,
      input: `{"file_path":"/srv/code/views.sql"}`,
      duration_ms: 30,
    }),
  ],
  transcript_files: [{
    path: `/srv/transcripts/${RUN_ID}.jsonl`,
    session_id: RUN_ID,
    offset: 642_306,
    mtime_ms: 1794166108856.0,
  }],
  pr_stats: [
    {
      url: PR_URL,
      repo: `spy4x/ringmaster-next`,
      number: 23,
      state: `MERGED`,
      merged_at: `2026-11-11T21:30:00Z`,
      additions: 54,
      deletions: 3,
      checked_at: `2026-11-11T21:31:00.000Z`,
    },
    {
      url: `https://github.com/spy4x/seed/pull/870`,
      repo: `spy4x/seed`,
      number: 870,
      state: `OPEN`,
      merged_at: null,
      additions: null,
      deletions: null,
      checked_at: `2026-11-11T21:31:00.000Z`,
    },
  ],
  session_prs: [
    {
      session_id: RUN_ID,
      url: PR_URL,
      repo: `spy4x/ringmaster-next`,
      number: 23,
      at: `2026-11-11T20:59:00.000Z`,
    },
    { session_id: REVIEWER, url: PR_URL, repo: null, number: null, at: `2026-11-11T21:00:00.000Z` },
    {
      session_id: INTERACTIVE,
      url: `https://github.com/spy4x/seed/pull/870`,
      repo: `spy4x/seed`,
      number: 870,
      at: `2026-11-11T03:25:00.000Z`,
    },
  ],
}

/** A pull request no session opened, so `v_output` does not count it. */
function prStats(repo: string, number: number, values: Partial<SqliteRow>): SqliteRow {
  return {
    url: `https://github.com/${repo}/pull/${number}`,
    repo,
    number,
    state: `MERGED`,
    merged_at: null,
    additions: 1,
    deletions: 1,
    checked_at: `2026-11-12T00:00:00.000Z`,
    title: `fix: a change`,
    merge_commit: `c0ffee${number}`,
    main_ci: null,
    ...values,
  }
}

/**
 * Engine rows the views read beyond {@link SAMPLE_ROWS}: two finished queue items, one held by the
 * other, and a step link, so `v_output` and `v_goal` count features, steps and dependencies; and
 * PRs for `v_red_main` and `v_goal`'s `reverts` and `red_main`.
 */
export const VIEW_ROWS: Record<string, SqliteRow[]> = {
  pr_stats: [
    // Two red merges on one day (2026-11-12 in UTC+7) and repository, inserted in URL order and
    // merged in the other, so `prs` must follow the merge order.
    prStats(`spy4x/ringmaster-next`, 101, {
      merged_at: `2026-11-11T22:00:00.000Z`,
      main_ci: `failure`,
    }),
    prStats(`spy4x/ringmaster-next`, 102, {
      merged_at: `2026-11-11T21:45:00.000Z`,
      main_ci: `error`,
    }),
    prStats(`spy4x/ringmaster-next`, 103, {
      merged_at: `2026-11-11T22:10:00.000Z`,
      main_ci: `success`,
    }),
    prStats(`spy4x/ringmaster-next`, 104, { merged_at: `2026-11-11T22:20:00.000Z` }),
    // The only row of 2026-11-03: `v_goal` has that day for its red merge alone.
    prStats(`spy4x/seed`, 105, { merged_at: `2026-11-03T03:00:00.000Z`, main_ci: `failure` }),
    // A merged revert whose title starts in upper case: SQLite's LIKE ignores case.
    prStats(`spy4x/seed`, 106, {
      merged_at: `2026-11-11T10:00:00.000Z`,
      title: `Revert "feat: a change"`,
    }),
    // Not merged, though it has a merge time: the state decides, so it is no revert and no red
    // merge.
    prStats(`spy4x/seed`, 107, {
      state: `CLOSED`,
      merged_at: `2026-11-11T11:00:00.000Z`,
      title: `revert: a change`,
      main_ci: `failure`,
    }),
  ],
  queue: [
    {
      ...SAMPLE_ROWS.queue[0],
      issue: `spy4x/ringmaster#49`,
      status: `done`,
      waits_on: null,
      updated_at: `2026-11-11T10:00:00.000Z`,
    },
    {
      ...SAMPLE_ROWS.queue[0],
      issue: `spy4x/ringmaster#50`,
      status: `done`,
      waits_on: null,
      updated_at: `2026-11-11T21:40:00.000Z`,
    },
  ],
  issue_links: [
    {
      ...SAMPLE_ROWS.issue_links[0],
      from_issue: `spy4x/ringmaster#49`,
      to_issue: `spy4x/ringmaster#50`,
      kind: `blocked_by`,
    },
    {
      ...SAMPLE_ROWS.issue_links[0],
      from_issue: `spy4x/ringmaster#50`,
      to_issue: `spy4x/ringmaster#21`,
      kind: `step_of`,
    },
  ],
}

/** A day of {@link OUTCOME_ROWS} holding every outcome, in the homelab's zone. */
export const OUTCOMES_DAY = `2026-10-01`
/** A day of {@link OUTCOME_ROWS} holding one lead run and nothing else. */
export const LEAD_ONLY_DAY = `2026-10-03`

/** A top-level lead run that started on {@link OUTCOMES_DAY} unless `values` says otherwise. */
function leadRun(
  n: number,
  status: string,
  result: string | null,
  values: Partial<SqliteRow> = {},
): SqliteRow {
  return {
    ...SAMPLE_ROWS.runs[0],
    id: `01a1cd00-0000-7000-8000-${String(n).padStart(12, `0`)}`,
    issue: null,
    cause: null,
    started_at: `2026-10-01T05:00:00.000Z`,
    status,
    result,
    ...values,
  }
}

/**
 * Runs for `v_goal`'s outcome counts. {@link OUTCOMES_DAY} counts 2 done, 2 handed, 6 parked,
 * 1 waiting and 1 blocked; {@link LEAD_ONLY_DAY} counts 1 blocked.
 */
export const OUTCOME_ROWS: Record<string, SqliteRow[]> = {
  runs: [
    leadRun(1, `done`, `{"status":"done"}`),
    // Only a parked run is handed: this one stays done, though it lists a merge.
    leadRun(2, `done`, `{"merge":["https://github.com/spy4x/seed/pull/1"]}`),
    leadRun(3, `parked`, `{"merge":["https://github.com/spy4x/seed/pull/2"]}`),
    // The old rule's outcome is the status itself, so this status counts as handed too.
    leadRun(4, `handed`, null),
    leadRun(5, `parked`, `{"merge":[]}`),
    leadRun(6, `parked`, `{"merge":{"url":"https://github.com/spy4x/seed/pull/3"}}`),
    leadRun(7, `parked`, `{"merge":"https://github.com/spy4x/seed/pull/4"}`),
    leadRun(8, `parked`, `{"merge":null}`),
    leadRun(9, `parked`, `{"status":"parked"}`),
    leadRun(10, `parked`, null),
    leadRun(11, `waiting`, null),
    leadRun(12, `blocked`, null),
    // A status outside the five counts in none.
    leadRun(13, `failed`, null),
    leadRun(14, `running`, null),
    // Neither a child run nor another mode is a lead run, whatever its outcome.
    leadRun(15, `done`, null, { parent: RUN_ID }),
    leadRun(16, `parked`, `{"merge":["https://github.com/spy4x/seed/pull/5"]}`, {
      parent: RUN_ID,
    }),
    leadRun(17, `done`, null, { mode: 1 }),
    leadRun(18, `blocked`, null, { mode: 4 }),
    // 2026-10-03 at 00:30 in UTC+7, still 2026-10-02 in UTC.
    leadRun(19, `blocked`, null, { started_at: `2026-10-02T17:30:00.000Z` }),
  ],
}

/**
 * Opens a SQLite database at `path` (in memory by default) with the old engine's tables. Foreign
 * keys stay off, as on the old engine's connections, so an event may name a run the file lacks.
 */
export function createOldEngine(path = `:memory:`): DatabaseSync {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false })
  db.exec(OLD_ENGINE_DDL)
  return db
}

/** Inserts `row` into `table`. */
export function insertRow(db: DatabaseSync, table: string, row: SqliteRow): void {
  const names = Object.keys(row)
  db.prepare(
    `INSERT INTO "${table}" (${names.map((name) => `"${name}"`).join(`, `)}) ` +
      `VALUES (${names.map(() => `?`).join(`, `)})`,
  ).run(...names.map((name) => row[name]))
}

/** Inserts every row of {@link SAMPLE_ROWS}, or of the given set. */
export function insertSample(db: DatabaseSync, sample = SAMPLE_ROWS): void {
  for (const [table, rows] of Object.entries(sample)) {
    for (const row of rows) insertRow(db, table, row)
  }
}
