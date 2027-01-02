import { expect } from "@std/expect"
import "@server/engine-settings/testing.ts"
import { createDevRoute, type DevRouteDeps } from "./dev.ts"

/** The development route with the billing and free plan answers and `isDev` given. */
function devRoute(billingOn: boolean, freePlanAllowsNothing: boolean, isDev = true) {
  return createDevRoute({
    isDev,
    db: {} as DevRouteDeps["db"],
    sql: {} as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    billingOn,
    freePlanAllowsNothing,
  })
}

const FREE_PLAN_ROWS = [
  { billingOn: false, catalog: false, allowsNothing: false },
  { billingOn: false, catalog: true, allowsNothing: false },
  { billingOn: true, catalog: false, allowsNothing: false },
  { billingOn: true, catalog: true, allowsNothing: true },
]

for (const row of FREE_PLAN_ROWS) {
  Deno.test(
    `the free plan route answers allowsNothing ${row.allowsNothing} when billing is ${
      row.billingOn ? "on" : "off"
    } and the catalog's free plan allows ${row.catalog ? "nothing" : "something"}`,
    async () => {
      const response = await devRoute(row.billingOn, row.catalog).request("/free-plan")
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ allowsNothing: row.allowsNothing })
    },
  )
}

Deno.test("the free plan route refuses outside development", async () => {
  const response = await devRoute(true, true, false).request("/free-plan")
  expect(response.status).toBe(403)
})

Deno.test("the engine run route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, true, false).request("/engine-run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "e2e run" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine run route refuses a body without a usable name", async () => {
  for (const body of [{}, { name: "" }, { name: "x".repeat(101) }, { name: 7 }]) {
    const response = await devRoute(true, true).request("/engine-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(400)
  }
})

Deno.test("the engine run route refuses an empty or overlong activity line", async () => {
  for (const activity of ["", "x".repeat(301), 7]) {
    const response = await devRoute(true, true).request("/engine-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "e2e run", activity }),
    })
    expect(response.status).toBe(400)
  }
})

/** One query the route ran: its SQL text with `$n` for each value, and the values bound. */
interface Query {
  text: string
  values: unknown[]
}

/**
 * Posts `body` to `path` (`/engine-run` by default) on a database that records every query instead of running it.
 * A fragment inside a query (`tx\`NOW()\``) shows in its parent's text, its values in the parent's.
 * The awaited queries answer `answers` in order, then no rows.
 */
async function postEngineRun(
  body: unknown,
  path = `/engine-run`,
  answers: unknown[][] = [],
): Promise<{ status: number; queries: Query[]; answer: unknown }> {
  const queries: Query[] = []
  const fragment = (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values })
  type Fragment = ReturnType<typeof fragment>
  const isFragment = (value: unknown): value is Fragment =>
    typeof value === `object` && value !== null && `strings` in value
  const flatten = (part: Fragment, values: unknown[]): string =>
    part.strings.reduce((text, string, i) => {
      if (i === 0) return string
      const value = part.values[i - 1]
      if (isFragment(value)) return `${text}${flatten(value, values)}${string}`
      values.push(value)
      return `${text}$${values.length}${string}`
    }, ``)
  const tx = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => {
    const part = fragment(strings, ...values)
    // A query the route awaits is recorded; a fragment is read into its parent.
    return Object.assign(part, {
      then(resolve: (rows: unknown[]) => void) {
        const bound: unknown[] = []
        queries.push({ text: flatten(part, bound).replace(/\s+/g, ` `).trim(), values: bound })
        resolve(answers.shift() ?? [])
      },
    })
  }, {
    // As in postgres.js: raw text, spliced into the query that holds it.
    unsafe: (text: string) => fragment(Object.assign([text], { raw: [text] })),
    json: (value: unknown) => ({ json: value }),
  })
  const sql = { begin: (run: (tx: unknown) => Promise<unknown>) => run(tx) }
  const response = await createDevRoute({
    isDev: true,
    db: {} as DevRouteDeps["db"],
    sql: sql as unknown as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    billingOn: false,
    freePlanAllowsNothing: false,
  }).request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, queries, answer: await response.json().catch(() => null) }
}

/** The run row the route inserted, column by column, with each SQL expression's bound values. */
function insertedRun(queries: Query[]): Record<string, string> {
  const insert = queries.find((query) => query.text.startsWith(`INSERT INTO engine_runs`))
  if (!insert) throw new Error(`no run inserted: ${JSON.stringify(queries)}`)
  const [, columns, values] = insert.text.match(/\((.+?)\) VALUES \((.+)\)$/)!
  // Split the values at the commas between expressions, not those inside `make_interval(…)`.
  const expressions = values.split(/,(?![^(]*\))/).map((part) => part.trim())
  return Object.fromEntries(
    columns.split(`,`).map((column, i) => [
      column.trim(),
      expressions[i].replace(/\$(\d+)/g, (_, n) => JSON.stringify(insert.values[Number(n) - 1])),
    ]),
  )
}

