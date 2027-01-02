import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { UserRole } from "@domain/identity"
import { answerRow } from "@server/engine-asks/+lib.ts"
import {
  DecisionKind,
  ghCli,
  postAnswers,
  QueueStatus,
  sqlCommentStore,
  tick,
  tickCli as main,
} from "@server/engine-queue/+lib.ts"
import { RunStatus } from "@server/engine-runs/+lib.ts"
import { type FakeGh, fakeGh, issueListRepo } from "@server/engine-queue/testing/fake-gh.ts"
import { conditions, signals } from "@server/engine-queue/testing/inputs.ts"
import { issue as sampleIssue } from "@server/engine-queue/testing/sample.ts"
import { checkWaiting, REASONS, WAITING_EVERY_MS } from "@server/engine-waiting/+lib.ts"
import type { WaitingItem } from "@server/engine-waiting/classify.ts"
import { syncGithubAsks } from "@server/engine-waiting/waiting.ts"
import { hasOpenAsk } from "@server/engine-queue/owner-held.ts"
import { hintsDuring } from "./engine-hints.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The tick's "Waiting on you" read (docs/engine-waiting.md) on a real Postgres with the mirror's,
 * the queue's, the asks' and the waiting tables, with a fake `gh`. The expected rows are what the
 * old engine's `checkWaiting` writes for the same answers. Needs `DB_HOST`, `DB_USER`, `DB_PASS`
 * and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-12T05:00:00.000Z`)
const later = (ms: number) => new Date(NOW.getTime() + ms)
const SHOP = `acme/shop`
const DOTFILES = `acme/dotfiles`
const RINGMASTER = `acme/ringmaster`

const { withSchema, withFreshSchema } = migratedSchema({ max: 4 })

/** Registers a live queue project without a mirror row. */
async function project(sql: postgres.Sql, repo: string) {
  await sql`INSERT INTO queue_projects (project, shadow, updated_at)
    VALUES (${repo.split(`/`)[1]}, false, ${NOW})`
}

const url = (repo: string, kind: `issues` | `pull`, n: number) =>
  `https://github.com/${repo}/${kind}/${n}`

const OPENED = `2026-11-10T00:00:00Z`
const UPDATED = `2026-11-11T00:00:00Z`
const PR_UPDATED = `2026-11-11T12:00:00Z`
const GATE_AT = `2026-11-11T20:00:00Z`

const ghIssue = (repo: string, n: number, labels: string[], over: object = {}) => ({
  number: n,
  title: `Issue ${n}`,
  url: url(repo, `issues`, n),
  author: { id: `MDQ6VXNlcjQ5OTU4MTQ=`, is_bot: false, login: `acme`, name: `Owner` },
  labels: labels.map((name) => ({ id: `LA_x`, name, description: ``, color: `fff` })),
  body: ``,
  createdAt: OPENED,
  updatedAt: UPDATED,
  ...over,
})

const ghPull = (repo: string, n: number, over: object = {}) => ({
  number: n,
  title: `PR ${n}`,
  url: url(repo, `pull`, n),
  author: { login: `acme` },
  createdAt: OPENED,
  updatedAt: PR_UPDATED,
  statusCheckRollup: [],
  comments: [],
  ...over,
})

const DECISION_BODY =
  `## What I suggest\n\n- **A. Keep it.** No work.\n- **B. Drop it.** One PR.\n\nMy pick: B.\n`

const MANUAL_BODY =
  `<!-- agent -->\n## In short\n\nRotate the **Stripe** key.\n\n## Why it matters\n\nIt leaked.\n`

/** The fake's answers: one of every kind in shop, a manual step in dotfiles, none in ringmaster. */
function github(): FakeGh {
  const fake = fakeGh()
  fake.waitingIssues.set(SHOP, [
    ghIssue(SHOP, 1, [`manual`], { body: MANUAL_BODY }),
    ghIssue(SHOP, 2, [`needs-decision`], { body: DECISION_BODY }),
    ghIssue(SHOP, 3, [`needs-decision`], { body: null }),
    ghIssue(SHOP, 4, [], { author: { login: `stranger` } }),
    ghIssue(SHOP, 5, [`p1-critical`]),
  ])
  fake.waitingPulls.set(SHOP, [
    ghPull(SHOP, 10, {
      comments: [{
        author: { login: `acme` },
        body: `<!-- agent -->\nReviewer gate failed twice.`,
        createdAt: GATE_AT,
      }],
      statusCheckRollup: [{ __typename: `StatusContext`, state: `SUCCESS` }],
    }),
    ghPull(SHOP, 11, {
      statusCheckRollup: [{ __typename: `CheckRun`, conclusion: `FAILURE` }],
    }),
    ghPull(SHOP, 12, {
      statusCheckRollup: [{ __typename: `CheckRun`, conclusion: `SUCCESS` }],
    }),
    ghPull(SHOP, 13, { author: { login: `dependabot[bot]` } }),
  ])
  fake.waitingIssues.set(DOTFILES, [ghIssue(DOTFILES, 7, [`manual`])])
  fake.waitingIssues.set(RINGMASTER, [])
  return fake
}

const outside = (login: string) => `Opened by ${login}. Agents leave it alone until you ask.`

/** The `waiting` rows the old engine writes for {@link github}'s answers, by project and URL. */
const EXPECTED_ROWS = [
  [`dotfiles`, `manual`, `Issue 7`, url(DOTFILES, `issues`, 7), REASONS.manual, `acme`, UPDATED],
  [`shop`, `manual`, `Issue 1`, url(SHOP, `issues`, 1), REASONS.manual, `acme`, UPDATED],
  [`shop`, `question`, `Issue 2`, url(SHOP, `issues`, 2), REASONS.pick, `acme`, UPDATED],
  [
    `shop`,
    `question`,
    `Issue 3`,
    url(SHOP, `issues`, 3),
    REASONS.question,
    `acme`,
    UPDATED,
  ],
  [
    `shop`,
    `outside`,
    `Issue 4`,
    url(SHOP, `issues`, 4),
    outside(`stranger`),
    `stranger`,
    OPENED,
  ],
  [
    `shop`,
    `gate-failed`,
    `PR 10`,
    url(SHOP, `pull`, 10),
    REASONS[`gate-failed`],
    `acme`,
    GATE_AT,
  ],
  [
    `shop`,
    `no-green-check`,
    `PR 11`,
    url(SHOP, `pull`, 11),
    REASONS[`no-green-check`],
    `acme`,
    PR_UPDATED,
  ],
  [
    `shop`,
    `outside`,
    `PR 13`,
    url(SHOP, `pull`, 13),
    outside(`dependabot[bot]`),
    `dependabot[bot]`,
    OPENED,
  ],
]

/** The open asks the old engine's `syncGithubAsks` makes of {@link EXPECTED_ROWS}. */
const EXPECTED_ASKS = EXPECTED_ROWS.filter(([, kind]) =>
  ![`gate-failed`, `no-green-check`].includes(kind)
).map(([project, kind, title, link, reason, , since]) => ({
  project,
  issue: link.replace(/^https:\/\/github\.com\/(.+)\/(?:issues|pull)\/(\d+)$/, `$1#$2`),
  run_id: null,
  source: `github:${kind}:${link}`,
  kind,
  question: title,
  options: link === url(SHOP, `issues`, 2)
    ? [{ label: `B. Drop it`, detail: `One PR.` }, { label: `A. Keep it`, detail: `No work.` }]
    : [],
  context: link === url(SHOP, `issues`, 1) ? `Rotate the Stripe key.\n\n${reason}` : reason,
  url: link,
  created_at: since,
  closed_at: null,
}))

async function waitingRows(sql: postgres.Sql) {
  const rows = await sql`SELECT project, kind, title, url, reason, author, since FROM waiting
    ORDER BY project, url COLLATE "C"`
  return rows.map((row) => [
    row.project,
    row.kind,
    row.title,
    row.url,
    row.reason,
    row.author,
    row.since.toISOString().replace(`.000Z`, `Z`),
  ])
}

/** An ask as {@link asks} reads it, with its creation time as GitHub writes one. */
interface AskRow {
  project: string
  issue: string | null
  run_id: string | null
  source: string
  kind: string
  question: string
  options: unknown
  context: string
  url: string | null
  created_at: Date
  closed_at: Date | null
}

async function asks(sql: postgres.Sql, open = true) {
  const rows = await sql<
    AskRow[]
  >`SELECT project, issue, run_id, source, kind, question, options, context,
      url, created_at, closed_at FROM asks
     WHERE source LIKE 'github:%' AND (closed_at IS NULL) = ${open}
     ORDER BY project, url COLLATE "C"`
  return rows.map((row) => ({
    ...row,
    created_at: row.created_at.toISOString().replace(`.000Z`, `Z`),
  }))
}

