import type { DatabaseSync } from "node:sqlite"
import {
  insertSample,
  OTHER_RUN_ID,
  RUN_ID,
  SAMPLE_ROWS,
  type SqliteRow,
  VIEW_ROWS,
} from "../../engine-mirror/testing/old-engine.ts"

/**
 * The moment the overview is read at: 05:00 on 12 November in the engine's zone, so every run of
 * the fixture's evening (UTC) falls on that local day.
 */
export const FIXTURE_NOW = `2026-11-11T22:00:00.000Z`

const run = SAMPLE_ROWS.runs[0]

/** Rows beyond the mirror's samples, so every card of the overview has something to show. */
export const OVERVIEW_ROWS: Record<string, SqliteRow[]> = {
  runs: [
    {
      ...run,
      id: OTHER_RUN_ID,
      name: `tick`,
      issue: `acme/seed#5`,
      project: `seed`,
      cwd: `/home/u/sync/code/seed`,
      started_at: `2026-11-11T18:00:00.000Z`,
      ended_at: `2026-11-11T18:30:00.000Z`,
      status: `failed`,
      cost_micros: 120_000_000,
      result: `{"status":"failed","prs":["https://github.com/acme/seed/pull/9"]}`,
    },
    {
      ...run,
      id: `01a1b000-0000-7000-8000-000000000003`,
      issue: null,
      mode: 4,
      started_at: `2026-11-08T10:00:00.000Z`,
      ended_at: `2026-11-08T10:05:00.000Z`,
      status: `done`,
      cost_micros: 4_200_000,
    },
  ],
  queue: [{
    ...SAMPLE_ROWS.queue[0],
    issue: `acme/seed#7`,
    title: `Parked item`,
    status: `blocked`,
    reason: `needs the owner`,
    attempts: 2,
    run_id: OTHER_RUN_ID,
    waits_on: null,
    updated_at: `2026-11-11T19:00:00.000Z`,
  }],
  waiting_checks: [{
    repo: `acme/ringmaster`,
    checked_at: `2026-11-11T20:40:00.000Z`,
    error: `HTTP 502`,
  }],
  meta: [{ key: `paused`, value: `moving to a new server` }],
}

/** The old engine's database the overview's parity is pinned on. */
export function insertOverviewFixture(db: DatabaseSync): void {
  insertSample(db)
  insertSample(db, VIEW_ROWS)
  insertSample(db, OVERVIEW_ROWS)
}

const sessionRow = SAMPLE_ROWS.sessions[0]
const apiCallRow = SAMPLE_ROWS.api_calls[0]
const SEED_SESSION = `01a1cc70-0000-7000-8000-0000000000b1`

/** A session of `slug`'s folder, and the one API call that is all it cost. */
export function spend(id: string, slug: string, startedAt: string, costMicros: number, over = {}) {
  return {
    session: {
      ...sessionRow,
      id,
      transcript_session: id,
      project: slug,
      started_at: startedAt,
      ended_at: startedAt,
      ...over,
    },
    call: {
      ...apiCallRow,
      message_id: `msg_${id.slice(-4)}`,
      session_id: id,
      at: startedAt,
      cost_micros: costMicros,
    },
  }
}

const SPEND = [
  // 02:00 on 12 November in the engine's zone.
  spend(SEED_SESSION, `-home-u-sync-code-seed`, `2026-11-11T19:00:00.000Z`, 2_500_000),
  spend(
    `${SEED_SESSION}:c0de`,
    `-home-u-sync-code-seed-apps`,
    `2026-11-11T19:10:00.000Z`,
    400_000,
    { parent_id: SEED_SESSION, is_subagent: 1, agent_type: `implementer` },
  ),
  // 12:00 on 10 November there.
  spend(
    `01a1cc70-0000-7000-8000-0000000000b2`,
    `-home-u-sync-code-worktrees-seed-feat-x`,
    `2026-11-10T05:00:00.000Z`,
    1_000_000,
  ),
  // A registered project with a dash in its name: only the names of the pages read its slug.
  spend(
    `01a1cc70-0000-7000-8000-0000000000b4`,
    `-home-u-sync-code-caldav-mcp`,
    `2026-11-11T19:20:00.000Z`,
    700_000,
  ),
  // Another project's, on the same day: it must not reach seed's page.
  spend(
    `01a1cc70-0000-7000-8000-0000000000b3`,
    `-home-u-sync-code-shop`,
    `2026-11-11T19:30:00.000Z`,
    9_000_000,
  ),
]

/**
 * Rows beyond the overview's, so a project's page has its own numbers in every card: seed's
 * sessions under real folder slugs and another project's beside them, a merged run of seed, an
 * open ask of ringmaster, a registered project that has nothing else yet, and one with a dash in
 * its name that has only a session.
 */