Deno.test("the engine run route keeps its finished $1.25 seed run when only a name is given", async () => {
  const { status, queries } = await postEngineRun({ name: "e2e run" })
  expect(status).toBe(200)
  const run = insertedRun(queries)
  expect(run).toMatchObject({
    name: `"e2e run"`,
    model: `"opus"`,
    cwd: `"/home/u/sync/code/seed"`,
    issue: `null`,
    started_at: `NOW() - make_interval(mins => 0)`,
    ended_at: `NOW() - make_interval(mins => 0)`,
    status: `"done"`,
    cost_micros: `1250000`,
    activity: `null`,
    result: `null`,
  })
  expect(queries.some((query) => query.text.includes(`engine_queue`))).toBe(false)
})

Deno.test("the engine run route keeps a run with an activity line running, with no end", async () => {
  const { queries } = await postEngineRun({ name: "e2e run", activity: "Reading the issue." })
  expect(insertedRun(queries)).toMatchObject({
    ended_at: `null`,
    status: `"running"`,
    activity: `"Reading the issue."`,
  })
})

Deno.test("the engine run route writes the project, issue, status, model, cost and times it is given", async () => {
  const { status, queries } = await postEngineRun({
    name: "lead",
    project: "shop",
    issue: "acme/shop#12",
    status: "failed",
    model: "sonnet",
    costMicros: 3_400_000,
    startedMinutesAgo: 90,
    minutes: 25,
  })
  expect(status).toBe(200)
  expect(insertedRun(queries)).toMatchObject({
    model: `"sonnet"`,
    cwd: `"/home/u/sync/code/shop"`,
    issue: `"acme/shop#12"`,
    started_at: `NOW() - make_interval(mins => 90)`,
    ended_at: `NOW() - make_interval(mins => 65)`,
    status: `"failed"`,
    cost_micros: `3400000`,
  })
})

Deno.test("the engine run route stores the summary and pull requests as the run's report", async () => {
  const prs = [`https://github.com/acme/shop/pull/90`]
  const { queries } = await postEngineRun({ name: "lead", summary: "Imported the CSV.", prs })
  // Through `tx.json`, so Postgres stores an object, not a JSON string that reads as no report.
  expect(JSON.parse(insertedRun(queries).result)).toEqual({
    json: { summary: "Imported the CSV.", prs },
  })
  const { queries: summaryOnly } = await postEngineRun({ name: "lead", summary: "Done." })
  expect(JSON.parse(insertedRun(summaryOnly).result)).toEqual({
    json: { summary: "Done.", prs: [] },
  })
})

Deno.test("the engine run route never ends a run later than now", async () => {
  const { queries } = await postEngineRun({ name: "lead", startedMinutesAgo: 10, minutes: 40 })
  expect(insertedRun(queries).ended_at).toBe(`NOW() - make_interval(mins => 0)`)
})

Deno.test("the engine run route lets a given status win over the activity line", async () => {
  const { queries } = await postEngineRun({ name: "lead", activity: "Merged.", status: "done" })
  expect(insertedRun(queries)).toMatchObject({
    status: `"done"`,
    ended_at: `NOW() - make_interval(mins => 0)`,
  })
})

Deno.test("the engine run route queues the issue's title, claimed while running and done after", async () => {
  const queued = (queries: Query[]) =>
    queries.find((query) => query.text.startsWith(`INSERT INTO engine_queue`))
  for (const [body, status] of [[{}, `done`], [{ status: `running` }, `claimed`]] as const) {
    const { queries } = await postEngineRun({
      name: "lead",
      issue: "spy4x/seed#7",
      title: "Offline search",
      ...body,
    })
    expect(queued(queries)?.values).toEqual([
      `spy4x/seed#7`,
      `Offline search`,
      status,
      expect.any(String),
    ])
  }
  // Without a title there is nothing to show in the queue, so the issue is not queued.
  const { queries } = await postEngineRun({ name: "lead", issue: "spy4x/seed#7" })
  expect(queued(queries)).toBeUndefined()
})

Deno.test("the engine run route binds a hostile name and title as values, never as SQL", async () => {
  const hostile = `x'); DROP TABLE engine_runs; --`
  const { status, queries } = await postEngineRun({
    name: hostile,
    issue: "spy4x/seed#1",
    title: hostile,
  })
  expect(status).toBe(200)
  for (const query of queries) expect(query.text).not.toContain(`DROP TABLE`)
  expect(queries.flatMap((query) => query.values)).toContain(hostile)
})

