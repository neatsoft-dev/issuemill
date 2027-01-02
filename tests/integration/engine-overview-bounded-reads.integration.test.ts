/**
 * The overview's bounded reads give the rows their views give: stalls, run stats and spend by
 * folder slug (`v_stalls`, `v_sessions`) while they read only the sessions they need
 * (spy4x/issuemill#875),
 * and the CI waits and slowest steps (`v_ci_waits`, `v_slow_steps`) while they read only the tool
 * calls of their span (spy4x/issuemill#1258). Each case runs alone on emptied tables of one schema.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
 */
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readSessionSpend } from "@server/engine-overview/daily.ts"
import { readStalls } from "@server/engine-overview/banner.ts"
import { readKpis } from "@server/engine-overview/kpis.ts"
import { listRuns } from "@server/engine-overview/read.ts"
import { readRuns, readRunStats } from "@server/engine-overview/runs.ts"
import { readSlugSpendIn } from "@server/engine-overview/spend.ts"
import { type CiWaits, readCiWaitsIn } from "@server/engine-overview/time-lost.ts"
import { readSlowStepsIn, type StepRecord, toSlowStep } from "@server/engine-overview/slow-steps.ts"
import type { Span } from "@server/engine-overview/since.ts"
import { RunMode, RUNS_SHOWN } from "@domain/engine"
import { RunStatus } from "@server/engine-runs/run.ts"
import { engineTimeZone } from "@server/engine-settings/+lib.ts"
import { zonedDateTime } from "@spy4x/time/tz"
import { localDays } from "@server/engine-overview/days.ts"
import { withEngineSchema } from "./engine-shadow-fixtures.ts"

const SINCE = new Date(`2026-11-29T05:00:00.000Z`)
/** `seconds` after {@link SINCE}, before it when negative. */
const after = (seconds: number) => new Date(SINCE.getTime() + seconds * 1000)
const RUN = `00000000-0000-7000-8000-000000000001`
/** The span of the CI-wait and slow-step cases: one day from {@link SINCE}. */
const SPAN: Span = { since: SINCE, until: after(24 * 60 * 60) }

/** Empties the tables the reads look at. */
async function clear(sql: postgres.Sql) {
  await sql`DELETE FROM engine_messages`
  await sql`DELETE FROM engine_tool_calls`
  await sql`DELETE FROM engine_api_calls`
  await sql`DELETE FROM engine_sessions`
  await sql`DELETE FROM engine_runs`
}

/** A session `id` of transcript `t-<id>`; headless (a mirrored run of that id) unless told. */
async function session(
  sql: postgres.Sql,
  id: string,
  kind: `headless` | `interactive` | { parent: string; agentType: string; agentId: string },
) {
  const sub = typeof kind === `object`
  await sql`INSERT INTO engine_sessions (id, transcript_session, parent_id, is_subagent,
      agent_type, project)
    VALUES (${sub ? `t-${kind.parent}:${kind.agentId}` : id}, ${`t-${sub ? kind.parent : id}`},
      ${sub ? kind.parent : null}, ${sub}, ${sub ? kind.agentType : null}, 'p')`
  if (kind !== `headless`) return
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, deadline_sec,
      budget_micros, max_turns, allow, started_at, status)
    VALUES (${id}::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 600, 1000000, 10, '[]',
      ${SINCE}, 'done')`
}

interface StallCase {
  name: string
  kind: `headless` | `interactive`
  /** Message times, in seconds after {@link SINCE}. */
  at: number[]
  /** The stall ends kept, in seconds after {@link SINCE}. */
  kept: number[]
}

const STALL_CASES: StallCase[] = [
  { name: `a 700 s gap after since is kept`, kind: `headless`, at: [3600, 4300], kept: [4300] },
  {
    name: `a gap from a message before since to one after it is kept`,
    kind: `headless`,
    at: [-100, 600],
    kept: [600],
  },
  {
    name: `a gap wholly before since is dropped`,
    kind: `headless`,
    at: [-2000, -1000, -500, 50],
    kept: [],
  },
  {
    name: `a gap of 600 s is kept and one of 599 s is not`,
    kind: `headless`,
    at: [7200, 7799, 8399],
    kept: [8399],
  },
  {
    name: `an interactive session's gap is dropped`,
    kind: `interactive`,
    at: [3600, 4600],
    kept: [],
  },
  {
    name: `two messages at the same time end one stall, as lag gives`,
    kind: `headless`,
    at: [10800, 11800, 11800],
    kept: [11800],
  },
  {
    name: `a session with no message since since has no stall`,
    kind: `headless`,
    at: [-5000, -4000],
    kept: [],
  },
]