const checks = (sql: postgres.Sql) =>
  sql`SELECT repo, checked_at, error FROM waiting_checks ORDER BY repo`

const deps = (sql: postgres.Sql, fake: FakeGh) => ({ sql, github: ghCli(fake.exec) })

Deno.test(`a read keeps technical PRs in waiting without opening owner asks`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    const outcome = await checkWaiting(deps(sql, fake), NOW)
    expect(outcome).toEqual({
      read: true,
      repos: 3,
      rows: 8,
      opened: 6,
      closed: 0,
      stale: 0,
      errors: [],
    })
    expect(await waitingRows(sql)).toEqual(EXPECTED_ROWS)
    expect(await asks(sql)).toEqual(EXPECTED_ASKS)
    expect(await checks(sql)).toEqual(
      [DOTFILES, RINGMASTER, SHOP].map((repo) => ({ repo, checked_at: NOW, error: null })),
    )
    // Independent repositories start together. Within each, read issues before pulls.
    const reads = fake.calls.map((argv) => {
      const repo = issueListRepo(argv)
      return repo ? `issues ${repo}` : `${argv.slice(1, 3).join(` `)} ${argv[4]}`
    })
    expect(reads).toEqual([
      `issues ${SHOP}`,
      `issues ${DOTFILES}`,
      `issues ${RINGMASTER}`,
      `pr list ${SHOP}`,
      `pr list ${DOTFILES}`,
      `pr list ${RINGMASTER}`,
    ])
  })
})

/** The repositories a read listed issues of, in order. */
const listed = (fake: FakeGh) => fake.calls.flatMap((argv) => issueListRepo(argv) ?? [])

Deno.test(`a project added in this instance only is read too`, async () => {
  await withSchema(async (sql) => {
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', ${SHOP})`
    const fake = github()
    const outcome = await checkWaiting(deps(sql, fake), NOW)
    expect([outcome.repos, outcome.errors]).toEqual([3, []])
    expect(listed(fake)).toEqual([SHOP, DOTFILES, RINGMASTER])
    expect(await waitingRows(sql)).toEqual(EXPECTED_ROWS)
  })
})

Deno.test(`a tooling repository also queued and added here is read once`, async () => {
  await withSchema(async (sql) => {
    await project(sql, DOTFILES)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('dotfiles', ${DOTFILES})`
    const fake = github()
    expect((await checkWaiting(deps(sql, fake), NOW)).repos).toBe(2)
    expect(listed(fake)).toEqual([DOTFILES, RINGMASTER])
  })
})

Deno.test(`a queued project added under another owner reads only that repository`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', 'other/shop')`
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    expect(listed(fake)).toEqual([`other/shop`, DOTFILES, RINGMASTER])
  })
})

Deno.test(`GitHub is read at most every 10 minutes`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const calls = fake.calls.length
    const soon = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS - 1))
    expect(soon.read).toBe(false)
    expect(fake.calls.length).toBe(calls)
    const due = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
    expect(due.read).toBe(true)
    expect(fake.calls.length).toBe(calls * 2)
  })
})

Deno.test(`a read another tick holds reads nothing and fails nothing`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    const other = await sql.reserve()
    try {
      await other`SELECT pg_advisory_lock(hashtext('engine-waiting:' || current_schema()))`
      const outcome = await checkWaiting(deps(sql, fake), NOW)
      expect([outcome.read, outcome.errors]).toEqual([false, []])
      expect(fake.calls).toEqual([])
    } finally {
      await other`SELECT pg_advisory_unlock(hashtext('engine-waiting:' || current_schema()))`
      other.release()
    }
    expect((await checkWaiting(deps(sql, fake), NOW)).read).toBe(true)
  })
})

Deno.test(`a failed repository read is recorded, keeps its rows and the others are still read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    fake.failing.add(DOTFILES)
    fake.waitingIssues.set(SHOP, [])
    fake.waitingPulls.set(SHOP, [])
    const at = later(WAITING_EVERY_MS)
    const outcome = await checkWaiting(deps(sql, fake), at)
    const failure =
      `gh api repos/${DOTFILES}/issues?state=open&per_page=100 failed: could not list ${DOTFILES}`
    expect(outcome.errors).toEqual([`waiting: could not read ${DOTFILES}: ${failure}`])
    expect([outcome.repos, outcome.rows, outcome.closed]).toEqual([2, 0, 5])
    expect(await waitingRows(sql)).toEqual([EXPECTED_ROWS[0]])
    expect((await asks(sql)).map((ask) => ask.source)).toEqual([
      `github:manual:${url(DOTFILES, `issues`, 7)}`,
    ])
    expect(await checks(sql)).toEqual([
      { repo: DOTFILES, checked_at: at, error: failure },
      { repo: RINGMASTER, checked_at: at, error: null },
      { repo: SHOP, checked_at: at, error: null },
    ])
  })
})

for (const recovered of [true, false]) {
  const result = recovered ? `saves the new rows` : `keeps the rows and records the last error`
  Deno.test(`waiting pull retry ${result}`, async () => {
    await withSchema(async (sql) => {
      await project(sql, SHOP)
      const fake = github()
      if (!recovered) {
        await checkWaiting(deps(sql, fake), NOW)
        fake.waitingPulls.set(SHOP, [])
      }
      let calls = 0
      const client = ghCli((args, options) => {
        if (args[1] === `pr` && args[2] === `list` && args[4] === SHOP) {
          calls++
          if (calls === 1 || !recovered) {
            const stderr = calls === 1 ? `HTTP 502` : `HTTP 504`
            return Promise.resolve({ success: false, code: 1, stdout: ``, stderr })
          }
        }
        return fake.exec(args, options)
      }, () => Promise.resolve())
      const at = later(WAITING_EVERY_MS)
      const outcome = await checkWaiting({ sql, github: client }, at)
      const error = recovered ? null : `gh pr list failed: HTTP 504`
      expect(outcome.errors).toEqual(error ? [`waiting: could not read ${SHOP}: ${error}`] : [])
      expect(calls).toBe(2)
      expect((await checks(sql)).find((row) => row.repo === SHOP)).toEqual({
        repo: SHOP,
        checked_at: at,
        error,
      })
      expect(await waitingRows(sql)).toEqual(EXPECTED_ROWS)
    })
  })
}

Deno.test(`an answer of the wrong shape fails only its repository's read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    fake.waitingPulls.set(SHOP, [ghPull(SHOP, 10, { updatedAt: `soon` })])
    const outcome = await checkWaiting(deps(sql, fake), NOW)
    expect(outcome.errors.length).toBe(1)
    expect(outcome.errors[0]).toMatch(
      /^waiting: could not read acme\/shop: gh pr list answered/,
    )
    expect(await waitingRows(sql)).toEqual([EXPECTED_ROWS[0]])
  })
})

/** Every `waiting` row with the marks any write or row lock leaves on it. */
const waitingVersions = (sql: postgres.Sql) =>
  sql`SELECT *, ctid::text, xmin::text, xmax::text FROM waiting ORDER BY project, url COLLATE "C"`

Deno.test(`a read writes only the waiting rows that came, went or changed`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const before = await waitingVersions(sql)
    fake.waitingIssues.set(SHOP, [
      ghIssue(SHOP, 1, [`manual`], { body: MANUAL_BODY }),
      ghIssue(SHOP, 2, [`needs-decision`], { body: DECISION_BODY, title: `Renamed` }),
      ghIssue(SHOP, 6, [`manual`]),
    ])
    const outcome = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
    expect(outcome.errors).toEqual([])
    const row = (n: number, title: string, kind: string, reason: string) => [
      `shop`,
      kind,
      title,
      url(SHOP, `issues`, n),
      reason,
      `acme`,
      UPDATED,
    ]
    const kept = EXPECTED_ROWS.filter(([, , title]) => !/^Issue [234]$/.test(title))
    expect(await waitingRows(sql)).toEqual([
      ...kept.slice(0, 2),
      row(2, `Renamed`, `question`, REASONS.pick),
      row(6, `Issue 6`, `manual`, REASONS.manual),
      ...kept.slice(2),
    ])
    const written = (await waitingVersions(sql))
      .filter((now) => !before.some((old) => old.url === now.url && old.xmin === now.xmin))
    expect(written.map((now) => now.title)).toEqual([`Renamed`, `Issue 6`])
  })
})