Deno.test("the engine run route refuses fields outside their bounds", async () => {
  for (
    const field of [
      { project: "" },
      { project: "a/b" },
      { project: "x".repeat(101) },
      { issue: "seed#1" },
      { issue: "spy4x/seed#0" },
      { issue: "spy4x/seed#12345678" },
      { title: "x".repeat(201) },
      { title: "A title without an issue" },
      { status: "exploded" },
      { model: "" },
      { model: "x".repeat(41) },
      { costMicros: -1 },
      { costMicros: 100_000_001 },
      { costMicros: 1.5 },
      { startedMinutesAgo: 43_201 },
      { startedMinutesAgo: -1 },
      { minutes: 601 },
      { summary: "" },
      { summary: "x".repeat(2001) },
      { prs: "https://github.com/spy4x/seed/pull/1" },
      { prs: [""] },
      { prs: ["x".repeat(201)] },
      { prs: Array(6).fill("https://github.com/spy4x/seed/pull/1") },
    ]
  ) {
    const { status, queries } = await postEngineRun({ name: "lead", ...field })
    expect(status, JSON.stringify(field)).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the engine activity route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, true, false).request("/engine-run/activity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001", activity: "Working." }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine activity route refuses a body without a run id or a usable line", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  for (
    const body of [{ activity: "x" }, { id: "run-1", activity: "x" }, { id }, { id, activity: "" }]
  ) {
    const response = await devRoute(true, true).request("/engine-run/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(400)
  }
})

Deno.test("the engine notes route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, true, false).request("/engine-run/notes", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001", notes: ["Working."] }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine notes route refuses a body without a run id or usable notes", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  for (
    const body of [
      { notes: ["x"] },
      { id: "run-1", notes: ["x"] },
      { id, notes: [] },
      { id, notes: [""] },
      { id, notes: Array(51).fill("x") },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-run/notes`)
    expect(status).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the engine notes route spreads a finished run's notes over its run", async () => {
  const { queries } = await postEngineRun(
    { id: "01a1cd00-0000-7000-8000-000000000001", notes: ["First.", "Second."] },
    `/engine-run/notes`,
  )
  const insert = queries.find((query) => query.text.startsWith(`INSERT INTO engine_events`))!
  expect(insert.text).toContain(
    `ELSE r.started_at + (r.ended_at - r.started_at) * (n::float8 / count(*) OVER ())`,
  )
})

Deno.test("the engine notes route adds the notes to the run's timeline in order and hints", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  const { status, queries } = await postEngineRun(
    { id, notes: ["First.", "Second."] },
    `/engine-run/notes`,
  )
  expect(status).toBe(200)
  const insert = queries.find((query) => query.text.startsWith(`INSERT INTO engine_events`))!
  expect(insert.values).toEqual([["First.", "Second."], id])
  expect(insert.text).toContain(`WITH ORDINALITY`)
  expect(insert.text).toContain(`WHEN r.ended_at IS NULL THEN NOW() + n * interval`)
  expect(queries.some((query) => query.text.includes(`pg_notify`))).toBe(true)
})

Deno.test("the engine finish route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, true, false).request("/engine-run/finish", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001", status: "done" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine finish route refuses a run id that is no UUID, running as an end, or a bad report", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  for (
    const body of [
      { status: "done" },
      { id: "run-1", status: "done" },
      { id, status: "running" },
      { id, status: "merged" },
      { id, status: "done", summary: "" },
      { id, status: "done", prs: Array(6).fill("https://github.com/spy4x/seed/pull/1") },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-run/finish`)
    expect(status, JSON.stringify(body)).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the engine finish route ends only a running run, with its status and report", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  const prs = ["https://github.com/spy4x/seed/pull/9"]
  const { status, queries } = await postEngineRun(
    { id, status: "done", summary: "Merged.", prs },
    `/engine-run/finish`,
  )
  const [update] = queries
  expect(update.text).toMatch(/^UPDATE engine_runs SET status = \$1, ended_at = NOW\(\)/)
  expect(update.text).toContain(`WHERE id = $3 AND status = 'running'`)
  expect(update.values).toEqual(["done", { json: { summary: "Merged.", prs } }, id])
  // The recording database returns no row, as for a run that is not running: nothing else moves.
  expect(status).toBe(404)
  expect(queries.some((query) => query.text.includes(`engine_queue`))).toBe(false)
})

