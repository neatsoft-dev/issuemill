import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type } from "arktype"
import type postgres from "postgres"
import { HELD_BACK, PushKind, type SecretScan } from "@server/engine-pushes/+lib.ts"
import { type AgentRunDeps, main, USAGE } from "./agent-run.ts"
import { StoredPush } from "./push-request.ts"
import { RunStatus } from "./run.ts"

const RUN_ID = `0193a5c0-0000-7000-8000-000000000001`

/**
 * Deps whose database, `gh` and scan throw when touched, with `ENGINE_RUN_ID` set to `runId`, or
 * unset for null.
 */
function untouched(runId: string | null = RUN_ID): AgentRunDeps {
  const sql = new Proxy({}, {
    get() {
      throw new Error(`touched the database`)
    },
  }) as postgres.Sql
  return {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId ?? undefined : undefined },
    github: { linkBlockedBy: () => Promise.reject(new Error(`touched gh`)) },
    now: () => new Date(`2026-11-30T00:00:00.000Z`),
    scan() {
      throw new Error(`touched the scan`)
    },
  }
}

/**
 * Deps whose `sql` records `PushRequest` writes for a running run without touching a real
 * database. `scan` answers the secret scan; `steps` lists each scanned text and each transaction,
 * in order.
 */
function recordingDeps(
  runId: string | null = RUN_ID,
  scan: SecretScan = () => Promise.resolve(true),
) {
  const details: string[] = []
  const steps: string[] = []
  const tx = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join(``)
    if (query.includes(`SELECT status FROM runs`)) {
      return Promise.resolve([{ status: RunStatus.Running }])
    }
    if (query.includes(`INSERT INTO run_events`)) {
      details.push(String(values[4]))
      return Promise.resolve([])
    }
    throw new Error(`unexpected query: ${query}`)
  }) as unknown as postgres.Sql
  const sql = {
    begin<T>(fn: (tx: postgres.Sql) => Promise<T>) {
      steps.push(`begin`)
      return fn(tx)
    },
  } as unknown as postgres.Sql
  const deps: AgentRunDeps = {
    sql,
    env: { get: (name) => name === `ENGINE_RUN_ID` ? runId ?? undefined : undefined },
    github: { linkBlockedBy: () => Promise.reject(new Error(`touched gh`)) },
    now: () => new Date(`2026-11-30T00:00:00.000Z`),
    scan(text) {
      steps.push(`scan ${text}`)
      return scan(text)
    },
  }
  return { deps, details, steps }
}

Deno.test(`push scans its title and body together before the transaction, and saves a clean one as asked`, async () => {
  const { deps, details, steps } = recordingDeps()
  expect(await main([`push`, `--good`, `Title`, `Body`], deps)).toEqual({
    code: 0,
    body: { success: true, output: `asked: the run's supervisor sends it` },
  })
  expect(steps).toEqual([`scan Title\nBody`, `begin`])
  expect(details).toEqual([JSON.stringify({ kind: PushKind.Good, title: `Title`, body: `Body` })])
})

Deno.test(`a push the scan flags or cannot scan is saved with its kind and the held-back text, and says so`, async () => {
  const secret = `AKIAABCDEFGHIJKLMNOP`
  const flags: SecretScan = (text) => Promise.resolve(!text.includes(secret))
  const throws: SecretScan = () => Promise.reject(new Error(`no folder for ${secret}`))
  const cases: [string, PushKind, string, string, SecretScan][] = [
    [`--urgent`, PushKind.Urgent, `Rotate ${secret}`, `Now.`, flags],
    [`--notice`, PushKind.Notice, `Rotate the key`, `It is ${secret}.`, flags],
    [`--good`, PushKind.Good, `Deployed`, `All green.`, throws],
  ]
  for (const [flag, kind, title, body, scan] of cases) {
    const { deps, details } = recordingDeps(RUN_ID, scan)
    const outcome = await main([`push`, flag, title, body], deps)
    expect(details).toEqual([JSON.stringify({ kind, ...HELD_BACK })])
    expect(outcome.code).toBe(0)
    expect(JSON.stringify(outcome)).toContain(`the text was held back`)
    expect(JSON.stringify(outcome)).not.toContain(secret)
  }
})