Deno.test(`the bounded stall read gives v_stalls' headless stall ends since a time`, async (t) => {
  await withEngineSchema(async (sql) => {
    for (const row of STALL_CASES) {
      await t.step(row.name, async () => {
        await clear(sql)
        await session(sql, RUN, row.kind)
        for (const seconds of row.at) {
          await sql`INSERT INTO engine_messages (uuid, session_id, at, role)
            VALUES (${uuidV7()}, ${RUN}, ${after(seconds)}, 'assistant')`
        }
        const view = await sql<{ toAt: Date }[]>`
          SELECT to_at AS "toAt" FROM v_stalls
          WHERE to_at >= ${SINCE} AND kind = 'headless' ORDER BY to_at`
        const read = await readStalls(sql, SINCE)
        expect(read).toEqual(view.map((stall) => stall.toAt))
        expect(read).toEqual(row.kept.map(after))
      })
    }
  })
})

interface ToolCall {
  name: string
  input: Record<string, string>
  durationMs: number | null
  resumed?: string
}

interface StatsCase {
  name: string
  /** The run's subagents: type and agent id. */
  subagents: { agentType: string; agentId: string }[]
  calls: ToolCall[]
  /** `null`: the id has no session. */
  stats: { reviewRounds: number; ciWaitSec: number } | null
}

const bash = (command: string, durationMs: number | null): ToolCall => ({
  name: `Bash`,
  input: { command },
  durationMs,
})

const STATS_CASES: StatsCase[] = [
  {
    name: `reviewer and design-reviewer spawns and a reviewer's resume each count a round`,
    subagents: [
      { agentType: `reviewer`, agentId: `a1` },
      { agentType: `design-reviewer`, agentId: `a2` },
    ],
    calls: [{ name: `SendMessage`, input: {}, durationMs: 10, resumed: `a1` }],
    stats: { reviewRounds: 3, ciWaitSec: 0 },
  },
  {
    name: `an implementer's spawn and resume count no round`,
    subagents: [{ agentType: `implementer-xhigh`, agentId: `a3` }],
    calls: [{ name: `SendMessage`, input: {}, durationMs: 10, resumed: `a3` }],
    stats: { reviewRounds: 0, ciWaitSec: 0 },
  },
  {
    name: `each CI command pattern counts its Bash time, other commands and tools do not`,
    subagents: [],
    calls: [
      bash(`gh pr checks 12 --watch`, 1000),
      bash(`gh run watch 5`, 2000),
      bash(`deno task e2e --watch`, 4000),
      bash(`curl https://woodpecker.example.com`, 8250),
      bash(`deno task check`, 16000),
      bash(`gh pr checks 13`, null),
      { name: `Read`, input: { command: `gh pr checks` }, durationMs: 32000 },
    ],
    stats: { reviewRounds: 0, ciWaitSec: 15.3 },
  },
  {
    name: `a run with no tool calls or subagents has zero of each`,
    subagents: [],
    calls: [],
    stats: { reviewRounds: 0, ciWaitSec: 0 },
  },
  { name: `an id with no session has no stats`, subagents: [], calls: [], stats: null },
]

Deno.test(`the bounded run stats read gives v_sessions' review rounds and CI wait`, async (t) => {
  await withEngineSchema(async (sql) => {
    for (const row of STATS_CASES) {
      await t.step(row.name, async () => {
        await clear(sql)
        if (row.stats) await session(sql, RUN, `headless`)
        for (const sub of row.subagents) await session(sql, uuidV7(), { parent: RUN, ...sub })
        for (const call of row.calls) {
          await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at,
              duration_ms, resumed_agent_id)
            VALUES (${uuidV7()}, ${RUN}, ${call.name}, ${JSON.stringify(call.input)}, ${SINCE},
              ${call.durationMs}, ${call.resumed ?? null})`
        }
        // A second session's calls and subagents, which neither read may count for the run.
        const other = `00000000-0000-7000-8000-000000000002`
        await session(sql, other, `headless`)
        await session(sql, uuidV7(), { parent: other, agentType: `reviewer`, agentId: `b1` })
        await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at,
            duration_ms)
          VALUES (${uuidV7()}, ${other}, 'Bash', '{"command":"gh pr checks"}', ${SINCE}, 5000)`
        const view = await sql<{ reviewRounds: string; ciWaitSec: number }[]>`
          SELECT review_rounds AS "reviewRounds", ci_wait_sec AS "ciWaitSec" FROM v_sessions
          WHERE id = ${RUN}`
        const read = (await readRunStats(sql, [RUN])).get(RUN)
        const viewStats = view.map((stats) => ({
          reviewRounds: Number(stats.reviewRounds),
          ciWaitSec: Number(stats.ciWaitSec),
        }))[0] ?? null
        const readStats = read
          ? { reviewRounds: read.reviewRounds, ciWaitSec: read.ciWaitSec }
          : null
        expect(readStats).toEqual(viewStats)
        expect(readStats).toEqual(row.stats)
      })
    }
  })
})