Deno.test("the engine usage route refuses outside development, a bad account or a percent out of bounds", async () => {
  const response = await devRoute(true, true, false).request("/engine-usage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ account: "main", session: 10, weekly: 40, weeklyResetsInHours: 50 }),
  })
  expect(response.status).toBe(403)
  const good = { account: "main", session: 10, weekly: 40, weeklyResetsInHours: 50 }
  for (
    const body of [
      { ...good, account: "Main" },
      { ...good, session: 101 },
      { ...good, weekly: -1 },
      { ...good, weekly: 4.5 },
      { ...good, weeklyResetsInHours: 0 },
      { ...good, weeklyResetsInHours: 169 },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-usage`)
    expect(status, JSON.stringify(body)).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the engine usage route stores the account's reading, read now, and hints", async () => {
  const { status, queries } = await postEngineRun(
    { account: "main", session: 12, weekly: 46, weeklyResetsInHours: 70 },
    `/engine-usage`,
  )
  expect(status).toBe(200)
  const [insert] = queries
  expect(insert.text).toMatch(/^INSERT INTO engine_usage /)
  expect(insert.text).toContain(`read_at, weekly_read_at) VALUES`)
  expect(insert.text).toContain(`make_interval(hours => $4), NOW(), NOW())`)
  expect(insert.text).toContain(`ON CONFLICT (account) DO UPDATE`)
  expect(insert.text).toContain(`weekly_read_at = EXCLUDED.weekly_read_at`)
  expect(insert.values).toEqual(["main", 12, 46, 70])
  expect(queries.some((query) => query.text.includes(`pg_notify`))).toBe(true)
})

Deno.test("the new engine's run route refuses outside development", async () => {
  const response = await devRoute(true, true, false).request("/engine-new-run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "e2e run" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the new engine's run route refuses a body without a usable name", async () => {
  for (const body of [{}, { name: "" }, { name: "x".repeat(101) }, { name: 7 }]) {
    const { status, queries } = await postEngineRun(body, `/engine-new-run`)
    expect(status).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the new engine's run route adds a run that is still going", async () => {
  const { status, queries } = await postEngineRun({ name: "e2e run" }, `/engine-new-run`)
  expect(status).toBe(200)
  const [insert] = queries
  expect(insert.text).toMatch(/^INSERT INTO runs \(/)
  // Its name, RunMode.Write, a folder of the code root and RunStatus.Running, so the run's page
  // offers Stop.
  expect(insert.values.slice(1)).toEqual(["e2e run", 2, "/home/u/sync/code/seed", 1])
})

Deno.test("the new engine's run route puts the run in the given project's folder", async () => {
  const { status, queries } = await postEngineRun(
    { name: "e2e run", project: "e2e-app" },
    `/engine-new-run`,
  )
  expect(status).toBe(200)
  expect(queries[0].values[3]).toBe("/home/u/sync/code/e2e-app")
})

Deno.test("the new engine's run route refuses a bad project name", async () => {
  const { status, queries } = await postEngineRun(
    { name: "e2e run", project: "../x" },
    `/engine-new-run`,
  )
  expect(status).toBe(400)
  expect(queries).toEqual([])
})

Deno.test("the new engine's run end route refuses outside development", async () => {
  const response = await devRoute(true, true, false).request("/engine-new-run/end", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the new engine's run end route refuses a body without a run id", async () => {
  for (const body of [{}, { id: "" }, { id: "run-1" }, { id: 7 }]) {
    const { status, queries } = await postEngineRun(body, `/engine-new-run/end`)
    expect(status).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the new engine's run end route ends only a running run, and answers 404 for any other", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  // The fake database matches no row, as for a run that is not running.
  const { status, queries } = await postEngineRun({ id }, `/engine-new-run/end`)
  expect(status).toBe(404)
  const [update] = queries
  expect(update.text).toMatch(/^UPDATE runs SET status = \$1, ended_at = NOW\(\)/)
  // RunStatus.Done, for that run, only while RunStatus.Running.
  expect(update.values).toEqual([2, id, 1])
})

Deno.test("the new engine's run end route ends a run as stopped by hand when asked, as the engine does after Stop", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  const { queries } = await postEngineRun({ id, stopped: true }, `/engine-new-run/end`)
  // RunStatus.Stopped, for that run, only while RunStatus.Running.
  expect(queries[0].values).toEqual([10, id, 1])
})

Deno.test("the new engine's run deliver route refuses outside development", async () => {
  const response = await devRoute(true, true, false).request("/engine-new-run/deliver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the new engine's run deliver route refuses a body without a run id", async () => {
  for (const body of [{}, { id: "" }, { id: "run-1" }, { id: 7 }]) {
    const { status, queries } = await postEngineRun(body, `/engine-new-run/deliver`)
    expect(status).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the new engine's run deliver route delivers each waiting message of the run and hints", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  const messages = [`01a1cd00-0000-7000-8000-0000000000f1`, `01a1cd00-0000-7000-8000-0000000000f2`]
  const { status, queries, answer } = await postEngineRun({ id }, `/engine-new-run/deliver`, [
    messages.map((message) => ({ id: message })),
  ])
  expect(status).toBe(200)
  expect(answer).toEqual({ delivered: 2 })
  const [read, ...writes] = queries
  // RunEventKind.MessageRequest of that run with no RunEventKind.MessageDelivered naming it.
  expect(read.values).toEqual([id, 12, id, 13])
  expect(writes.map((write) => write.text)).toEqual([
    ...messages.map(() =>
      `INSERT INTO run_events (id, run_id, at, kind, detail) VALUES ($1, $2, NOW(), $3, $4)`
    ),
    `SELECT pg_notify($1, json_build_object('changed', $2::int8, 'schema', current_schema())::text)`,
  ])
  // A delivery of each message, under an id of its own, as the run's supervisor records it.
  expect(writes.slice(0, 2).map((write) => write.values.slice(1))).toEqual(
    messages.map((message) => [id, 13, message]),
  )
  expect(writes[0].values[0]).not.toBe(writes[1].values[0])
  expect(writes[2].values[1]).toBe(2)
})

Deno.test("the new engine's run deliver route delivers nothing and sends no hint when no message waits", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  const { status, queries, answer } = await postEngineRun({ id }, `/engine-new-run/deliver`)
  expect(status).toBe(200)
  expect(answer).toEqual({ delivered: 0 })
  expect(queries.length).toBe(1)
})

Deno.test("the chat answer route refuses outside development", async () => {
  const response = await devRoute(true, true, false).request("/engine-chat/answer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      turnId: "01a1cd00-0000-7000-8000-000000000001",
      summary: "It waited on CI.",
      costMicros: 420000,
    }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the chat answer route refuses a body without a turn id, an answer or a cost", async () => {
  const turnId = "01a1cd00-0000-7000-8000-000000000001"
  for (
    const body of [
      { summary: "x", costMicros: 1 },
      { turnId: "turn-1", summary: "x", costMicros: 1 },
      { turnId, summary: "", costMicros: 1 },
      { turnId, summary: "x", costMicros: -1 },
      { turnId, summary: "x", costMicros: 1, tool: "" },
      { turnId, costMicros: 1 },
      { turnId, costMicros: 1, failed: { error: "" } },
      { turnId, costMicros: 1, failed: { error: "x", launched: "yes" } },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-chat/answer`)
    expect(status).toBe(400)
    expect(queries).toEqual([])
  }
})