Deno.test(`an empty mirror keeps live and shadow queue asks open across reads (#1551)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    await sql`INSERT INTO projects_added (name, repo) VALUES ('shop', ${SHOP})`
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const snapshot = async () => ({
      waiting: await waitingVersions(sql),
      asks: await sql`SELECT *, xmin::text AS version FROM asks ORDER BY id`,
    })
    const before = await snapshot()
    expect(await asks(sql)).toEqual(EXPECTED_ASKS)
    await sql`DELETE FROM projects_added WHERE name = 'shop'`
    await sql`UPDATE queue_projects SET shadow = true WHERE project = 'shop'`
    const outcome = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
    expect([outcome.read, outcome.opened, outcome.closed]).toEqual([true, 0, 0])
    expect(listed(fake)).toEqual([SHOP, DOTFILES, RINGMASTER, SHOP, DOTFILES, RINGMASTER])
    // `xmin` changes with any write to a row, even one that writes the same values.
    expect(await snapshot()).toEqual(before)
  })
})

/** `count` open issues of `SHOP`, newest first as `gh` lists them; `of` gives one's labels. */
const openIssues = (count: number, of: (n: number) => [string[], object?]) =>
  Array.from({ length: count }, (_, i) => ghIssue(SHOP, count - i, ...of(count - i)))

Deno.test(`the oldest of 250 open issues still ask the owner (#2221)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = fakeGh()
    fake.waitingIssues.set(RINGMASTER, [])
    fake.waitingIssues.set(DOTFILES, [])
    fake.waitingIssues.set(
      SHOP,
      openIssues(250, (n) => {
        if (n === 1) return [[`manual`]]
        if (n === 2) return [[`needs-decision`]]
        return n === 3 ? [[`manual`], { author: { login: `stranger` } }] : [[]]
      }),
    )
    const outcome = await checkWaiting(deps(sql, fake), NOW)
    expect((await asks(sql)).map((ask) => [ask.kind, ask.url])).toEqual([
      [`manual`, url(SHOP, `issues`, 1)],
      [`question`, url(SHOP, `issues`, 2)],
      [`outside`, url(SHOP, `issues`, 3)],
    ])
    expect(outcome.errors).toEqual([])
  })
})

Deno.test(`an issue closed while more than 200 are open closes its ask (#2221)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = fakeGh()
    fake.waitingIssues.set(RINGMASTER, [])
    fake.waitingIssues.set(DOTFILES, [])
    const open = openIssues(250, (n) => n === 250 ? [[`manual`]] : [[]])
    fake.waitingIssues.set(SHOP, open)
    await checkWaiting(deps(sql, fake), NOW)
    expect((await asks(sql)).map((ask) => ask.url)).toEqual([url(SHOP, `issues`, 250)])
    fake.waitingIssues.set(SHOP, open.slice(1))
    const outcome = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
    expect(outcome.closed).toBe(1)
    expect(await asks(sql)).toEqual([])
  })
})

for (
  const [issues, pulls, cut] of [
    [1001, 100, `issues`],
    [1000, 101, `pull requests`],
    [1001, 101, `issues and pull requests`],
    [1000, 100, ``],
  ] as const
) {
  const issuesCut = issues > 1000
  Deno.test(`#1594: ${issues} issues and ${pulls} PRs open visible asks and ${issuesCut ? `keep` : `close`} a missing issue's`, async () => {
    await withSchema(async (sql) => {
      await project(sql, SHOP)
      const fake = fakeGh()
      fake.waitingIssues.set(RINGMASTER, [])
      fake.waitingIssues.set(SHOP, [ghIssue(SHOP, 1, [`manual`])])
      fake.waitingIssues.set(DOTFILES, [ghIssue(DOTFILES, 2, [`manual`])])
      await checkWaiting(deps(sql, fake), NOW)
      fake.waitingIssues.set(DOTFILES, [])
      fake.waitingIssues.set(
        SHOP,
        Array.from({ length: issues }, (_, i) => ghIssue(SHOP, i + 3, i >= 999 ? [`manual`] : [])),
      )
      fake.waitingPulls.set(
        SHOP,
        Array.from({ length: pulls }, (_, i) =>
          ghPull(
            SHOP,
            i + 300,
            i >= 99 ? { author: { login: `stranger` } } : { updatedAt: NOW.toISOString() },
          )),
      )
      const outcome = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
      const visible = [url(SHOP, `issues`, 1002), url(SHOP, `pull`, 399)]
      expect((await asks(sql)).map((ask) => ask.url)).toEqual(
        issuesCut ? [url(SHOP, `issues`, 1), ...visible] : visible,
      )
      expect(outcome.closed).toBe(issuesCut ? 1 : 2)
      expect(outcome.errors).toEqual(cut ? [`waiting: ${SHOP}: cut ${cut}`] : [])
      const error = async () => (await checks(sql)).find((row) => row.repo === SHOP)?.error
      expect(await error()).toBe(cut ? `cut ${cut}` : null)
      const reads = fake.calls.flatMap((args) => {
        if (issueListRepo(args) === SHOP) return [`issues`]
        const limit = args[args.indexOf(`--limit`) + 1]
        return args[4] === SHOP ? [`${args[1]} ${args[2]} ${limit}`] : []
      })
      expect(reads).toEqual([`issues`, `pr list 101`, `issues`, `pr list 101`])
      // A cut that ends clears the error.
      fake.waitingIssues.set(SHOP, [])
      fake.waitingPulls.set(SHOP, [])
      await checkWaiting(deps(sql, fake), later(2 * WAITING_EVERY_MS))
      expect(await error()).toBeNull()
    })
  })
}

Deno.test(`CI approval and a repeated refusal still open specific human requests`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    const refusal = {
      author: { login: `acme` },
      body: `<!-- agent -->\nReviewer gate failed: Lost edits`,
    }
    fake.waitingPulls.set(SHOP, [
      ghPull(SHOP, 10, {
        comments: [{ ...refusal, createdAt: UPDATED }, { ...refusal, createdAt: GATE_AT }],
      }),
      ghPull(SHOP, 11, { statusCheckRollup: [{ conclusion: `ACTION_REQUIRED` }] }),
    ])
    await checkWaiting(deps(sql, fake), NOW)
    expect(
      (await asks(sql)).filter((ask) => ask.url?.includes(`/pull/`)).map((ask) => ask.question),
    ).toEqual([
      `Which change should resolve the repeated review finding “Lost edits”?`,
      `Approve the CI run for acme/shop#11`,
    ])
  })
})

Deno.test(`a cut PR list rechecks missing PRs and keeps the last state on failed reads`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    fake.waitingPulls.set(SHOP, [ghPull(SHOP, 999)])
    await checkWaiting(deps(sql, fake), NOW)
    fake.waitingPulls.set(
      SHOP,
      Array.from({ length: 101 }, (_, i) => ghPull(SHOP, i + 1, { updatedAt: NOW.toISOString() })),
    )
    const base = deps(sql, fake)
    const read = async (step: number) => {
      await checkWaiting(base, later(step * WAITING_EVERY_MS))
      return await sql`SELECT title FROM waiting WHERE kind = 'no-green-check'`
    }
    expect(await read(1)).toEqual([{ title: `PR 999` }])
    fake.waitingPulls.set(SHOP, [
      ...fake.waitingPulls.get(SHOP)!,
      ghPull(SHOP, 999, {
        state: `OPEN`,
        statusCheckRollup: [{ state: `SUCCESS` }],
      }),
    ])
    expect(await read(2)).toEqual([])
    expect(fake.calls.some((call) => call.slice(1, 4).join(` `) === `pr view 999`)).toBe(true)
  })
})

