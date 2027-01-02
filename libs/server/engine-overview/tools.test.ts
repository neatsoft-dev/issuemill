import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  type AnswerRecord,
  type AskRecord,
  type BlockedRecord,
  waitingRows,
} from "@server/engine-overview/waiting.ts"
import {
  callTool,
  type EngineReader,
  MCP_READ_TIMEOUT_MS,
  needsMe,
  RUN_LIST_DEFAULT,
  SPEND_DAYS_MAX,
  tokenReader,
  ToolInputError,
} from "./tools.ts"
import { UserRole } from "@domain/identity"
import type postgres from "postgres"

const RUN = `01900000-0000-7000-8000-000000000001`
const at = (hour: number) => new Date(Date.UTC(2026, 10, 12, hour))
const OPTIONS = [{ label: `Ship`, detail: `Today` }, { label: `Wait`, detail: `` }]

const ask = (id: string, over: Partial<AskRecord>): AskRecord => ({
  id: `01900000-0000-7000-8000-0000000000${id}`,
  project: `seed`,
  issue: null,
  runId: null,
  kind: `action`,
  question: `Question ${id}`,
  options: [],
  context: `Context ${id}`,
  url: null,
  source: `run:${RUN}`,
  createdAt: at(Number.parseInt(id, 16) % 24),
  ...over,
})

const BLOCKED: BlockedRecord = {
  issue: `acme/shop#7`,
  title: `Fix sync`,
  reason: `CI red`,
  runId: null,
  blockedAt: at(0),
}

/** Now's rows for the asks and blocked items, through `waitingRows`, as `needs_me` answers them. */
const answer = (asks: AskRecord[], blocked: BlockedRecord[] = [], answers: AnswerRecord[] = []) =>
  needsMe(
    { rows: waitingRows(asks, blocked, [], answers), checkedAt: null, failures: [] },
    { signIns: [], heldGroups: [] },
  ).rows

describe(`needsMe`, () => {
  it(`puts a decision's id, options and context under ask, with an empty reason`, () => {
    const decision = ask(`a1`, { kind: `decision`, runId: RUN, options: OPTIONS })
    expect(answer([decision])).toEqual([{
      project: `seed`,
      kind: `decision`,
      title: `Question a1`,
      url: null,
      issue: null,
      runId: RUN,
      reason: ``,
      since: decision.createdAt.toISOString(),
      ask: { id: decision.id, options: OPTIONS, context: `Context a1` },
    }])
  })

  it(`leaves out a decision without valid options`, () => {
    expect(answer([ask(`a1`, { kind: `decision`, options: [] })])).toEqual([])
  })

  it(`gives a question its parsed options and an action none, each with its context as the reason`, () => {
    const rows = answer([
      ask(`a1`, { kind: `question`, options: OPTIONS }),
      ask(`a2`, { kind: `question` }),
      ask(`a3`, { kind: `action` }),
    ])
    expect(rows.map((row) => [row.kind, row.reason, row.ask])).toEqual([
      [`question`, `Context a1`, { id: ask(`a1`, {}).id, options: OPTIONS, context: `` }],
      [`question`, `Context a2`, { id: ask(`a2`, {}).id, options: [], context: `` }],
      [`action`, `Context a3`, { id: ask(`a3`, {}).id, options: [], context: `` }],
    ])
  })

  it(`answers a blocked item with its reason and no ask`, () => {
    expect(answer([], [BLOCKED])).toEqual([{
      project: `shop`,
      kind: `blocked`,
      title: `Fix sync`,
      url: null,
      issue: `acme/shop#7`,
      runId: null,
      reason: `CI red`,
      since: at(0).toISOString(),
      ask: null,
    }])
  })

  it(`leaves out the rows answered on Now and keeps the unanswered ones`, () => {
    const done = ask(`a1`, {})
    const live = (over: Partial<AnswerRecord>): AnswerRecord => ({
      id: `01900000-0000-7000-8000-0000000000f1`,
      askId: null,
      issue: null,
      blockedSince: null,
      blockedReason: null,
      kind: `done`,
      option: null,
      note: null,
      at: at(5),
      ...over,
    })
    const rows = answer(
      [done, ask(`a2`, {})],
      [BLOCKED, { ...BLOCKED, issue: `acme/shop#8` }],
      [live({ askId: done.id }), live({ issue: BLOCKED.issue, blockedSince: BLOCKED.blockedAt })],
    )
    expect(rows.map((row) => row.ask?.id ?? row.issue)).toEqual([
      `acme/shop#8`,
      ask(`a2`, {}).id,
    ])
  })

  it(`keeps the GitHub check's time and failures, the sign-ins and the held groups`, () => {
    const failures = [{ repo: `spy4x/seed`, at: at(1).toISOString(), error: `HTTP 502` }]
    const stops = {
      signIns: [{ id: RUN, account: `own`, name: `Weekly kit` }],
      heldGroups: [{ id: RUN, name: `Shop`, limitUsd: 5, todayMicros: 5_000_000 }],
    }
    expect(needsMe({ rows: [], checkedAt: at(2).toISOString(), failures }, stops)).toEqual({
      ...stops,
      rows: [],
      checkedAt: at(2).toISOString(),
      failures,
    })
  })
})