/** A plain session `id` of project `p`, ended `endedAt` seconds after {@link SINCE} when given. */
async function plainSession(
  sql: postgres.Sql,
  id: string,
  { endedAt = null, transcript = id }: { endedAt?: number | null; transcript?: string } = {},
) {
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project, ended_at)
    VALUES (${id}, ${transcript}, false, 'p', ${endedAt === null ? null : after(endedAt)})`
}

interface Call {
  session: string
  /** `Bash` unless told. */
  name?: string
  command: string
  /** Seconds after {@link SINCE}. */
  at: number
  durationMs: number | null
  /** Seconds after {@link SINCE}; `at` plus the duration unless told. */
  endedAt?: number | null
  isError?: boolean | null
}

/** Stores one tool call. */
async function toolCall(sql: postgres.Sql, call: Call) {
  const endedAt = call.endedAt !== undefined
    ? call.endedAt
    : call.durationMs === null
    ? null
    : call.at + call.durationMs / 1000
  await sql`INSERT INTO engine_tool_calls (id, session_id, name, input, started_at, ended_at,
      duration_ms, is_error)
    VALUES (${uuidV7()}, ${call.session}, ${call.name ?? `Bash`},
      ${JSON.stringify({ command: call.command })}, ${after(call.at)},
      ${endedAt === null ? null : after(endedAt)}, ${call.durationMs}, ${call.isError ?? null})`
}

/** Stores one API call of `session` at `at` seconds after {@link SINCE}. */
async function apiCall(sql: postgres.Sql, session: string, at: number, costMicros: number | null) {
  await sql`INSERT INTO engine_api_calls (message_id, session_id, at, model, input_tokens,
      output_tokens, cache_read_tokens, cache_write_5m_tokens, cache_write_1h_tokens, cost_micros)
    VALUES (${uuidV7()}, ${session}, ${after(at)}, 'opus', 1, 1, 0, 0, 0, ${costMicros})`
}

const S1 = `session-1`
const S2 = `session-2`
const S3 = `session-3`

interface CiCase {
  name: string
  seed: (sql: postgres.Sql) => Promise<void>
  ci: CiWaits
}

const NONE: CiWaits = { waits: 0, sec: null, micros: null }

/**
 * `actual` is `expected`, its seconds to a millionth: a sum of doubles depends on the order
 * Postgres adds the rows in, which no query here fixes.
 */
function expectWaits(actual: CiWaits, expected: CiWaits) {
  expect({ ...actual, sec: null }).toEqual({ ...expected, sec: null })
  if (expected.sec === null) expect(actual.sec).toBeNull()
  else expect(actual.sec).toBeCloseTo(expected.sec, 6)
}

const CI_CASES: CiCase[] = [
  {
    name: `each of the four CI patterns in a Bash command inside the span counts`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await toolCall(sql, { session: S1, command: `gh pr checks 12`, at: 10, durationMs: 1000 })
      await toolCall(sql, { session: S1, command: `gh run watch 5`, at: 20, durationMs: 2000 })
      await toolCall(sql, {
        session: S1,
        command: `deno task e2e --watch`,
        at: 30,
        durationMs: 4000,
      })
      await toolCall(sql, {
        session: S1,
        command: `curl https://woodpecker.example.com`,
        at: 40,
        durationMs: 8250,
      })
    },
    ci: { waits: 4, sec: 15.3, micros: 0 },
  },
  {
    name: `a non-matching Bash command and a matching command in another tool count nothing`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await toolCall(sql, { session: S1, command: `deno task check`, at: 10, durationMs: 1000 })
      await toolCall(sql, {
        session: S1,
        name: `Read`,
        command: `gh pr checks 12`,
        at: 20,
        durationMs: 1000,
      })
    },
    ci: NONE,
  },
  {
    name: `a wait started before since or at until counts nothing`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await toolCall(sql, { session: S1, command: `gh pr checks 1`, at: -1, durationMs: 5000 })
      await toolCall(sql, {
        session: S1,
        command: `gh pr checks 2`,
        at: 24 * 60 * 60,
        durationMs: 5000,
      })
    },
    ci: NONE,
  },
  {
    name: `a wait with no duration counts the time to its session's end`,
    seed: async (sql) => {
      await plainSession(sql, S1, { endedAt: 130 })
      await toolCall(sql, { session: S1, command: `gh pr checks 1`, at: 100, durationMs: null })
    },
    ci: { waits: 1, sec: 30, micros: 0 },
  },
  {
    name: `a wait of 0 ms or less counts nothing`,
    seed: async (sql) => {
      await plainSession(sql, S1, { endedAt: 50 })
      await toolCall(sql, { session: S1, command: `gh pr checks 1`, at: 10, durationMs: 0 })
      await toolCall(sql, { session: S1, command: `gh pr checks 2`, at: 100, durationMs: null })
    },
    ci: NONE,
  },
  {
    name: `a wait costs its session's next API call, 0 with none, nothing with a null cost`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await plainSession(sql, S2)
      await plainSession(sql, S3)
      // S1: the call before the wait ends and the later of two after it are not its next call.
      await toolCall(sql, { session: S1, command: `gh pr checks 1`, at: 10, durationMs: 5000 })
      await apiCall(sql, S1, 12, 777)
      await apiCall(sql, S1, 15, 1234)
      await apiCall(sql, S1, 20, 9999)
      await toolCall(sql, { session: S2, command: `gh pr checks 2`, at: 10, durationMs: 5000 })
      await apiCall(sql, S2, 5, 888)
      await toolCall(sql, { session: S3, command: `gh pr checks 3`, at: 10, durationMs: 5000 })
      await apiCall(sql, S3, 16, null)
    },
    ci: { waits: 3, sec: 15, micros: 1234 },
  },
  {
    name: `a wait whose session row is missing counts nothing`,
    seed: async (sql) => {
      await toolCall(sql, { session: S1, command: `gh pr checks 1`, at: 10, durationMs: 5000 })
    },
    ci: NONE,
  },
  { name: `no waits at all count 0 with null sums`, seed: async () => {}, ci: NONE },
]