Deno.test(`an item that left closes its ask, and one that comes back unanswered opens it again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const [manual] = await sql`SELECT id FROM asks WHERE url = ${url(SHOP, `issues`, 1)}`
    const issues = fake.waitingIssues.get(SHOP)!
    fake.waitingIssues.set(SHOP, issues.slice(1))
    const left = later(WAITING_EVERY_MS)
    expect((await checkWaiting(deps(sql, fake), left)).closed).toBe(1)
    const [closed] = await sql`SELECT closed_at FROM asks WHERE id = ${manual.id}`
    expect(closed.closed_at).toEqual(left)
    expect((await waitingRows(sql)).map((row) => row[3])).not.toContain(url(SHOP, `issues`, 1))

    fake.waitingIssues.set(SHOP, issues)
    expect((await checkWaiting(deps(sql, fake), later(2 * WAITING_EVERY_MS))).opened).toBe(1)
    const back = await sql`SELECT id, closed_at FROM asks WHERE url = ${url(SHOP, `issues`, 1)}`
    expect(back).toEqual([{ id: manual.id, closed_at: null }])

    // Answered, it stays closed though the item is still there.
    await sql`UPDATE asks SET answer = 'done', answered_at = ${NOW}, closed_at = ${NOW}
      WHERE id = ${manual.id}`
    expect((await checkWaiting(deps(sql, fake), later(3 * WAITING_EVERY_MS))).opened).toBe(0)
    const [answered] = await sql`SELECT closed_at FROM asks WHERE id = ${manual.id}`
    expect(answered.closed_at).toEqual(NOW)
  })
})

/** Stores a Done on Now for ask `id`, undone at `undoneAt` when given, as answers and Undo do. */
const doneOnNow = (
  sql: postgres.Sql | postgres.TransactionSql,
  id: string,
  undoneAt: Date | null = null,
) =>
  sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by, undone_at)
    VALUES (${uuidV7()}, ${id}, 'done', 1, ${undoneAt})`

/**
 * Reads SHOP's first waiting issue, answers its ask on Now with `undoneAt` as {@link doneOnNow}
 * does, lets the issue leave and come back; answers the ask's id, when it left and what the read
 * that saw it back opened.
 */
async function answeredThenBack(sql: postgres.Sql, undoneAt: Date | null) {
  await project(sql, SHOP)
  const fake = github()
  await checkWaiting(deps(sql, fake), NOW)
  const [manual] = await sql`SELECT id FROM asks WHERE url = ${url(SHOP, `issues`, 1)}`
  await doneOnNow(sql, manual.id, undoneAt)
  const issues = fake.waitingIssues.get(SHOP)!
  fake.waitingIssues.set(SHOP, issues.slice(1))
  const left = later(WAITING_EVERY_MS)
  expect((await checkWaiting(deps(sql, fake), left)).closed).toBe(1)
  fake.waitingIssues.set(SHOP, issues)
  const back = await checkWaiting(deps(sql, fake), later(2 * WAITING_EVERY_MS))
  return { id: manual.id as string, left, opened: back.opened }
}

Deno.test(`an ask answered on Now stays closed when its item leaves and comes back`, async () => {
  await withSchema(async (sql) => {
    const { id, left, opened } = await answeredThenBack(sql, null)
    expect(opened).toBe(0)
    expect(await sql`SELECT closed_at FROM asks WHERE id = ${id}`).toEqual([{ closed_at: left }])
  })
})

Deno.test(`an ask whose Now answer was undone opens again when its item comes back`, async () => {
  await withSchema(async (sql) => {
    const { id, opened } = await answeredThenBack(sql, NOW)
    expect(opened).toBe(1)
    expect(await sql`SELECT closed_at FROM asks WHERE id = ${id}`).toEqual([{ closed_at: null }])
  })
})

Deno.test(`an open ask answered on Now keeps its options when its issue's options change`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const [ask] = await sql`SELECT id, options, context FROM asks
      WHERE url = ${url(SHOP, `issues`, 2)}`
    await doneOnNow(sql, ask.id)
    const issues = fake.waitingIssues.get(SHOP)!
    fake.waitingIssues.set(SHOP, [
      ghIssue(SHOP, 2, [`needs-decision`], { body: `- A. Yes.\n- B. No.\n\nMy pick: A.` }),
      ...issues.filter((issue) => (issue as { number: number }).number !== 2),
    ])
    expect((await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))).opened).toBe(0)
    const [after] = await sql`SELECT id, options, context FROM asks WHERE id = ${ask.id}`
    expect(after).toEqual(ask)
  })
})

Deno.test(`a question whose options changed takes them`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const issues = fake.waitingIssues.get(SHOP)!
    fake.waitingIssues.set(SHOP, [
      ghIssue(SHOP, 2, [`needs-decision`], { body: `- A. Yes.\n- B. No.\n\nMy pick: A.` }),
      ...issues.filter((issue) => (issue as { number: number }).number !== 2),
    ])
    expect((await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))).opened).toBe(1)
    const [ask] = await sql`SELECT options FROM asks WHERE url = ${url(SHOP, `issues`, 2)}`
    expect(ask.options).toEqual([{ label: `A. Yes`, detail: `` }, { label: `B. No`, detail: `` }])
  })
})

Deno.test(`an open ask takes its issue's new question on the next read`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    const issues = fake.waitingIssues.get(SHOP)!
    fake.waitingIssues.set(SHOP, [
      ghIssue(SHOP, 3, [`needs-decision`], { body: `## In short\n\nPostgres or SQLite?\n` }),
      ...issues.filter((issue) => (issue as { number: number }).number !== 3),
    ])
    expect((await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))).opened).toBe(1)
    const [ask] = await sql`SELECT context FROM asks WHERE url = ${url(SHOP, `issues`, 3)}`
    expect(ask.context).toBe(`Postgres or SQLite?\n\n${REASONS.question}`)
  })
})

Deno.test(`a project no longer read loses its rows and check, and its asks close`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    await sql`DELETE FROM queue_projects WHERE project = 'shop'`
    const at = later(WAITING_EVERY_MS)
    const outcome = await checkWaiting(deps(sql, fake), at)
    expect([outcome.repos, outcome.closed]).toEqual([2, 5])
    expect(await waitingRows(sql)).toEqual([EXPECTED_ROWS[0]])
    expect((await checks(sql)).map((row) => row.repo)).toEqual([DOTFILES, RINGMASTER])
    const closed = await sql`SELECT DISTINCT closed_at FROM asks WHERE project = 'shop'`
    expect(closed).toEqual([{ closed_at: at }])
  })
})

/** Adds an open ask of `kind` sourced `source` on `issue`, and answers its id. */
async function ask(
  sql: postgres.Sql,
  source: string,
  issue: string | null,
  kind = `decision`,
) {
  const id = uuidV7()
  await sql`INSERT INTO asks (id, project, issue, source, kind, question, options, created_at)
    VALUES (${id}, 'shop', ${issue}, ${source}, ${kind}, ${`Which? ${id}`},
      ${sql.json([{ label: `A`, detail: `` }])}, ${NOW})`
  return id
}

/** Queues `issue` with `status`. */
const queued = (sql: postgres.Sql, issue: string, status: QueueStatus) =>
  sql`INSERT INTO queue_items (id, issue, project, title, source, rank, status, planned_at,
      updated_at, run_id, lease_until)
    VALUES (${uuidV7()}, ${issue}, 'shop', 'x', 'p1', 1, ${status}, ${NOW}, ${NOW},
      ${status === QueueStatus.Claimed ? uuidV7() : null}, ${
    status === QueueStatus.Claimed ? NOW : null
  })`