Deno.test("the chat answer route answers the turn with a done read-only run of its id and hints", async () => {
  const turnId = "01a1cd00-0000-7000-8000-000000000001"
  const { status, queries } = await postEngineRun(
    { turnId, summary: "It waited on CI.", costMicros: 420000, tool: "Read runs table" },
    `/engine-chat/answer`,
  )
  expect(status).toBe(200)
  const [run, tool, link] = queries
  expect(run.text).toMatch(/^INSERT INTO runs \(/)
  expect(run.text).toContain(`FROM chat_turns t WHERE t.id = $`)
  // RunMode.Read, the code root, RunStatus.Done, the cost and the answer in the keys `parseReport`
  // reads.
  expect(run.values).toEqual([
    `chat-00000001`,
    1,
    `/home/u/sync/code`,
    2,
    420000,
    { json: { summary: "It waited on CI." } },
    turnId,
  ])
  expect(tool.text).toMatch(/^INSERT INTO run_events/)
  expect(tool.values.slice(1)).toEqual([`1 minute`, 3, "Read runs table", turnId])
  expect(link.text).toBe(
    `UPDATE chat_turns SET run_id = coalesce(retry_id, id) WHERE id = $1`,
  )
  expect(queries.some((query) => query.text.includes(`pg_notify`))).toBe(true)
})

Deno.test("the chat answer route answers a retried turn with a run of its retry id", async () => {
  const turnId = "01a1cd00-0000-7000-8000-000000000001"
  const { queries } = await postEngineRun(
    { turnId, summary: "Done.", costMicros: 1 },
    `/engine-chat/answer`,
  )
  expect(queries[0].text).toContain(`SELECT coalesce(t.retry_id, t.id), $1`)
  expect(queries.at(-2)?.text).toContain(`SET run_id = coalesce(retry_id, id)`)
})

Deno.test("the chat answer route fails the run with its error and no answer when failed", async () => {
  const turnId = "01a1cd00-0000-7000-8000-000000000001"
  const { status, queries } = await postEngineRun(
    { turnId, costMicros: 0, failed: { error: "No Claude account" } },
    `/engine-chat/answer`,
  )
  expect(status).toBe(200)
  const [run, error] = queries
  // RunStatus.Failed and no result; no start event, so the chat read calls the answer unavailable.
  expect(run.values.slice(3)).toEqual([6, 0, null, turnId])
  expect(queries.length).toBe(4)
  expect(error.values.slice(1)).toEqual([`0 seconds`, 2, "No Claude account", turnId])
})

Deno.test("the chat answer route writes a start event before the error when launched", async () => {
  const turnId = "01a1cd00-0000-7000-8000-000000000001"
  const { queries } = await postEngineRun(
    { turnId, costMicros: 0, failed: { error: "Out of turns", launched: true } },
    `/engine-chat/answer`,
  )
  const [, start, error] = queries
  expect(start.values.slice(1)).toEqual([`90 seconds`, 1, "started", turnId])
  expect(error.values.slice(1)).toEqual([`0 seconds`, 2, "Out of turns", turnId])
})

/** Posts `body` to `/engine-checkout`, recording each query's bound values instead of running it. */
async function postCheckout(body: unknown, isDev = true) {
  const written: unknown[][] = []
  const sql = (_strings: TemplateStringsArray, ...values: unknown[]) => {
    written.push(values)
    return Promise.resolve([])
  }
  sql.begin = (run: (tx: typeof sql) => Promise<unknown>) => run(sql)
  const response = await createDevRoute({
    isDev,
    db: {} as DevRouteDeps["db"],
    sql: sql as unknown as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    billingOn: false,
    freePlanAllowsNothing: false,
  }).request("/engine-checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: response.status, written }
}

Deno.test("the engine checkout route records a repository name's checkout in development", async () => {
  expect(await postCheckout({ name: "shop" })).toEqual({ status: 200, written: [["shop"]] })
})

Deno.test("the engine checkout route with an account also records that account's sign-in", async () => {
  const { status, written } = await postCheckout({ name: "shop", account: "neatsoft" })
  expect(status).toBe(200)
  expect(written.slice(0, 2)).toEqual([["shop"], ["neatsoft"]])
})

Deno.test("the engine checkout route refuses outside development or a bad name, and writes nothing", async () => {
  expect(await postCheckout({ name: "shop" }, false)).toEqual({ status: 403, written: [] })
  for (const name of ["", "..", "-rf", "a/b", "x".repeat(101), 7]) {
    expect(await postCheckout({ name }), String(name)).toEqual({ status: 400, written: [] })
  }
  for (const account of ["", "Neatsoft", "-x", 7]) {
    expect(await postCheckout({ name: "shop", account }), String(account))
      .toEqual({ status: 400, written: [] })
  }
})

Deno.test("the engine ask route refuses outside development, and a decision without options", async () => {
  const outside = await devRoute(true, true, false).request("/engine-ask", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "manual", question: "Rotate the key" }),
  })
  expect(outside.status).toBe(403)
  for (const body of [{ kind: "decision", question: "Ship?" }, { kind: "manual", question: "" }]) {
    const { status, queries } = await postEngineRun(body, `/engine-ask`)
    expect([status, queries]).toEqual([400, []])
  }
})