Deno.test(`the bounded CI-wait read gives v_ci_waits' count, seconds and cost in a span`, async (t) => {
  await withEngineSchema(async (sql) => {
    for (const row of CI_CASES) {
      await t.step(row.name, async () => {
        await clear(sql)
        await row.seed(sql)
        const [view] = await sql<(Omit<CiWaits, `micros`> & { micros: string | null })[]>`
          SELECT COUNT(*)::int4 AS waits, SUM(sec)::float8 AS sec,
            SUM(ROUND(cost_usd * 1e6)::int8)::int8 AS micros
          FROM v_ci_waits WHERE at >= ${SPAN.since} AND at < ${SPAN.until}`
        const read = await readCiWaitsIn(sql, SPAN)
        expectWaits(read, { ...view, micros: view.micros === null ? null : Number(view.micros) })
        expectWaits(read, row.ci)
      })
    }
  })
})

/** The slowest steps `v_slow_steps` gives in {@link SPAN}, read as the card read them before. */
async function viewSlowSteps(sql: postgres.Sql) {
  const rows = await sql<StepRecord[]>`
    SELECT left(tool, 100) AS tool, project, run_id::text AS "runId",
      run_issue AS "runIssue", sec::float8 AS sec, is_error AS "isError"
    FROM v_slow_steps WHERE at >= ${SPAN.since} AND at < ${SPAN.until}
    ORDER BY sec DESC, at DESC, session_id LIMIT 5`
  return rows.map((row) => toSlowStep(row, []))
}

/** Tool calls of `session` named by their durations in ms, `at` 10 s apart from 100 s on. */
async function timed(sql: postgres.Sql, session: string, durations: (number | null)[]) {
  for (const [i, durationMs] of durations.entries()) {
    await toolCall(sql, {
      session,
      name: `T${durationMs}`,
      command: `sleep`,
      at: 100 + i * 10,
      durationMs,
    })
  }
}

interface SlowCase {
  name: string
  seed: (sql: postgres.Sql) => Promise<void>
  /** The steps listed, as `tool sec run failed`. */
  steps: string[]
}