Deno.test(`a run's decision closes once its item is done and stays open while it is blocked`, async () => {
  await withSchema(async (sql) => {
    const run = `run:${uuidV7()}`
    await queued(sql, `${SHOP}#2`, QueueStatus.Done)
    await queued(sql, `${SHOP}#3`, QueueStatus.Blocked)
    const done = await ask(sql, run, `${SHOP}#2`)
    const blocked = await ask(sql, run, `${SHOP}#3`)
    expect((await checkWaiting(deps(sql, github()), NOW)).stale).toBe(1)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND kind = 'decision'`
    expect(open.map((row) => row.id)).toEqual([blocked])
    const closed = await sql`SELECT id FROM asks WHERE closed_at IS NOT NULL`
    expect(closed.map((row) => row.id)).toEqual([done])
  })
})

Deno.test(`a run's decision closes once its issue has no queue item or a dropped one`, async () => {
  await withSchema(async (sql) => {
    const run = `run:${uuidV7()}`
    await queued(sql, `${SHOP}#2`, QueueStatus.Dropped)
    await queued(sql, `${SHOP}#3`, QueueStatus.Queued)
    await queued(sql, `${SHOP}#4`, QueueStatus.Waiting)
    const gone = await ask(sql, run, `${SHOP}#1`)
    const dropped = await ask(sql, run, `${SHOP}#2`)
    const keep = [
      await ask(sql, run, `${SHOP}#3`),
      await ask(sql, run, `${SHOP}#4`),
      await ask(sql, run, null),
      await ask(sql, `ask:session`, `${SHOP}#1`),
    ]
    const outcome = await checkWaiting(deps(sql, github()), NOW)
    expect(outcome.stale).toBe(2)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND kind = 'decision'`
    expect(open.map((row) => row.id).sort()).toEqual(keep.sort())
    const closed = await sql`SELECT id, closed_at FROM asks WHERE closed_at IS NOT NULL`
    expect(closed.map((row) => row.id).sort()).toEqual([gone, dropped].sort())
    // A second pass closes nothing more, and leaves the first close time.
    expect((await checkWaiting(deps(sql, github()), later(1))).stale).toBe(0)
    expect(await sql`SELECT id, closed_at FROM asks WHERE closed_at IS NOT NULL`).toEqual(closed)
  })
})

/** Adds a run that ended with `status`, and answers the `source` its asks carry. */
async function ended(sql: postgres.Sql, status: RunStatus) {
  const id = uuidV7()
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/shop', 600, 1000000, 10,
      ${NOW}, ${NOW}, ${status})`
  return `run:${id}`
}

Deno.test(`a run's action closes only when its item is gone or dropped, or its blocked run's item moved on`, async () => {
  await withSchema(async (sql) => {
    const done = await ended(sql, RunStatus.Done)
    const blocked = await ended(sql, RunStatus.Blocked)
    await queued(sql, `${SHOP}#2`, QueueStatus.Dropped)
    await queued(sql, `${SHOP}#3`, QueueStatus.Done)
    await queued(sql, `${SHOP}#4`, QueueStatus.Done)
    await queued(sql, `${SHOP}#5`, QueueStatus.Queued)
    await queued(sql, `${SHOP}#6`, QueueStatus.Waiting)
    await queued(sql, `${SHOP}#7`, QueueStatus.Claimed)
    await queued(sql, `${SHOP}#8`, QueueStatus.Blocked)
    await queued(sql, `${SHOP}#9`, QueueStatus.Queued)
    const closing = [
      await ask(sql, done, `${SHOP}#1`, `action`),
      await ask(sql, done, `${SHOP}#2`, `action`),
      await ask(sql, blocked, `${SHOP}#3`, `action`),
    ]
    const staying = [
      await ask(sql, done, `${SHOP}#4`, `action`),
      await ask(sql, done, `${SHOP}#5`, `action`),
      await ask(sql, done, `${SHOP}#6`, `action`),
      await ask(sql, done, `${SHOP}#7`, `action`),
      await ask(sql, done, `${SHOP}#8`, `action`),
      await ask(sql, blocked, `${SHOP}#9`, `action`),
      await ask(sql, done, null, `action`),
    ]
    expect((await checkWaiting(deps(sql, github()), NOW)).stale).toBe(3)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND kind = 'action'`
    expect(open.map((row) => row.id).sort()).toEqual(staying.sort())
    const closed = await sql`SELECT id FROM asks WHERE closed_at IS NOT NULL`
    expect(closed.map((row) => row.id).sort()).toEqual(closing.sort())
  })
})

/** Adds a run of `issue` starting at `offsetMs` after NOW with `status`, returning `run:<id>`. */
async function issueRun(
  sql: postgres.Sql,
  issue: string,
  status: RunStatus,
  offsetMs: number,
) {
  const id = uuidV7()
  const startedAt = later(offsetMs)
  const endedAt = status === RunStatus.Running ? null : later(offsetMs + 1)
  await sql`INSERT INTO runs (id, name, mode, model, effort, cwd, deadline_sec, budget_micros,
      max_turns, started_at, ended_at, status, issue)
    VALUES (${id}, 'lead', 3, 'opus', 'medium', '/home/u/sync/code/shop', 600, 1000000, 10,
      ${startedAt}, ${endedAt}, ${status}, ${issue})`
  return `run:${id}`
}

Deno.test(`a blocked run's action closes when a later run answers, keeping only the newest blocked ask`, async () => {
  await withSchema(async (sql) => {
    const chain = `${SHOP}#10`
    await queued(sql, chain, QueueStatus.Queued)
    const chainAsks: string[] = []
    for (let i = 0; i < 6; i++) {
      const run = await issueRun(sql, chain, RunStatus.Blocked, i * 1000)
      chainAsks.push(await ask(sql, run, chain, `action`))
    }

    const decided = `${SHOP}#11`
    await queued(sql, decided, QueueStatus.Queued)
    const decidedOld = await ask(
      sql,
      await issueRun(sql, decided, RunStatus.Blocked, 0),
      decided,
      `action`,
    )
    const decidedNew = await ask(
      sql,
      await issueRun(sql, decided, RunStatus.Blocked, 1000),
      decided,
      `decision`,
    )

    const silent = `${SHOP}#12`
    await queued(sql, silent, QueueStatus.Queued)
    const silentAsk = await ask(
      sql,
      await issueRun(sql, silent, RunStatus.Blocked, 0),
      silent,
      `action`,
    )
    await issueRun(sql, silent, RunStatus.Blocked, 1000)

    const answered = [RunStatus.Done, RunStatus.Parked, RunStatus.Waiting]
    const answeredClosing: string[] = []
    const answeredIssues: string[] = []
    for (const [idx, status] of answered.entries()) {
      const issue = `${SHOP}#${20 + idx}`
      answeredIssues.push(issue)
      await queued(sql, issue, QueueStatus.Queued)
      answeredClosing.push(
        await ask(sql, await issueRun(sql, issue, RunStatus.Blocked, 0), issue, `action`),
      )
      await issueRun(sql, issue, status, 1000)
    }

    const nonAnswers = [
      RunStatus.Failed,
      RunStatus.Timeout,
      RunStatus.Budget,
      RunStatus.Turns,
      RunStatus.Stopped,
      RunStatus.Limited,
      RunStatus.Running,
    ]
    const nonAnswerKeeping: string[] = []
    for (const [idx, status] of nonAnswers.entries()) {
      const issue = `${SHOP}#${30 + idx}`
      await queued(sql, issue, QueueStatus.Queued)
      nonAnswerKeeping.push(
        await ask(sql, await issueRun(sql, issue, RunStatus.Blocked, 0), issue, `action`),
      )
      await issueRun(sql, issue, status, 1000)
    }

    const doneVsDone = `${SHOP}#40`
    await queued(sql, doneVsDone, QueueStatus.Queued)
    const doneAsk1 = await ask(
      sql,
      await issueRun(sql, doneVsDone, RunStatus.Done, 0),
      doneVsDone,
      `action`,
    )
    await issueRun(sql, doneVsDone, RunStatus.Done, 1000)

    const doneVsBlocked = `${SHOP}#41`
    await queued(sql, doneVsBlocked, QueueStatus.Queued)
    const doneAsk2 = await ask(
      sql,
      await issueRun(sql, doneVsBlocked, RunStatus.Done, 0),
      doneVsBlocked,
      `action`,
    )
    await issueRun(sql, doneVsBlocked, RunStatus.Blocked, 1000)

    const redIssue = `${SHOP}#42`
    const redSource = await redCi(sql, redIssue, [], RunStatus.Blocked)
    const redAsk = await ask(sql, redSource, redIssue, `action`)
    await issueRun(sql, redIssue, RunStatus.Done, 1000)

    const closing = [...chainAsks.slice(0, 5), decidedOld, ...answeredClosing]
    const staying = [
      chainAsks[5],
      decidedNew,
      silentAsk,
      ...nonAnswerKeeping,
      doneAsk1,
      doneAsk2,
      redAsk,
    ]

    expect((await checkWaiting(deps(sql, github()), NOW)).stale).toBe(closing.length)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND source LIKE 'run:%'`
    expect(open.map((row) => row.id).sort()).toEqual(staying.sort())
    const closed = await sql`SELECT id FROM asks WHERE closed_at IS NOT NULL`
    expect(closed.map((row) => row.id).sort()).toEqual(closing.sort())

    for (const issue of answeredIssues) {
      expect(await hasOpenAsk(sql, [issue])).toBe(false)
    }
  })
})

/**
 * Adds a red-CI lead run on `issue` that ended `status`, answers the `source` its asks carry, and
 * writes one `ci_red_heads` row per `prs` entry for the item.
 */
async function redCi(sql: postgres.Sql, issue: string, prs: string[], status = RunStatus.Done) {
  const source = await ended(sql, status)
  await sql`UPDATE runs SET issue = ${issue}, cause = 'red-ci' WHERE id = ${source.slice(4)}`
  for (const pr of prs) {
    await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
      VALUES (${pr}, ${uuidV7()}, 2, ${NOW}, ${issue})`
  }
  return source
}

Deno.test(`a red-CI run's actions stay open without a queue row, its decision does not (#1498)`, async () => {
  await withSchema(async (sql) => {
    await queued(sql, `${SHOP}#2`, QueueStatus.Dropped)
    const done = await redCi(sql, `${SHOP}#1`, [])
    const droppedRun = await redCi(sql, `${SHOP}#2`, [])
    const blocked = await redCi(sql, `${SHOP}#3`, [], RunStatus.Blocked)
    const decision = await redCi(sql, `${SHOP}#4`, [])
    const keep = [
      await ask(sql, done, `${SHOP}#1`, `action`),
      await ask(sql, blocked, `${SHOP}#3`, `action`),
    ]
    const closing = [
      await ask(sql, droppedRun, `${SHOP}#2`, `action`),
      await ask(sql, decision, `${SHOP}#4`, `decision`),
    ]
    expect((await checkWaiting(deps(sql, github()), NOW)).stale).toBe(2)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND source LIKE 'run:%'`
    expect(open.map((row) => row.id).sort()).toEqual(keep.sort())
    const closed = await sql`SELECT id FROM asks WHERE closed_at IS NOT NULL`
    expect(closed.map((row) => row.id).sort()).toEqual(closing.sort())
  })
})

Deno.test(`a red-CI action closes once every PR its item went red on left the open list (#1498)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    await queued(sql, `${SHOP}#6`, QueueStatus.Queued)
    await queued(sql, `${SHOP}#5`, QueueStatus.Queued)
    await queued(sql, `${SHOP}#7`, QueueStatus.Queued)
    const gone = await ask(
      sql,
      await redCi(sql, `${SHOP}#1`, [`${SHOP}#99`]),
      `${SHOP}#1`,
      `action`,
    )
    const keep = [
      await ask(sql, await redCi(sql, `${SHOP}#2`, [`${SHOP}#12`]), `${SHOP}#2`, `action`),
      await ask(
        sql,
        await redCi(sql, `${SHOP}#3`, [`${SHOP}#99`, `${SHOP}#12`]),
        `${SHOP}#3`,
        `action`,
      ),
      await ask(sql, await redCi(sql, `${SHOP}#4`, []), `${SHOP}#4`, `action`),
      await ask(sql, await redCi(sql, `${SHOP}#6`, [`${SHOP}#99`]), `${SHOP}#6`, `decision`),
      await ask(sql, await ended(sql, RunStatus.Done), `${SHOP}#5`, `action`),
      await ask(
        sql,
        await redCi(sql, `acme/other#99`, [`acme/other#99`]),
        `acme/other#99`,
        `action`,
      ),
    ]
    const other = await ended(sql, RunStatus.Done)
    await sql`UPDATE runs SET issue = ${`${SHOP}#7`}, cause = 'merge' WHERE id = ${other.slice(4)}`
    await sql`INSERT INTO ci_red_heads (pr, head, act, at, item)
      VALUES (${`${SHOP}#99`}, ${uuidV7()}, 2, ${NOW}, ${`${SHOP}#7`})`
    keep.push(await ask(sql, other, `${SHOP}#7`, `action`))
    const fake = github()
    expect((await checkWaiting(deps(sql, fake), NOW)).stale).toBe(1)
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND source LIKE 'run:%'`
    expect(open.map((row) => row.id).sort()).toEqual(keep.sort())
    const closed = await sql`SELECT id FROM asks WHERE closed_at IS NOT NULL AND kind = 'action'`
    expect(closed.map((row) => row.id)).toEqual([gone])
    // A second read closes nothing more.
    expect((await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))).stale).toBe(0)
  })
})

Deno.test(`a red-CI action stays open when the repository lists 100 open PRs or its read failed (#1498)`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const keep = await ask(
      sql,
      await redCi(sql, `${SHOP}#1`, [`${SHOP}#999`]),
      `${SHOP}#1`,
      `action`,
    )
    const fake = github()
    fake.waitingPulls.set(SHOP, Array.from({ length: 100 }, (_, i) => ghPull(SHOP, i + 1)))
    expect((await checkWaiting(deps(sql, fake), NOW)).stale).toBe(0)
    fake.waitingPulls.set(SHOP, [])
    fake.failing.add(SHOP)
    const failed = await checkWaiting(deps(sql, fake), later(WAITING_EVERY_MS))
    expect([failed.stale, failed.errors.length]).toEqual([0, 1])
    const open = await sql`SELECT id FROM asks WHERE closed_at IS NULL AND source LIKE 'run:%'`
    expect(open.map((row) => row.id)).toEqual([keep])
  })
})

Deno.test(`a database failure becomes an error line and never throws`, async () => {
  await withFreshSchema(async (sql) => {
    await sql`DROP TABLE waiting_checks`
    await sql`DROP TABLE queue_items CASCADE`
    const outcome = await checkWaiting(deps(sql, github()), NOW)
    expect(outcome.read).toBe(false)
    expect(outcome.errors.length).toBe(2)
    expect(outcome.errors[0]).toMatch(/^waiting: .*waiting_checks/)
    expect(outcome.errors[1]).toMatch(/^waiting: could not close stale decisions: .*queue_items/)
  })
})

Deno.test(`a paused tick still reads GitHub for the list and prints what it did`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    await sql`INSERT INTO engine_meta (key, value) VALUES ('paused', 'owner away')`
    await sql`INSERT INTO gate_sweep (swept_at) VALUES (${NOW})`
    const fake = github()
    const tickDeps = {
      ...deps(sql, fake),
      now: () => NOW,
      signals: signals(null, null),
      conditions: conditions(),
      scan: () => Promise.resolve(true),
    }
    const result = await tick(tickDeps)
    expect(result?.decisions.map((d) => d.kind)).toEqual([DecisionKind.Stopped])
    expect(result?.waiting).toMatchObject({ read: true, repos: 3, rows: 8, errors: [] })
    expect(await waitingRows(sql)).toEqual(EXPECTED_ROWS)
    // Only reads: no `gh` call that writes, and no other program.
    const isList = (argv: string[]) =>
      issueListRepo(argv) !== undefined || argv[1] === `pr` && argv[2] === `list`
    expect(fake.calls.filter((argv) => argv[0] !== `gh` || !isList(argv))).toEqual([])
    const outcome = await main([], { ...tickDeps, now: () => later(1) })
    const body = outcome.body as { output: { waiting: { read: boolean; stale: number } } }
    expect(body.output.waiting).toEqual({
      read: false,
      repos: 0,
      rows: 0,
      opened: 0,
      closed: 0,
      stale: 0,
      errors: [],
    })
  })
})

/** A question as a read hands it to {@link syncGithubAsks}, with `text` as its body's question. */
const question = (text: string): WaitingItem => ({
  project: `shop`,
  kind: `question`,
  title: `Issue 2`,
  url: url(SHOP, `issues`, 2),
  reason: REASONS.question,
  author: `acme`,
  since: UPDATED,
  options: [],
  text,
})

for (
  const [name, answer, readAgain] of [
    [`an open unchanged ask`, null, `Which?`],
    [
      `an ask answered on GitHub`,
      (sql: postgres.Sql) =>
        sql`UPDATE asks SET answer = 'done', answered_at = ${NOW}, closed_at = ${NOW}`,
      `Which, now?`,
    ],
    [
      `an ask answered on Now`,
      async (sql: postgres.Sql) => {
        const [ask] = await sql`SELECT id FROM asks`
        await doneOnNow(sql, ask.id)
      },
      `Which, now?`,
    ],
  ] as const
) {
  Deno.test(`a second sync of ${name} writes and locks nothing`, async () => {
    await withSchema(async (sql) => {
      await sql.begin((tx) => syncGithubAsks(tx, `shop`, [question(`Which?`)], NOW, true))
      await answer?.(sql)

      const xid = await sql.begin(async (tx) => {
        await syncGithubAsks(tx, `shop`, [question(readAgain)], later(1), true)
        const [row] = await tx`SELECT pg_current_xact_id_if_assigned()::text AS xid`
        return row.xid
      })

      // A transaction gets an id with its first write or row lock.
      expect(xid).toBeNull()
    })
  })
}

/** Waits until `count` sessions of this schema wait on a lock, for at most 10 seconds. */
async function untilBlocked(admin: postgres.Sql, schema: string, count: number) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    const [{ blocked }] = await admin`SELECT COUNT(*)::int AS blocked FROM pg_stat_activity
      WHERE application_name = ${schema} AND wait_event_type = 'Lock'`
    if (blocked >= count) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error(`${count} sessions never waited on a lock`)
}

const AB = [{ label: `A`, detail: `` }, { label: `B`, detail: `` }]
const CD = [{ label: `C`, detail: `` }, { label: `D`, detail: `` }]

/** The one ask's parts a sync may write. */
const askState = async (sql: postgres.Sql) =>
  (await sql`SELECT options, context, closed_at FROM asks`)[0]

for (
  const [name, closedAt, next] of [
    [`options alone changed`, null, { ...question(`Which?`), options: CD }],
    [`context alone changed`, null, { ...question(`Which, now?`), options: AB }],
    [`closed ask came back`, NOW, { ...question(`Which?`), options: AB }],
  ] as const
) {
  Deno.test(`an answer on Now wins over a waiting sync: ${name}`, async () => {
    await withSchema(async (sql, app, schema) => {
      const first = { ...question(`Which?`), options: AB }
      await sql.begin((tx) => syncGithubAsks(tx, `shop`, [first], NOW, true))
      await sql`UPDATE asks SET closed_at = ${closedAt}`
      const before = await askState(sql)
      const [{ id }] = await sql`SELECT id FROM asks`

      let release!: () => void
      const released = new Promise<void>((resolve) => release = resolve)
      let locked!: () => void
      const isLocked = new Promise<void>((resolve) => locked = resolve)
      // Holds the ask's row and answers it only once the sync waits for that row.
      const holder = app.begin(async (tx) => {
        await tx`SELECT 1 FROM asks WHERE id = ${id} FOR UPDATE`
        locked()
        await released
        await doneOnNow(tx, id)
      })
      await isLocked
      const sync = sql.begin((tx) => syncGithubAsks(tx, `shop`, [next], later(1), true))
      try {
        await untilBlocked(app, schema, 1)
      } finally {
        release()
        await holder
      }

      expect((await sync).opened).toBe(0)
      expect(await askState(sql)).toEqual(before)
    })
  })
}

Deno.test(`a sync whose row differs in options alone updates them`, async () => {
  await withSchema(async (sql) => {
    const first = { ...question(`Which?`), options: AB }
    await sql.begin((tx) => syncGithubAsks(tx, `shop`, [first], NOW, true))

    const synced = await sql.begin((tx) =>
      syncGithubAsks(tx, `shop`, [{ ...question(`Which?`), options: CD }], later(1), true)
    )

    expect(synced.opened).toBe(1)
    expect((await askState(sql)).options).toEqual(CD)
  })
})

Deno.test(`a sync that did not lock an ask leaves it alone when Undo lands meanwhile`, async () => {
  await withSchema(async (sql, app) => {
    const first = { ...question(`Which?`), options: AB }
    await sql.begin((tx) => syncGithubAsks(tx, `shop`, [first], NOW, true))
    const [{ id }] = await sql`SELECT id FROM asks`
    await doneOnNow(sql, id)
    const before = await askState(sql)
    const next = { ...question(`Which?`), options: CD }

    const synced = await sql.begin((tx) => {
      let queries = 0
      // Commits the Undo on another connection just before the sync's write, its third query.
      const undoing = new Proxy(tx, {
        apply(target, self, args) {
          const run = () => Reflect.apply(target, self, args)
          // Only tagged templates are queries.
          if (!args[0]?.raw || ++queries !== 3) return run()
          return app`UPDATE ask_answers SET undone_at = ${later(1)}`.then(run)
        },
      })
      return syncGithubAsks(undoing, `shop`, [next], later(1), true)
    })

    expect(synced.opened).toBe(0)
    expect(await askState(sql)).toEqual(before)
    const again = await sql.begin((tx) => syncGithubAsks(tx, `shop`, [next], later(2), true))
    expect(again.opened).toBe(1)
    expect((await askState(sql)).options).toEqual(CD)
  })
})

Deno.test(`an answer that waits for a sync is judged against the new options`, async () => {
  await withSchema(async (sql, app, schema) => {
    await project(sql, SHOP)
    const first = { ...question(`Which?`), options: AB }
    await sql.begin((tx) => syncGithubAsks(tx, `shop`, [first], NOW, true))
    const [{ id }] = await sql`SELECT id FROM asks`
    const [{ userId }] = await sql`
      WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
      INSERT INTO users (id, first_name, last_name, role)
      SELECT id, 'Test', 'Operator', ${UserRole.ADMIN} FROM auth_user RETURNING id AS "userId"`

    let release!: () => void
    const released = new Promise<void>((resolve) => release = resolve)
    let written!: () => void
    const isWritten = new Promise<void>((resolve) => written = resolve)
    // A sync that has written the new options and not committed yet.
    const sync = sql.begin(async (tx) => {
      await syncGithubAsks(tx, `shop`, [{ ...question(`Which?`), options: CD }], later(1), true)
      written()
      await released
    })
    await isWritten
    const answer = answerRow(
      app,
      { askId: id, option: 0, optionLabel: `A` },
      { userId, requestId: null },
      null,
    )
    try {
      // An answer that does not wait ends this at once; the outcome tells.
      await Promise.race([untilBlocked(app, schema, 1), answer])
    } finally {
      release()
      await sync
    }

    expect(await answer).toEqual({ outcome: `option_invalid` })
    expect(await sql`SELECT id FROM ask_answers`).toHaveLength(0)
  })
})

Deno.test(`two overlapping saves of one project both succeed`, async () => {
  await withSchema(async (sql, app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    fake.waitingIssues.get(SHOP)!.push(ghIssue(SHOP, 6, [`manual`]))
    const due = later(WAITING_EVERY_MS)

    let release!: () => void
    const released = new Promise<void>((resolve) => release = resolve)
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => locked = resolve)
    // Holds SHOP's check row, so the first save stops after it wrote its `waiting` rows.
    const holder = app.begin(async (tx) => {
      await tx`SELECT 1 FROM waiting_checks WHERE repo = ${SHOP} FOR UPDATE`
      locked()
      await released
    })
    await isLocked
    const saves = [checkWaiting(deps(sql, fake), due)]
    try {
      await untilBlocked(app, schema, 1)
      // The first read's lock connection drops, so a second read starts while it still saves.
      const dropped = await app`SELECT pg_terminate_backend(pid, 10000) AS ok FROM pg_locks
        WHERE locktype = 'advisory' AND granted
          AND objid = (hashtext('engine-waiting:' || current_schema())::bigint & 4294967295)::oid`
      expect(dropped.map((row) => row.ok)).toEqual([true])
      saves.push(checkWaiting(deps(sql, fake), due))
      await untilBlocked(app, schema, 2)
    } finally {
      release()
      await holder
    }
    const outcomes = await Promise.all(saves)

    expect(
      outcomes.flatMap((outcome) => outcome.errors).filter((e) => e.includes(`could not read`)),
    ).toEqual([])
    const urls = (await waitingRows(sql)).map((row) => row[3])
    expect(urls.filter((u) => u === url(SHOP, `issues`, 6))).toEqual([url(SHOP, `issues`, 6)])
    expect(new Set(urls).size).toBe(urls.length)
  })
})

/** The `engine_change` hints `act` sends in the test's schema (see `hintsDuring`). */
const hints = (sql: postgres.Sql, schema: string, fake: FakeGh, at: Date) =>
  hintsDuring(sql, schema, () => checkWaiting(deps(sql, fake), at))

Deno.test(`a read that wrote rows and opened asks sends one engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    // 8 waiting rows inserted and 6 asks opened; no check carries an error.
    expect(await hints(sql, schema, github(), NOW)).toEqual([14])
  })
})

Deno.test(`a second identical read sends no engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    expect(await hints(sql, schema, fake, later(WAITING_EVERY_MS))).toEqual([])
  })
})

Deno.test(`a read skipped inside 10 minutes sends no engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    expect(await hints(sql, schema, fake, later(WAITING_EVERY_MS - 1))).toEqual([])
  })
})

Deno.test(`a read where an item left sends one engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    fake.waitingIssues.set(SHOP, fake.waitingIssues.get(SHOP)!.slice(1))
    // One row gone and its ask closed.
    expect(await hints(sql, schema, fake, later(WAITING_EVERY_MS))).toEqual([2])
  })
})