Deno.test("the engine ask route opens an e2e ask of its own source and tells every dashboard", async () => {
  const { status, queries } = await postEngineRun({
    kind: "decision",
    question: "Ship v2?",
    options: [{ label: "Ship today", detail: "" }],
    minutesAgo: 30,
  }, `/engine-ask`)
  expect(status).toBe(200)
  const insert = queries.find((query) => query.text.startsWith(`INSERT INTO engine_asks`))!
  const [id, project, issue, runId, source, kind, question, options] = insert.values
  expect([project, issue, runId, source, kind, question, options]).toEqual([
    `seed`,
    null,
    null,
    `e2e:${id}`,
    `decision`,
    `Ship v2?`,
    { json: [{ label: "Ship today", detail: "" }] },
  ])
  expect(insert.values.at(-1)).toBe(30)
  expect(queries.some((query) => query.text.includes(`pg_notify`))).toBe(true)
})

Deno.test("the engine ask close route closes only an open e2e ask", async () => {
  const id = `01900000-0000-7000-8000-000000000001`
  const { status, queries } = await postEngineRun({ id }, `/engine-ask/close`)
  expect(status).toBe(200)
  expect(queries[0].text).toContain(`WHERE id = $1 AND source LIKE 'e2e:%' AND closed_at IS NULL`)
  expect(queries[0].values).toEqual([id])
})

const STANDSTILL = {
  group: `01900000-0000-7000-8000-0000000000b1`,
  hoursAgo: 5,
  cause: `3 of 4 lead runs are active overall`,
}

Deno.test("the standstill routes refuse outside development and a body out of bounds, and write nothing", async () => {
  for (const path of [`/engine-standstill`, `/engine-standstill/end`]) {
    const outside = await devRoute(true, true, false).request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(path.endsWith(`end`) ? { id: STANDSTILL.group } : STANDSTILL),
    })
    expect(outside.status, path).toBe(403)
  }
  for (
    const body of [
      { ...STANDSTILL, group: `Personal` },
      { ...STANDSTILL, hoursAgo: -1 },
      { ...STANDSTILL, hoursAgo: 1.5 },
      { ...STANDSTILL, hoursAgo: 721 },
      { ...STANDSTILL, cause: `` },
      { ...STANDSTILL, cause: `x`.repeat(501) },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-standstill`)
    expect([status, queries], JSON.stringify(body)).toEqual([400, []])
  }
  const { status, queries } = await postEngineRun({ id: `x` }, `/engine-standstill/end`)
  expect([status, queries]).toEqual([400, []])
})

Deno.test("the standstill route ends the group's open stretch, opens one with its cause and tells every dashboard", async () => {
  const { status, queries, answer } = await postEngineRun(
    STANDSTILL,
    `/engine-standstill`,
    [[], [{ id: `new` }]],
  )
  expect(status).toBe(200)
  expect(queries).toHaveLength(4)
  const [ended, opened, cause, hint] = queries
  expect(ended.text).toContain(`SET ended_at = NOW() WHERE group_id = $1 AND ended_at IS NULL`)
  expect(ended.values).toEqual([STANDSTILL.group])
  const [id, hoursAgo, group] = opened.values
  expect(answer).toEqual({ id })
  expect([hoursAgo, group]).toEqual([5, STANDSTILL.group])
  expect(cause.values.slice(1)).toEqual([
    id,
    `# of # lead runs are active overall`,
    STANDSTILL.cause,
    5,
  ])
  expect(hint.text).toContain(`pg_notify`)
})