const SLOW_CASES: SlowCase[] = [
  {
    name: `the top five by rounded seconds, ties by the later start and then the session`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await plainSession(sql, S2)
      await timed(sql, S1, [9000, 500, 7000, 6000, 700, 3000])
      // 7,040 ms rounds to 7 s like S1's 7,000 ms, and starts later; S2's 6,000 ms starts with
      // S1's, and S1 sorts first.
      await toolCall(sql, { session: S1, name: `Later`, command: `x`, at: 500, durationMs: 7040 })
      await toolCall(sql, { session: S2, name: `Twin`, command: `x`, at: 130, durationMs: 6000 })
    },
    steps: [
      `T9000 9 own session false`,
      `Later 7 own session false`,
      `T7000 7 own session false`,
      `T6000 6 own session false`,
      `Twin 6 own session false`,
    ],
  },
  {
    name: `1,150 ms then 1,050 ms tie at 1.1 s in fifth place and the later one is listed`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await timed(sql, S1, [5000, 4000, 3000, 2000, 1150, 1050])
    },
    steps: [
      `T5000 5 own session false`,
      `T4000 4 own session false`,
      `T3000 3 own session false`,
      `T2000 2 own session false`,
      `T1050 1.1 own session false`,
    ],
  },
  {
    name: `fewer than five calls are all listed`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await timed(sql, S1, [1000, 3000])
    },
    steps: [`T3000 3 own session false`, `T1000 1 own session false`],
  },
  {
    name: `a call with no duration or outside the span is not listed`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await timed(sql, S1, [null, 1000])
      await toolCall(sql, { session: S1, name: `Early`, command: `x`, at: -1, durationMs: 9000 })
      await toolCall(sql, {
        session: S1,
        name: `Late`,
        command: `x`,
        at: 24 * 60 * 60,
        durationMs: 9000,
      })
    },
    steps: [`T1000 1 own session false`],
  },
  {
    name: `a call whose session row is missing is not listed and does not raise the bound`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      await timed(sql, S1, [9000, 8000, 7000, 6000, 1000])
      await toolCall(sql, { session: S2, name: `Lost`, command: `x`, at: 50, durationMs: 100000 })
    },
    steps: [
      `T9000 9 own session false`,
      `T8000 8 own session false`,
      `T7000 7 own session false`,
      `T6000 6 own session false`,
      `T1000 1 own session false`,
    ],
  },
  {
    name: `a session with a run names it and one without is an own session`,
    seed: async (sql) => {
      await plainSession(sql, S1, { transcript: RUN })
      await plainSession(sql, S2)
      await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
          budget_micros, max_turns, allow, started_at, status)
        VALUES (${RUN}::uuid, 'lead', 3, 'opus', 'medium', '/home/me', 'acme/x#42', 600,
          1000000, 10, '[]', ${SINCE}, 'done')`
      await timed(sql, S1, [2000])
      await toolCall(sql, { session: S2, name: `Own`, command: `x`, at: 10, durationMs: 1000 })
    },
    steps: [`T2000 2 run #42 false`, `Own 1 own session false`],
  },
  {
    name: `an error is a failed step, and a call with no error flag is not`,
    seed: async (sql) => {
      await plainSession(sql, S1)
      for (const [i, isError] of [true, false, null].entries()) {
        await toolCall(sql, {
          session: S1,
          name: `E${isError}`,
          command: `x`,
          at: i,
          durationMs: 3000 - i * 1000,
          isError,
        })
      }
    },
    steps: [`Etrue 3 own session true`, `Efalse 2 own session false`, `Enull 1 own session false`],
  },
]

Deno.test(`the bounded slow-step read gives v_slow_steps' five slowest calls in a span`, async (t) => {
  await withEngineSchema(async (sql) => {
    for (const row of SLOW_CASES) {
      await t.step(row.name, async () => {
        await clear(sql)
        await row.seed(sql)
        const read = await readSlowStepsIn(sql, SPAN, [])
        expect(read).toEqual(await viewSlowSteps(sql))
        expect(read.map((step) => `${step.tool} ${step.sec} ${step.run} ${step.failed}`))
          .toEqual(row.steps)
      })
    }
  })
})

/**
 * A session of `project`, started `startedAt` s after {@link SINCE}, with one API call per cost, an
 * hour apart, so each in a bin of its own.
 */
async function spent(
  sql: postgres.Sql,
  project: string,
  startedAt: number | null,
  costs: (number | null)[],
) {
  const id = uuidV7()
  await sql`INSERT INTO engine_sessions (id, transcript_session, is_subagent, project, started_at)
    VALUES (${id}, ${id}, false, ${project},
      ${startedAt === null ? null : after(startedAt)})`
  for (const [hour, cost] of costs.entries()) await apiCall(sql, id, hour * 3600, cost)
}

Deno.test(`the spend read gives v_sessions' cost and session count by slug in a span`, async () => {
  await withEngineSchema(async (sql) => {
    await spent(sql, `a`, 0, [1_000_001, 2])
    await spent(sql, `a`, 10, [5, null])
    await spent(sql, `no-calls`, 10, [])
    await spent(sql, `unpriced`, 10, [null, null])
    await spent(sql, `before`, -1, [7])
    await spent(sql, `no-start`, null, [7])
    await spent(sql, `at-until`, 100, [9])
    const a = { project: `a`, micros: 1_000_008, sessions: 2 }
    const rest = [
      { project: `no-calls`, micros: 0, sessions: 1 },
      { project: `unpriced`, micros: 0, sessions: 1 },
    ]
    const spans: { until: Date | null; rows: typeof rest }[] = [
      { until: after(100), rows: [a, ...rest] },
      { until: null, rows: [a, { project: `at-until`, micros: 9, sessions: 1 }, ...rest] },
    ]
    for (const { until, rows } of spans) {
      const view = await sql<{ project: string; micros: string; sessions: number }[]>`
        SELECT project, COALESCE(SUM(ROUND(cost_usd * 1e6)::int8), 0)::int8 AS micros,
          COUNT(*)::int4 AS sessions
        FROM v_sessions WHERE started_at >= ${SINCE}
          AND (${until}::timestamptz IS NULL OR started_at < ${until})
        GROUP BY project ORDER BY project`
      const read = await readSlugSpendIn(sql, { since: SINCE, until })
      expect(read).toEqual(view.map((row) => ({ ...row, micros: Number(row.micros) })))
      expect(read).toEqual(rows)
    }
  })
})