Deno.test(`a repository read failing the first time sends one engine_change hint, again none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    fake.failing.add(DOTFILES)
    // Its check's error goes from none to text; its rows and asks stay.
    expect(await hints(sql, schema, fake, later(WAITING_EVERY_MS))).toEqual([1])
    expect(await hints(sql, schema, fake, later(2 * WAITING_EVERY_MS))).toEqual([])
  })
})

Deno.test(`a project no longer read sends one engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    await sql`DELETE FROM queue_projects WHERE project = 'shop'`
    // 7 rows deleted, its check deleted and its 5 asks closed.
    expect(await hints(sql, schema, fake, later(WAITING_EVERY_MS))).toEqual([13])
  })
})

Deno.test(`a stale run decision closing sends one engine_change hint`, async () => {
  await withSchema(async (sql, _app, schema) => {
    await project(sql, SHOP)
    const fake = github()
    await checkWaiting(deps(sql, fake), NOW)
    await queued(sql, `${SHOP}#2`, QueueStatus.Done)
    await ask(sql, `run:${uuidV7()}`, `${SHOP}#2`)
    expect(await hints(sql, schema, fake, later(1))).toEqual([1])
  })
})

const RELABELLED = `2026-11-12T05:05:00Z`
const ASKED_BODY = `## In short\n\nShip the new one?\n`