Deno.test("the standstill route answers 404 for a group that is missing or deleted", async () => {
  const { status, queries } = await postEngineRun(STANDSTILL, `/engine-standstill`)
  expect([status, queries.length]).toEqual([404, 2])
  expect(queries[1].text).toContain(`deleted_at IS NULL`)
})

Deno.test("the standstill end route ends only an open stretch and tells the dashboards only then", async () => {
  for (const [rows, hints] of [[[{ id: STANDSTILL.group }], 1], [[], 0]] as const) {
    const { status, queries } = await postEngineRun(
      { id: STANDSTILL.group },
      `/engine-standstill/end`,
      [[...rows]],
    )
    expect(status).toBe(200)
    expect(queries[0].text).toContain(`WHERE id = $1 AND ended_at IS NULL`)
    expect(queries[0].values).toEqual([STANDSTILL.group])
    expect(queries.filter((query) => query.text.includes(`pg_notify`))).toHaveLength(hints)
  }
})

Deno.test("the unblock route marks only the given blocked queue items done", async () => {
  const { status, queries } = await postEngineRun(
    { issues: ["spy4x/seed#1000001", "spy4x/seed#1000002"] },
    `/engine-queue/unblock`,
  )
  expect(status).toBe(200)
  expect(queries[0]).toEqual({
    text:
      `UPDATE engine_queue SET status = 'done', updated_at = NOW() WHERE issue = ANY($1::text[]) AND status = 'blocked' RETURNING issue`,
    values: [["spy4x/seed#1000001", "spy4x/seed#1000002"]],
  })
  expect(queries[1]).toEqual({
    text: `DELETE FROM engine_issue_links WHERE from_issue = ANY($1::text[]) RETURNING from_issue`,
    values: [["spy4x/seed#1000001", "spy4x/seed#1000002"]],
  })
})

Deno.test("the engine run route records each blocker of its issue as an open blocked-by link", async () => {
  const { status, queries } = await postEngineRun({
    name: "e2e run",
    issue: "spy4x/seed#97",
    title: "Blocked one",
    blocked: true,
    blockedBy: [{ issue: "spy4x/seed#96", title: "Login" }, { issue: "acme/zond#5" }],
  })
  expect(status).toBe(200)
  const links = queries.filter((query) => query.text.startsWith(`INSERT INTO engine_issue_links`))
  expect(links.map((query) => query.values)).toEqual([
    ["spy4x/seed#97", "spy4x/seed#96", "Login"],
    ["spy4x/seed#97", "acme/zond#5", null],
  ])
  expect(links[0].text).toContain(`'blocked_by', TRUE`)
})

Deno.test("the engine run route refuses blockers without an issue, or a bad blocker, and writes nothing", async () => {
  for (
    const body of [
      { name: "e2e run", blockedBy: [{ issue: "spy4x/seed#96" }] },
      { name: "e2e run", issue: "spy4x/seed#97", blockedBy: [{ issue: "seed#96" }] },
      {
        name: "e2e run",
        issue: "spy4x/seed#97",
        blockedBy: Array.from({ length: 6 }, (_, i) => ({ issue: `spy4x/seed#${i + 1}` })),
      },
    ]
  ) {
    const { status, queries } = await postEngineRun(body)
    expect([status, queries], JSON.stringify(body)).toEqual([400, []])
  }
})

Deno.test("the unblock route refuses outside development, no issues or a bad one, and writes nothing", async () => {
  const outside = await devRoute(true, true, false).request("/engine-queue/unblock", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ issues: ["spy4x/seed#1"] }),
  })
  expect(outside.status).toBe(403)
  for (const issues of [[], ["seed#1"], ["spy4x/seed#0"], "spy4x/seed#1"]) {
    const { status, queries } = await postEngineRun({ issues }, `/engine-queue/unblock`)
    expect([status, queries], JSON.stringify(issues)).toEqual([400, []])
  }
})