Deno.test(`the session spend read gives v_sessions' rows for each kind of session in a span`, async () => {
  await withEngineSchema(async (sql) => {
    // Seconds after SINCE a session started, and its calls as [seconds after SINCE, micros]; the
    // calls an hour apart fall into bins of their own.
    const start = async (id: string, at: number | null, calls: [number, number | null][] = []) => {
      await sql`UPDATE engine_sessions SET started_at = ${at === null ? null : after(at)}
        WHERE id = ${id}`
      for (const [second, micros] of calls) await apiCall(sql, id, second, micros)
    }
    await session(sql, RUN, `headless`)
    await start(RUN, 10, [[0, 1_000_001], [1, 2], [3600, 30], [7200, null]])
    const sub = { parent: RUN, agentType: `reviewer`, agentId: `r` }
    await session(sql, `sub`, sub)
    await start(`t-${RUN}:r`, 20, [[0, 5]])
    // Inserted against the order of their ids, which settles a tie.
    await session(sql, `tie-b`, `interactive`)
    await start(`tie-b`, 30, [[0, 12]])
    await session(sql, `tie-a`, `interactive`)
    await start(`tie-a`, 30, [[0, 11]])
    await session(sql, `no-calls`, `interactive`)
    await start(`no-calls`, 40)
    await session(sql, `unpriced`, `interactive`)
    await start(`unpriced`, 0, [[0, null], [3600, null]])
    // Started before the span, its calls inside it.
    await session(sql, `before`, `interactive`)
    await start(`before`, -1, [[10, 7]])
    await session(sql, `no-start`, `interactive`)
    await start(`no-start`, null, [[10, 7]])
    await session(sql, `at-until`, `interactive`)
    await start(`at-until`, 100, [[100, 9]])

    const row = (kind: string, at: number, micros: number) => ({
      project: `p`,
      kind,
      startedAt: after(at),
      micros,
    })
    const rows = [
      row(`interactive`, 0, 0),
      row(`headless`, 10, 1_000_033),
      row(`subagent`, 20, 5),
      row(`interactive`, 30, 11),
      row(`interactive`, 30, 12),
      row(`interactive`, 40, 0),
    ]
    const spans: { since: Date; until: Date | null; rows: typeof rows }[] = [
      { since: SINCE, until: after(100), rows },
      { since: SINCE, until: null, rows: [...rows, row(`interactive`, 100, 9)] },
      { since: after(101), until: null, rows: [] },
    ]
    for (const { since, until, rows } of spans) {
      const view = await sql<{ micros: string }[]>`
        SELECT project, kind, started_at AS "startedAt",
          COALESCE(ROUND(cost_usd * 1e6), 0)::int8 AS micros
        FROM v_sessions WHERE started_at >= ${since}
          AND (${until}::timestamptz IS NULL OR started_at < ${until})
        ORDER BY started_at, id`
      const read = await readSessionSpend(sql, { since, until })
      expect(read).toEqual(view.map((row) => ({ ...row, micros: Number(row.micros) })))
      expect(read).toEqual(rows)
    }
  })
})

/** Wraps a postgres.js client to count total rows returned by executed queries. */
function countingSql(sql: postgres.Sql) {
  let rows = 0
  let queries = 0
  const proxy = new Proxy(sql, {
    apply(target, thisArg, args) {
      const query = Reflect.apply(target, thisArg, args)
      if (!Array.isArray(args[0])) return query
      const then = query.then.bind(query)
      query.then = (onFulfilled: unknown, onRejected: unknown) => {
        queries += 1
        return then(
          (result: unknown) => {
            if (Array.isArray(result)) rows += result.length
            return typeof onFulfilled === `function` ? onFulfilled(result) : result
          },
          onRejected,
        )
      }
      return query
    },
  })
  return {
    sql: proxy as postgres.Sql,
    reset() {
      rows = 0
      queries = 0
    },
    get rows() {
      return rows
    },
    get queries() {
      return queries
    },
  }
}