Deno.test(`push without a kind flag, with an unknown, repeated or conflicting flag, or wrong arity is refused with the usage, touching nothing`, async () => {
  const bad = [
    [],
    [`Deploy done`],
    [`Deploy done`, `body`],
    [`--urgent`],
    [`--urgent`, `Deploy done`],
    [`--notice`, `Deploy done`],
    [`--good`, `Deploy done`],
    [`--good`, `a`, `b`, `c`],
    [`--unknown`, `Deploy done`, `body`],
    [`constructor`, `Deploy done`, `body`],
    [`--urgent`, `--unknown`, `Deploy done`, `body`],
    [`--urgent`, `--unknown`, `body`],
    [`--urgent`, `--urgent`, `Deploy done`, `body`],
    [`--urgent`, `--notice`, `Deploy done`, `body`],
    [`--good`, `--notice`, `Deploy done`, `body`],
    [`--urgent`, `Deploy done`, `--notice`],
    [`--urgent`, `Deploy done`, `--urgent`],
    [`Deploy done`, `--good`, `body`],
  ]
  for (const args of bad) {
    const outcome = await main([`push`, ...args], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
    if (!outcome.body.success) {
      expect(outcome.body.error).toContain(USAGE)
    }
  }
})

Deno.test(`push refuses a blank body or a dash, which would mean standard input`, async () => {
  for (const body of [``, `  `, `\n`, `-`]) {
    const outcome = await main([`push`, `--good`, `Deploy done`, body], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body).toEqual({ success: false, error: `the body is empty\n${USAGE}` })
  }
})

Deno.test(`push refuses a blank or multi-line title as engine:push does`, async () => {
  for (const title of [``, `   `, `two\nlines`]) {
    const outcome = await main([`push`, `--good`, title, `body`], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
  }
})

Deno.test(`push refuses a body over ntfy's 4096 bytes`, async () => {
  const outcome = await main([`push`, `--good`, `Title`, `é`.repeat(2049)], untouched())
  expect(outcome).toEqual({
    code: 1,
    body: { success: false, error: `the body is over 4096 bytes` },
  })
})

Deno.test(`push takes a body that starts with --, as text`, async () => {
  const outcome = await main([`push`, `--good`, `Title`, `--not a flag`], untouched(null))
  expect(outcome).toEqual({
    code: 1,
    body: { success: false, error: `push works only inside a run (no ENGINE_RUN_ID)` },
  })
})

Deno.test(`push --good treats --notice as a literal body after --`, async () => {
  const { deps, details } = recordingDeps()
  const outcome = await main([`push`, `--good`, `--`, `Title`, `--notice`], deps)
  expect(outcome.code).toBe(0)
  expect(details).toEqual([
    JSON.stringify({ kind: PushKind.Good, title: `Title`, body: `--notice` }),
  ])
})

Deno.test(`push outside a run is refused before the database`, async () => {
  for (const runId of [null, ``, `not-a-run'; DROP TABLE runs; --`]) {
    const outcome = await main([`push`, `--good`, `Title`, `body`], untouched(runId))
    expect(outcome).toEqual({
      code: 1,
      body: { success: false, error: `push works only inside a run (no ENGINE_RUN_ID)` },
    })
  }
})

Deno.test(`push --urgent, --notice and --good record their respective kind once`, async () => {
  for (
    const [flag, kind] of [
      [`--urgent`, PushKind.Urgent],
      [`--notice`, PushKind.Notice],
      [`--good`, PushKind.Good],
    ] as const
  ) {
    const { deps, details } = recordingDeps()
    const outcome = await main([`push`, flag, `Title`, `Body`], deps)
    expect(outcome).toEqual({
      code: 0,
      body: { success: true, output: `asked: the run's supervisor sends it` },
    })
    expect(details).toEqual([JSON.stringify({ kind, title: `Title`, body: `Body` })])
  }
})

Deno.test(`StoredPush accepts urgent, good and notice, and rejects other kinds`, () => {
  for (const kind of [PushKind.Urgent, PushKind.Good, PushKind.Notice]) {
    expect(StoredPush({ kind, title: `T`, body: `B` })).toEqual({ kind, title: `T`, body: `B` })
  }
  for (const kind of [PushKind.Ask, PushKind.Digest, PushKind.Test, 0, 9]) {
    expect(StoredPush({ kind, title: `T`, body: `B` }) instanceof type.errors).toBe(true)
  }
})

Deno.test(`done outside a run is refused before the database is read`, async () => {
  const outcome = await main([`done`, `acme/shop#1`, `merged`], untouched(null))
  expect(outcome).toEqual({
    code: 1,
    body: { success: false, error: `done works only inside a run (no ENGINE_RUN_ID)` },
  })
})

Deno.test(`done refuses a bad ref, blank evidence and evidence over 2000 characters`, async () => {
  const bad = [
    [],
    [`acme/shop#0`, `merged`],
    [`acme/shop`, `merged`],
    [`../x#1`, `merged`],
    [`acme/shop#1`],
    [`acme/shop#1`, ``, `  `],
    [`acme/shop#1`, `x`.repeat(2001)],
    [`acme/shop#1`, `x`.repeat(1000), `y`.repeat(1000)],
  ]
  for (const args of bad) {
    const outcome = await main([`done`, ...args], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
    if (!outcome.body.success) expect(outcome.body.error).toContain(USAGE)
  }
})

Deno.test(`reserve outside a run is refused before the database is read`, async () => {
  for (const runId of [null, ``, `not-a-uuid`]) {
    const outcome = await main([`reserve`, `--branch`, `feat/a`, `src/a.ts`], untouched(runId))
    expect(outcome).toEqual({
      code: 1,
      body: { success: false, error: `reserve works only inside a run (no ENGINE_RUN_ID)` },
    })
  }
})

Deno.test(`reserve refuses missing or bad --branch, unknown flags, and 0 or over 200 paths`, async () => {
  const over200 = Array.from({ length: 201 }, (_, i) => `src/file-${i}.ts`)
  const bad = [
    [],
    [`src/a.ts`],
    [`--branch`],
    [`--branch`, ``, `src/a.ts`],
    [`--branch`, `feat a`, `src/a.ts`],
    [`--branch`, `feat\na`, `src/a.ts`],
    [`--branch`, `feat..a`, `src/a.ts`],
    [`--branch`, `-feat`, `src/a.ts`],
    [`--branch`, `a`.repeat(201), `src/a.ts`],
    [`--branch`, `feat/a`, `--branch`, `feat/b`, `src/a.ts`],
    [`--branch`, `feat/a`, `--unknown`, `src/a.ts`],
    [`--branch`, `feat/a`],
    [`--branch`, `feat/a`, `--`],
    [`--branch`, `feat/a`, ...over200],
  ]
  for (const args of bad) {
    const outcome = await main([`reserve`, ...args], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
    if (!outcome.body.success) expect(outcome.body.error).toContain(USAGE)
  }
})

Deno.test(`reserve refuses globs, absolute paths, backslashes, trailing slashes, empty, dot and dot-dot segments`, async () => {
  const bad = [
    ``,
    `/etc/passwd`,
    `\\windows\\a`,
    `C:/a.ts`,
    `src\\a.ts`,
    `src/`,
    `src//a.ts`,
    `.`,
    `./a.ts`,
    `src/./a.ts`,
    `..`,
    `../a.ts`,
    `src/../a.ts`,
    `src/..`,
    `src/*.ts`,
    `src/?.ts`,
    `src/{a,b}.ts`,
    `src/a\nb.ts`,
    `src/${`a`.repeat(500)}.ts`,
  ]
  for (const path of bad) {
    const outcome = await main([`reserve`, `--branch`, `feat/a`, `--`, path], untouched())
    expect(outcome.code).toBe(1)
    expect(outcome.body.success).toBe(false)
    if (!outcome.body.success) expect(outcome.body.error).toContain(USAGE)
  }
})

Deno.test(`reserve accepts bracketed route paths, deduplicates duplicates, and accepts 200 long paths`, async () => {
  const queries: string[] = []
  let inserted = 0
  const tx = ((strings: TemplateStringsArray) => {
    const query = strings.join(``)
    queries.push(query)
    if (query.includes(`SELECT id, status, issue, cwd FROM runs`)) {
      return Promise.resolve([{
        id: RUN_ID,
        status: RunStatus.Running,
        issue: `acme/shop#1`,
        cwd: `/work/shop`,
      }])
    }
    if (query.includes(`SELECT project, reserve_files FROM queue_projects`)) {
      return Promise.resolve([{ project: `shop`, reserve_files: true }])
    }
    if (query.includes(`pg_advisory_xact_lock`)) return Promise.resolve([])
    if (query.includes(`FROM file_reservations fr`)) return Promise.resolve([])
    if (query.includes(`SELECT id, reserved_at, expires_at FROM file_reservations`)) {
      return Promise.resolve([])
    }
    if (query.includes(`INSERT INTO file_reservations`)) {
      inserted++
      return Promise.resolve([])
    }
    throw new Error(`unexpected query: ${query}`)
  }) as unknown as postgres.Sql
  const sql = {
    begin<T>(fn: (tx: postgres.Sql) => Promise<T>) {
      return fn(tx)
    },
  } as unknown as postgres.Sql
  const deps: AgentRunDeps = {
    ...untouched(),
    sql,
  }
  const dedup = await main(
    [`reserve`, `--branch`, `feat/a`, `routes/[slug].tsx`, `routes/[slug].tsx`],
    deps,
  )
  expect(dedup).toEqual({
    code: 0,
    body: {
      success: true,
      output: `reserved 1 file on feat/a until 2026-11-30T02:00:00.000Z`,
    },
  })
  expect(inserted).toBe(1)

  inserted = 0
  const twoHundred = Array.from({ length: 200 }, (_, i) => `dir/${`x`.repeat(180)}-${i}.ts`)
  const max = await main([`reserve`, `--branch`, `feat/a`, ...twoHundred], deps)
  expect(max).toEqual({
    code: 0,
    body: {
      success: true,
      output: `reserved 200 files on feat/a until 2026-11-30T02:00:00.000Z`,
    },
  })
  expect(inserted).toBe(200)
})