/** SHOP with one `label`led issue 2, read once; its ask then answered on GitHub at {@link NOW}. */
async function answeredQuestion(sql: postgres.Sql, label = `needs-decision`) {
  await project(sql, SHOP)
  const fake = github()
  const open = ghIssue(SHOP, 2, [label], { body: DECISION_BODY })
  fake.waitingIssues.set(SHOP, [open])
  fake.waitingPulls.set(SHOP, [])
  fake.waitingIssues.set(DOTFILES, [])
  await checkWaiting(deps(sql, fake), NOW)
  return { fake, open }
}

const answerNow = (sql: postgres.Sql) =>
  sql`UPDATE asks SET answer = 'B', answered_at = ${NOW}, closed_at = ${NOW}`

/** Every ask of SHOP, oldest first, as the episode tests compare them. */
const episodes = (sql: postgres.Sql) =>
  sql`SELECT source, context, closed_at IS NULL AS open FROM asks ORDER BY id`.then((rows) =>
    rows.map(({ source, context, open }) => ({
      source,
      asksNew: context.includes(`Ship the new one?`),
      open,
    }))
  )

const BASE = `github:question:${url(SHOP, `issues`, 2)}`
const FIRST = { source: BASE, asksNew: false, open: false }
const SECOND = { source: `${BASE}@2026-11-12T05:05:00.000Z`, asksNew: true, open: true }