/** Inserts rows into `engine_runs` with the given ids, issues, timestamps, statuses and costs. */
async function insertOldRuns(
  sql: postgres.Sql,
  rows: {
    id: string
    issue: string
    startedAt: string
    status?: string
    costMicros?: number
  }[],
) {
  if (rows.length === 0) return
  await sql`INSERT INTO engine_runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
      budget_micros, max_turns, allow, started_at, status, cost_micros)
    SELECT r.id::uuid, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/home/me', r.issue, 600,
      1000000, 10, '[]', r.started_at::timestamptz, r.status, r.cost_micros
    FROM unnest(
      ${rows.map((r) => r.id)}::text[],
      ${rows.map((r) => r.issue)}::text[],
      ${rows.map((r) => r.startedAt)}::text[],
      ${rows.map((r) => r.status ?? `done`)}::text[],
      ${rows.map((r) => r.costMicros ?? 0)}::bigint[]
    ) AS r(id, issue, started_at, status, cost_micros)`
}

Deno.test(`readRuns fetches bounded batches when filtering by project or sees`, async () => {
  await withEngineSchema(async (sql) => {
    await clear(sql)
    await sql`DELETE FROM runs`
    const baseMs = Date.parse(`2026-11-29T05:00:00.000Z`)
    const atSec = (offset: number) => new Date(baseMs - offset * 1000).toISOString()

    // 250 target runs (newest) + 250 other runs (older) = 500 total.
    const rows = [
      ...Array.from({ length: 250 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${i + 1}`,
        startedAt: atSec(i),
      })),
      ...Array.from({ length: 250 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${i + 1}`,
        startedAt: atSec(250 + i),
      })),
    ]
    await insertOldRuns(sql, rows)

    const counted = countingSql(sql)
    const byProject = await readRuns(counted.sql, `target`)
    expect(byProject.map((r) => r.id)).toEqual(rows.slice(0, RUNS_SHOWN).map((r) => r.id))
    expect(counted.rows).toBeLessThanOrEqual(200)

    counted.reset()
    const bySees = await readRuns(counted.sql, null, (project) => project === `target`)
    expect(bySees.map((r) => r.id)).toEqual(rows.slice(0, RUNS_SHOWN).map((r) => r.id))
    expect(counted.rows).toBeLessThanOrEqual(200)

    // Multi-batch with identical TIMESTAMPTZ(3) timestamp across the batch boundary (rows 200 and 201).
    await clear(sql)
    const tieAt = `2026-11-29T04:00:00.123Z`
    const tieHi = `ffffffff-ffff-7fff-8fff-ffffffffffff`
    const tieLo = `00000000-0000-7000-8000-000000000001`
    const multiRows = [
      ...Array.from({ length: 199 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${i + 1}`,
        startedAt: atSec(i),
      })),
      { id: tieHi, issue: `acme/other#200`, startedAt: tieAt },
      { id: tieLo, issue: `acme/target#0`, startedAt: tieAt },
      ...Array.from({ length: RUNS_SHOWN - 1 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${i + 1}`,
        startedAt: atSec(20_000 + i),
      })),
      ...Array.from({ length: 200 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${300 + i}`,
        startedAt: atSec(30_000 + i),
      })),
    ]
    await insertOldRuns(sql, multiRows)
    counted.reset()
    const multi = await readRuns(counted.sql, `target`)
    expect(multi.map((r) => r.id)).toEqual(
      multiRows.slice(200, 200 + RUNS_SHOWN).map((r) => r.id),
    )
    expect(counted.rows).toBeLessThanOrEqual(400)
  })
})

