/**
 * The overview's stall and run-stats reads give the rows `v_stalls` and `v_sessions` give, while
 * they read only the sessions they need (spy4x/issuemill#875). Each case runs alone on emptied
 * tables of one schema. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are
 * missing rather than skipping.
 */
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { readStalls } from "@server/engine-overview/banner.ts"
import { readRunStats } from "@server/engine-overview/runs.ts"
import { withEngineSchema } from "./engine-shadow-fixtures.ts"

const SINCE = new Date(`2026-11-29T05:00:00.000Z`)
/** `seconds` after {@link SINCE}, before it when negative. */
const after = (seconds: number) => new Date(SINCE.getTime() + seconds * 1000)
const RUN = `00000000-0000-7000-8000-000000000001`

/** Empties the tables the two reads look at. */
async function clear(sql: postgres.Sql) {
  await sql`DELETE FROM engine_messages`
  await sql`DELETE FROM engine_tool_calls`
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