export const PROJECT_ROWS: Record<string, SqliteRow[]> = {
  runs: [{
    ...run,
    id: `01a1b000-0000-7000-8000-000000000004`,
    issue: `acme/seed#8`,
    cwd: `/home/u/sync/code/seed`,
    started_at: `2026-11-10T10:00:00.000Z`,
    ended_at: `2026-11-10T11:00:00.000Z`,
    status: `done`,
    cost_micros: 3_000_000,
  }],
  sessions: SPEND.map((row) => row.session),
  api_calls: SPEND.map((row) => row.call),
  asks: [{
    ...SAMPLE_ROWS.asks[0],
    id: `0190f5c2-0000-7000-8000-0000000000a2`,
    project: `ringmaster`,
    issue: `acme/ringmaster#49`,
    run_id: RUN_ID,
    source: `github`,
    kind: `action`,
    question: `Merge the PR`,
    options: `[]`,
    context: `Needs your merge.`,
    created_at: `2026-11-11T20:00:00.000Z`,
  }],
  projects: [{
    name: `zond`,
    repo: `acme/zond`,
    added_at: `2026-11-11T21:00:00.000Z`,
    position: 5,
  }, {
    name: `caldav-mcp`,
    repo: `acme/caldav-mcp`,
    added_at: `2026-11-11T21:00:00.000Z`,
    position: 6,
  }],
}

/** The overview's fixture and {@link PROJECT_ROWS}, which project pages are pinned on. */
export function insertProjectFixture(db: DatabaseSync): void {
  insertOverviewFixture(db)
  insertSample(db, PROJECT_ROWS)
}

/** The first moment the cards across projects count from {@link FIXTURE_NOW}: 7 × 24 hours back. */
export const ACROSS_SINCE = `2026-11-04T22:00:00.000Z`

/** A millisecond before {@link ACROSS_SINCE}, which the cards across projects leave out. */
const BEFORE = `2026-11-04T21:59:59.999Z`

const lessonRow = SAMPLE_ROWS.lessons[0]
const lesson = (id: string, kind: string, minutes: number | null, over = {}): SqliteRow => ({
  ...lessonRow,
  id: `01a1cc63-0000-7000-8000-0000000000${id}`,
  run_id: null,
  at: `2026-11-10T08:00:00.000Z`,
  kind,
  minutes,
  tokens: null,
  detail: `${kind} detail`,
  ...over,
})

const toolRow = SAMPLE_ROWS.tool_calls[0]
const ACROSS_SPEND = [
  // At the cutoff: counted.
  spend(`01a1cc70-0000-7000-8000-0000000000c1`, `-home-u-sync-code-zond`, ACROSS_SINCE, 300_000),
  // A millisecond before it: left out, though it would top the card.
  spend(`01a1cc70-0000-7000-8000-0000000000c2`, `-home-u-sync-code-zond`, BEFORE, 99_000_000),
]

/**
 * Rows for the cards across projects, beside {@link PROJECT_ROWS}: lessons of six categories, one
 * of them CI wait, a closed one, and lessons the card leaves out (no minutes, too old); a session,
 * a step that is also a CI wait, a lesson and a run on each side of the 7-day cutoff.
 */
export const ACROSS_ROWS: Record<string, SqliteRow[]> = {
  lessons: [
    lesson(`d1`, `CI wait`, 5, { detail: `Woodpecker queue`, tokens: 900 }),
    lesson(`d2`, `review_round`, 3, { detail: `Missed a test`, tokens: 100 }),
    lesson(`d3`, `Review round`, 2, { detail: `Second round` }),
    lesson(`d4`, `flaky test`, 4),
    lesson(`d5`, `docs`, 1.5),
    lesson(`d6`, `setup`, 1),
    // Past the card's five, with setup.
    lesson(`d7`, `retry`, 0.5),
    lesson(`d8`, `closed`, 50, { status: `closed`, closed_reason: `fixed` }),
    // No minutes, in a category the card shows: its detail must not count as one more.
    lesson(`d9`, `flaky test`, 0, { detail: `no time` }),
    lesson(`da`, `unmeasured`, null),
    lesson(`db`, `old`, 40, { at: BEFORE }),
    // At the cutoff, and long enough to show: counted.
    lesson(`dc`, `at cutoff`, 6, { at: ACROSS_SINCE }),
  ],
  sessions: ACROSS_SPEND.map((row) => row.session),
  api_calls: ACROSS_SPEND.map((row) => row.call),
  tool_calls: [{
    ...toolRow,
    id: `toolu_01old`,
    session_id: ACROSS_SPEND[1].session.id,
    started_at: BEFORE,
    ended_at: BEFORE,
    duration_ms: 9_000_000,
  }, {
    // The sample's CI-wait command, at the cutoff: a slow step and a measured CI wait.
    ...toolRow,
    id: `toolu_01cutoff`,
    session_id: ACROSS_SPEND[0].session.id,
    started_at: ACROSS_SINCE,
    ended_at: ACROSS_SINCE,
    duration_ms: 100_000,
  }],
  runs: [
    {
      ...run,
      id: `01a1b000-0000-7000-8000-0000000000c1`,
      started_at: ACROSS_SINCE,
      status: `timeout`,
    },
    { ...run, id: `01a1b000-0000-7000-8000-0000000000c2`, started_at: BEFORE, status: `failed` },
  ],
}

/** The project pages' fixture and {@link ACROSS_ROWS}. */
export function insertAcrossFixture(db: DatabaseSync): void {
  insertProjectFixture(db)
  insertSample(db, ACROSS_ROWS)
}