Deno.test(`readKpis with counts reads only the last 30 engine days plus running runs`, async () => {
  await withEngineSchema(async (sql) => {
    await clear(sql)
    await sql`DELETE FROM runs`
    const now = new Date(`2026-11-29T05:00:00.000Z`)
    const day30Start = zonedDateTime(localDays(now, 30)[0], `00:00`, engineTimeZone())
    const beforeDay30 = new Date(day30Start.getTime() - 1000).toISOString()
    const atDay30 = day30Start.toISOString()
    const recent = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000).toISOString()

    // Old engine: 50 done before 30d, 1 running before 30d, 1 done at exact 30d boundary, 1 recent.
    const oldRows = [
      ...Array.from({ length: 50 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${i + 1}`,
        startedAt: beforeDay30,
        costMicros: 50_000,
      })),
      {
        id: uuidV7(),
        issue: `acme/target#101`,
        startedAt: beforeDay30,
        status: `running`,
        costMicros: 1_000,
      },
      {
        id: uuidV7(),
        issue: `acme/target#102`,
        startedAt: atDay30,
        costMicros: 3_000,
      },
      {
        id: uuidV7(),
        issue: `acme/target#103`,
        startedAt: recent,
        costMicros: 1_000,
      },
    ]
    await insertOldRuns(sql, oldRows)

    // New engine: 50 done before 30d, 1 running before 30d, 1 recent.
    const newRows = [
      ...Array.from({ length: 50 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${201 + i}`,
        startedAt: beforeDay30,
        status: RunStatus.Done,
        costMicros: 50_000,
      })),
      {
        id: uuidV7(),
        issue: `acme/target#301`,
        startedAt: beforeDay30,
        status: RunStatus.Running,
        costMicros: 2_000,
      },
      {
        id: uuidV7(),
        issue: `acme/target#302`,
        startedAt: recent,
        status: RunStatus.Done,
        costMicros: 2_000,
      },
    ]
    await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, issue, deadline_sec,
        budget_micros, max_turns, allow, started_at, ended_at, status, cost_micros,
        estimate_micros, account)
      SELECT r.id::uuid, 'lead', ${RunMode.Lead}, 'opus', 'medium', '/home/me', r.issue, 600,
        1000000, 10, '{}', r.started_at::timestamptz,
        CASE WHEN r.status = ${RunStatus.Running} THEN NULL ELSE r.started_at::timestamptz END,
        r.status, r.cost_micros, 0, 'acc'
      FROM unnest(
        ${newRows.map((r) => r.id)}::text[],
        ${newRows.map((r) => r.issue)}::text[],
        ${newRows.map((r) => r.startedAt)}::text[],
        ${newRows.map((r) => r.status)}::int2[],
        ${newRows.map((r) => r.costMicros)}::bigint[]
      ) AS r(id, issue, started_at, status, cost_micros)`

    const counted = countingSql(sql)
    const kpis = await readKpis(counted.sql, now, (project) => project === `target`)
    expect(kpis).toMatchObject({
      runningNow: 2,
      cost7Micros: 3_000,
      cost30Micros: 6_000,
    })
    // Only the 3 old-engine kept rows (running, boundary, recent) and 2 new-engine kept rows
    // (running, recent) are read from Postgres, never the 100 completed runs older than 30 days.
    expect(counted.rows).toBe(5)
  })
})

Deno.test(`listRuns fetches bounded batches and keeps exact matches across batch boundaries`, async () => {
  await withEngineSchema(async (sql, app) => {
    await clear(sql)
    await sql`DELETE FROM runs`
    const baseMs = Date.parse(`2026-11-29T05:00:00.000Z`)
    const atSec = (offset: number) => new Date(baseMs - offset * 1000).toISOString()

    // 250 target runs (newest) + 250 other runs (older) = 500 total.
    const rows = [
      ...Array.from({ length: 250 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${i + 1}`,
        startedAt: atSec(i),
      })),
      ...Array.from({ length: 250 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${i + 1}`,
        startedAt: atSec(250 + i),
      })),
    ]
    await insertOldRuns(sql, rows)

    const countedApp = countingSql(app)
    const found = await listRuns(countedApp.sql, { project: `target`, limit: 5 }, () => true)
    expect(found.map((r) => r.id)).toEqual(rows.slice(0, 5).map((r) => r.id))
    expect(countedApp.rows).toBeLessThanOrEqual(200)

    // Multi-batch with identical TIMESTAMPTZ(3) timestamp across the batch boundary + sees filter.
    await clear(sql)
    const tieAt = `2026-11-29T04:00:00.123Z`
    const tieHi = `ffffffff-ffff-7fff-8fff-ffffffffffff`
    const tieLo = `00000000-0000-7000-8000-000000000001`
    const multiRows = [
      ...Array.from({ length: 199 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${i + 1}`,
        startedAt: atSec(i),
      })),
      { id: tieHi, issue: `acme/other#200`, startedAt: tieAt },
      { id: tieLo, issue: `acme/target#0`, startedAt: tieAt },
      ...Array.from({ length: 4 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/target#${i + 1}`,
        startedAt: atSec(20_000 + i),
      })),
      ...Array.from({ length: 200 }, (_, i) => ({
        id: uuidV7(),
        issue: `acme/other#${300 + i}`,
        startedAt: atSec(30_000 + i),
      })),
    ]
    await insertOldRuns(sql, multiRows)
    countedApp.reset()
    const multi = await listRuns(
      countedApp.sql,
      { project: `target`, limit: 5 },
      (owner) => owner.issue?.startsWith(`acme/target#`) ?? false,
    )
    expect(multi.map((r) => r.id)).toEqual(multiRows.slice(200, 205).map((r) => r.id))
    expect(countedApp.rows).toBeLessThanOrEqual(400)
  })
})