Deno.test("the queue route writes a queued item with the source and rank it is given, and announces it", async () => {
  for (
    const source of [
      `p1`,
      `backlog`,
      `milestone:v2.0`,
      `unblock:spy4x/seed#3`,
    ]
  ) {
    const { status, queries } = await postEngineRun(
      { issue: `spy4x/seed#430`, title: `Sign-in fails after a reset`, source, rank: 2 },
      `/engine-queue`,
    )
    expect(status).toBe(200)
    expect(queries[0].text).toContain(
      `INSERT INTO engine_queue (issue, title, source, rank, status, planned_at, updated_at) VALUES ($1, $2, $3, $4, 'queued', NOW(), NOW())`,
    )
    expect(queries[0].text).toContain(`ON CONFLICT (issue) DO UPDATE SET`)
    expect(queries[0].values).toEqual([`spy4x/seed#430`, `Sign-in fails after a reset`, source, 2])
    expect(queries[1].text).toContain(`pg_notify`)
  }
  for (const source of [`backlog:p4-low`, `backlog:p5-someday`]) {
    const { status, queries } = await postEngineRun(
      { issue: `spy4x/seed#430`, title: `Sign-in fails after a reset`, source, rank: 2 },
      `/engine-queue`,
    )
    expect([status, queries], source).toEqual([400, []])
  }
})

Deno.test("the queue route refuses outside development", async () => {
  const outside = await devRoute(true, true, false).request("/engine-queue", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ issue: `spy4x/seed#1`, title: `x`, source: `p1`, rank: 0 }),
  })
  expect(outside.status).toBe(403)
})

Deno.test("the queue route refuses a source the planner never writes, a rank out of bounds or a bad issue, and writes nothing", async () => {
  const item = { issue: `spy4x/seed#430`, title: `Sign-in fails`, source: `p1`, rank: 0 }
  for (
    const body of [
      { ...item, source: `github` },
      { ...item, source: `milestone:` },
      { ...item, source: `milestone:${`x`.repeat(101)}` },
      { ...item, source: `unblock:seed#3` },
      { ...item, rank: -1 },
      { ...item, rank: 1001 },
      { ...item, rank: 1.5 },
      { ...item, issue: `seed#430` },
      { ...item, title: `` },
      { ...item, title: `x`.repeat(201) },
    ]
  ) {
    const { status, queries } = await postEngineRun(body, `/engine-queue`)
    expect([status, queries], JSON.stringify(body)).toEqual([400, []])
  }
})

/** Posts `body` to `/engine-digest` and answers the `at` and `since` values its insert binds. */
async function postDigest(body: unknown) {
  const written: unknown[][] = []
  const sql = (_strings: TemplateStringsArray, ...values: unknown[]) => {
    written.push(values)
    return Promise.resolve([])
  }
  sql.json = (value: unknown) => value
  const response = await createDevRoute({
    isDev: true,
    db: {} as DevRouteDeps["db"],
    sql: sql as unknown as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    billingOn: false,
    freePlanAllowsNothing: false,
  }).request("/engine-digest", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  // The insert binds the id, then `at` and `hoursAgo`, then `since` and `hoursAgo + 24`.
  const [values] = written
  return { status: response.status, at: values?.[1], since: values?.[3] }
}

Deno.test("the engine digest route with an at ends the digest's window at that instant", async () => {
  const { status, at, since } = await postDigest({
    text: "Next morning.",
    at: "2026-12-05T07:00:00.000Z",
    hoursAgo: 5,
  })
  expect(status).toBe(200)
  expect((at as Date).toISOString()).toBe("2026-12-05T07:00:00.000Z")
  expect((since as Date).toISOString()).toBe("2026-12-04T07:00:00.000Z")
})

Deno.test("the engine digest route without an at leaves the window to now and hoursAgo", async () => {
  expect(await postDigest({ text: "Last night.", hoursAgo: 2 }))
    .toEqual({ status: 200, at: null, since: null })
})

Deno.test("the engine digest route refuses an at that is no ISO date", async () => {
  for (const at of ["tomorrow", "2026-13-40T00:00:00Z", 7]) {
    expect((await postDigest({ text: "x", at })).status, String(at)).toBe(400)
  }
})

/** Posts to the weekly routes and answers the statuses, with how many queries ran. */
async function postWeekly(path: string, body: unknown, isDev: boolean) {
  let queries = 0
  const refuse = () => {
    queries++
    return Promise.resolve([])
  }
  const response = await createDevRoute({
    isDev,
    db: {} as DevRouteDeps["db"],
    sql: Object.assign(refuse, { begin: refuse }) as unknown as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    billingOn: false,
    freePlanAllowsNothing: false,
  }).request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return [response.status, queries]
}

Deno.test("the weekly message routes touch nothing outside development or with a bad body", async () => {
  const body = { weekStart: "2026-12-21" }
  expect(await postWeekly("/engine-weekly", body, false)).toEqual([403, 0])
  expect(await postWeekly("/engine-weekly/clear", {}, false)).toEqual([403, 0])
  for (const bad of [{}, { weekStart: "21 Dec" }, { ...body, ideas: 11 }]) {
    expect(await postWeekly("/engine-weekly", bad, true), JSON.stringify(bad)).toEqual([400, 0])
  }
})