/** Reads SHOP again, `step` reads after {@link NOW}. */
const readAt = (sql: postgres.Sql, fake: FakeGh, step: number) =>
  checkWaiting(deps(sql, fake), later(step * WAITING_EVERY_MS))

/** Labels issue 2 again at {@link RELABELLED} with a new question in its body. */
function relabel(fake: FakeGh, open: object) {
  fake.waitingIssues.set(SHOP, [{ ...open, body: ASKED_BODY }])
  fake.labeled.set(`${SHOP}#2`, [[RELABELLED]])
}

Deno.test(`an answered question labelled again opens a new ask with the new context`, async () => {
  await withSchema(async (sql) => {
    const { fake, open } = await answeredQuestion(sql)
    await answerNow(sql)
    fake.waitingIssues.set(SHOP, [])
    await readAt(sql, fake, 1)
    relabel(fake, open)
    expect((await readAt(sql, fake, 2)).opened).toBe(1)
    expect(await episodes(sql)).toEqual([FIRST, SECOND])
    const xmin = () => sql`SELECT xmin FROM asks ORDER BY id`
    const before = await xmin()
    expect((await readAt(sql, fake, 3)).opened).toBe(0)
    expect(await xmin()).toEqual(before)
  })
})

Deno.test(`retrying a failed label removal leaves a renewed question open until its own answer`, async () => {
  await withSchema(async (sql) => {
    const { fake, open } = await answeredQuestion(sql)
    const ref = `${SHOP}#2`
    const labelled = fake.view(sampleIssue(2, [`needs-decision`]), SHOP)
    fake.views.set(ref, labelled)
    const answer = (at: Date) =>
      sql`INSERT INTO ask_answers (id, ask_id, kind, option_index, option_label, answered_by, answered_at)
        SELECT ${uuidV7()}, id, 'answer', 0, 'Keep it', 1, ${at} FROM asks WHERE closed_at IS NULL`
    const store = sqlCommentStore(sql)
    const pass = () => postAnswers(store, ghCli(fake.exec), () => Promise.resolve(true))
    await answer(NOW)
    fake.refused.add(`label ${ref}`)
    expect(await pass()).toEqual([expect.stringContaining(`could not remove needs-decision`)])
    fake.refused.clear()
    fake.waitingIssues.set(SHOP, [])
    await readAt(sql, fake, 1)
    relabel(fake, open)
    await readAt(sql, fake, 2)
    expect(await episodes(sql)).toEqual([FIRST, SECOND])
    expect(await pass()).toEqual([])
    const view = fake.views.get(ref)!
    expect(view.labels).toEqual(labelled.labels)
    expect(view.comments).toHaveLength(1)
    expect(await store.pendingLabels()).toEqual([])
    await readAt(sql, fake, 3)
    expect(await episodes(sql)).toEqual([FIRST, SECOND])
    await answer(new Date(RELABELLED))
    expect(await pass()).toEqual([])
    expect(fake.views.get(ref)!.labels).toEqual([])
    expect(fake.views.get(ref)!.comments).toHaveLength(2)
  })
})

Deno.test(`a label taken off and put back between two reads asks again`, async () => {
  await withSchema(async (sql) => {
    const { fake, open } = await answeredQuestion(sql)
    await answerNow(sql)
    relabel(fake, open)
    await readAt(sql, fake, 1)
    expect(await episodes(sql)).toEqual([FIRST, SECOND])
  })
})

Deno.test(`an answered question whose label stayed on is not asked twice`, async () => {
  await withSchema(async (sql) => {
    const { fake } = await answeredQuestion(sql)
    await answerNow(sql)
    fake.labeled.set(`${SHOP}#2`, [[OPENED]])
    await readAt(sql, fake, 1)
    expect((await episodes(sql)).map((ask) => ask.source)).toEqual([BASE])
  })
})

for (const undoneAt of [null, NOW]) {
  Deno.test(`${undoneAt ? `an undone` : `a`} Mark done and a new label ask ${undoneAt ? `no` : `a`} new question`, async () => {
    await withSchema(async (sql) => {
      const { fake, open } = await answeredQuestion(sql)
      const [ask] = await sql`SELECT id FROM asks`
      await sql`INSERT INTO ask_answers (id, ask_id, kind, answered_by, answered_at, undone_at)
        VALUES (${uuidV7()}, ${ask.id}, 'done', 1, ${NOW}, ${undoneAt})`
      relabel(fake, open)
      await readAt(sql, fake, 1)
      expect((await episodes(sql)).map((row) => row.source)).toEqual(
        undoneAt ? [BASE] : [BASE, SECOND.source],
      )
    })
  })
}

Deno.test(`an answered manual step labelled again is asked again`, async () => {
  await withSchema(async (sql) => {
    const { fake, open } = await answeredQuestion(sql, `manual`)
    await answerNow(sql)
    relabel(fake, open)
    await readAt(sql, fake, 1)
    expect((await episodes(sql)).map((row) => row.open)).toEqual([false, true])
    expect(fake.calls.at(-1)?.at(-1)).toContain(`.label.name == "manual"`)
  })
})

Deno.test(`a failed label time read keeps the repository's old state`, async () => {
  await withSchema(async (sql) => {
    const { fake, open } = await answeredQuestion(sql)
    await answerNow(sql)
    relabel(fake, open)
    fake.failing.add(`${SHOP}#2`)
    const outcome = await readAt(sql, fake, 1)
    expect(outcome.errors).toEqual([expect.stringContaining(`could not read ${SHOP}`)])
    expect(await episodes(sql)).toEqual([FIRST])
  })
})

Deno.test(`a third refusal with the same finding after the answer asks again`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    const fake = github()
    const refusal = (createdAt: string) => ({
      author: { login: `acme` },
      body: `<!-- agent -->\nReviewer gate failed: Lost edits`,
      createdAt,
    })
    const two = [refusal(UPDATED), refusal(GATE_AT)]
    fake.waitingPulls.set(SHOP, [ghPull(SHOP, 10, { comments: two })])
    fake.waitingIssues.set(SHOP, [])
    await checkWaiting(deps(sql, fake), NOW)
    await sql`UPDATE asks SET answer = 'Rebase', answered_at = ${NOW}, closed_at = ${NOW}
      WHERE kind = 'gate-failed'`
    const three = [...two, refusal(RELABELLED)]
    fake.waitingPulls.set(SHOP, [ghPull(SHOP, 10, { comments: three })])
    await readAt(sql, fake, 1)
    expect(
      await sql`SELECT source, closed_at IS NULL AS open FROM asks WHERE kind = 'gate-failed'
        ORDER BY id`,
    ).toEqual([
      { source: `github:gate-failed:${url(SHOP, `pull`, 10)}`, open: false },
      {
        source: `github:gate-failed:${url(SHOP, `pull`, 10)}@${RELABELLED}`,
        open: true,
      },
    ])
  })
})

Deno.test(`#3271 an approval check opens one request per head, which closes once it is green`, async () => {
  await withSchema(async (sql) => {
    await project(sql, SHOP)
    await sql`UPDATE queue_projects SET approval_checks = ARRAY['change-approval']
      WHERE project = 'shop'`
    const fake = github()
    const read = async (step: number, head: string, conclusion: string) => {
      fake.waitingPulls.set(SHOP, [ghPull(SHOP, 14, {
        headRefOid: head,
        mergeable: `MERGEABLE`,
        comments: [{
          author: { login: `acme` },
          body: `<!-- agent -->\n<!-- gate-passed ${head} -->`,
          createdAt: GATE_AT,
        }],
        statusCheckRollup: [{ name: `ci`, conclusion: `SUCCESS` }, {
          name: `change-approval`,
          conclusion,
        }],
      })])
      await checkWaiting(deps(sql, fake), later(step * WAITING_EVERY_MS))
      return (await sql<{ head: string; open: boolean }[]>`
        SELECT substring(question FROM 'acme/shop#14 at ([0-9a-f]+)') AS head,
          closed_at IS NULL AS open
        FROM asks WHERE url = ${url(SHOP, `pull`, 14)} ORDER BY id`).map((row) => ({ ...row }))
    }
    const [first, second] = [`a`.repeat(40), `b`.repeat(40)]
    const one = { head: `aaaaaaa`, open: true }
    expect(await read(0, first, `FAILURE`)).toEqual([one])
    expect(await read(1, first, `FAILURE`)).toEqual([one])
    const closed = { ...one, open: false }
    expect(await read(2, second, `FAILURE`)).toEqual([closed, { head: `bbbbbbb`, open: true }])
    expect(await read(3, second, `SUCCESS`)).toEqual([closed, { head: `bbbbbbb`, open: false }])
  })
})