/** A reader whose today is 2026-11-12, recording what the tools read. */
function fakeReader() {
  const reads: unknown[] = []
  const reader: EngineReader = {
    listRuns: (filter) => (reads.push(filter), Promise.resolve([])),
    getRun: () => Promise.resolve(null),
    queue: (project, limit) => (
      reads.push({ project, limit }), Promise.resolve({ counts: {}, open: [] })
    ),
    waiting: () =>
      Promise.resolve({ rows: [], checkedAt: null, failures: [], signIns: [], heldGroups: [] }),
    today: () => Promise.resolve(`2026-11-12`),
    spend: (
      since,
      until,
    ) => (reads.push(`${since}..${until}`),
      Promise.resolve({ since, until, totalMicros: 0, days: [], projects: [] })),
  }
  return { reader, reads }
}

describe(`callTool`, () => {
  it(`totals only open queue statuses and keeps every status count`, async () => {
    const { reader } = fakeReader()
    const counts = { blocked: 1, waiting: 2, claimed: 4, queued: 8, done: 16, dropped: 32 }
    reader.queue = () => Promise.resolve({ counts, open: [] })
    expect(await callTool(reader, `queue`, {})).toEqual({ counts, open: [], total: 15 })
  })

  it(`reads list_runs since and until as times`, async () => {
    const { reader, reads } = fakeReader()
    await callTool(reader, `list_runs`, { since: `2026-11-01T00:00:00Z`, until: `2026-11-02` })
    expect(reads).toEqual([{
      since: new Date(`2026-11-01T00:00:00Z`),
      until: new Date(`2026-11-02T00:00:00Z`),
      limit: RUN_LIST_DEFAULT,
    }])
  })

  it(`reads spend for a range of up to ${SPEND_DAYS_MAX} days, both ends included`, async () => {
    const { reader, reads } = fakeReader()
    await callTool(reader, `spend`, { since: `2025-11-12` })
    expect(reads[0]).toBe(`2025-11-12..2026-11-12`)
  })

  const refusals: [string, unknown, string][] = [
    [`list_runs`, { since: `yesterday` }, `since`],
    [`list_runs`, { until: `2026-W01` }, `until`],
    [`spend`, { since: `2026-02-30` }, `since must be a real day`],
    [`spend`, { until: `2026-13-01` }, `until must be a real day`],
    [`spend`, { since: `2026-11-12`, until: `2026-11-11` }, `since to until must be in order`],
    [`spend`, { since: `2025-11-11` }, `since to until must be at most ${SPEND_DAYS_MAX} days`],
    [`get_run`, { id: `not-a-uuid` }, `id`],
    [`queue`, { project: 7 }, `project`],
    [`queue`, { limit: 201 }, `limit`],
    [`needs_me`, { projekt: `seed` }, `projekt`],
  ]
  for (const [name, args, message] of refusals) {
    it(`refuses ${name} ${JSON.stringify(args)} and reads nothing`, async () => {
      const { reader, reads } = fakeReader()
      const call = callTool(reader, name, args)
      await expect(call).rejects.toThrow(ToolInputError)
      await expect(call).rejects.toThrow(message)
      expect(reads).toEqual([])
    })
  }
})

describe(`tokenReader statement_timeout`, () => {
  function recordingSql() {
    const modes: string[] = []
    const timeouts: string[] = []
    const tx = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.join(`?`)
      if (query.includes(`set_config('statement_timeout'`)) {
        timeouts.push(String(values[0]))
      }
      return Promise.resolve([{ engine_local_day: `2026-11-12` }])
    }
    const sql = {
      begin: async (mode: string, fn: (t: unknown) => Promise<unknown>) => {
        modes.push(mode)
        return await fn(tx)
      },
    } as unknown as postgres.Sql
    return { sql, modes, timeouts }
  }

  for (
    const [given, expected] of [
      [50, `50`],
      [0, `1`],
      [-5, `1`],
      [Number.NaN, String(MCP_READ_TIMEOUT_MS)],
      [Number.POSITIVE_INFINITY, String(MCP_READ_TIMEOUT_MS)],
      [undefined, String(MCP_READ_TIMEOUT_MS)],
    ] as [number | undefined, string][]
  ) {
    it(`sets transaction-local statement_timeout=${expected} in a read-only tx when given ${String(given)}`, async () => {
      const { sql, modes, timeouts } = recordingSql()
      const reader = await tokenReader(
        sql,
        { userId: 1, groupId: null },
        UserRole.ADMIN,
        () => new Date(`2026-11-12T00:00:00Z`),
        given,
      )
      await reader.today()
      expect(modes).toEqual([`read only`, `read only`])
      expect(timeouts).toEqual([expected, expected])
    })
  }
})

describe(`tokenReader waiting scope`, () => {
  it(`does not leak ungrouped sign-in holds for an ungrouped or unknown project`, async () => {
    const tx = (strings: TemplateStringsArray) => {
      const query = strings.join(`?`)
      if (query.includes(`engine_account_holds`)) {
        return Promise.resolve([{
          id: RUN,
          name: `Weekly kit`,
          cwd: `/tmp/other`,
          account: `orphan`,
        }])
      }
      return Promise.resolve([])
    }
    const sql = {
      begin: async (_mode: string, fn: (t: unknown) => Promise<unknown>) => await fn(tx),
    } as unknown as postgres.Sql
    const reader = await tokenReader(sql, { userId: 1, groupId: null }, UserRole.ADMIN, () => at(0))
    const result = await reader.waiting(`unknown-project`)
    expect(result.signIns).toEqual([])
  })
})
