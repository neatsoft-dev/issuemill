/**
 * The staged operator, projects and lead runs that the website's pictures show: the screenshots
 * (`apps/mpa/screenshots/capture.ts`), the loops (`apps/mpa/screenshots/loops.ts`) and the demo
 * video (`media/demo/recipe/record.ts`). They run on a stack of their own (`deno task e2e:local`
 * with `E2E_COMMAND`), never against real data.
 *
 * One operator, `operator@example.com`, signs up through the real sign-up path with a password
 * made per run, and becomes an administrator, as the owner is. The runs, asks, digest and usage
 * readings are made up, on five public projects, and go in through the development routes
 * (`apps/api/routes/dev.ts`); the projects, their accounts, lead limits, priorities and the group's
 * daily limit go in through the operations the panel itself calls ({@link configureShowcase}).
 */
import type { APIRequestContext, Page } from "playwright"
import { processEnv } from "@spy4x/platform/server/process"
import { callOperation, signIn } from "./app.ts"
import { signUpWithCode } from "./sign-up.ts"

export const OPERATOR_EMAIL = `operator@example.com`
/** Made per run and never written anywhere. */
const PASSWORD = `Sd-${crypto.getRandomValues(new Uint32Array(4)).join(``)}`
/** An administrator, who may change the engine's settings, as the owner is. */
const OPERATOR_ROLE = 4

/**
 * The engine's zone, which "today" on Now, Limits and Spend counts in: the stack's
 * `ENGINE_TIME_ZONE`, UTC when empty, as the API reads it.
 */
const ENGINE_TIME_ZONE = processEnv.get(`ENGINE_TIME_ZONE`)?.trim() || `UTC`

/** One lead run, as `POST /api/test/engine-run` takes it (apps/api/routes/dev.ts). */
export interface ShowcaseRun {
  project: string
  issue: string
  title: string
  status: string
  costMicros: number
  startedMinutesAgo: number
  minutes: number
  model?: string
  activity?: string
  summary?: string
  prs?: string[]
  blockedBy?: { issue: string; title?: string }[]
  /** Progress notes for the run's timeline, oldest first (`POST /api/test/engine-run/notes`). */
  notes?: string[]
}

/** One ask on Now's "Needs you", as `POST /api/test/engine-ask` takes it, tied to a run's issue. */
export interface ShowcaseAsk {
  project: string
  /** The issue of the run that asked; the ask carries that run's id. */
  issue: string
  kind: `question` | `decision` | `manual`
  question: string
  context: string
  options?: { label: string; detail: string }[]
  minutesAgo: number
}

/** The run still going, whose activity line the demo video changes. */
export const RUNNING_ISSUE = `acme/ringmaster#164`
/** The finished run with a report, the reviewer's verdict and a merged pull request. */
export const REPORTED_ISSUE = `acme/shop#88`
/** The parked run whose question the phone answers on Now. */
export const PARKED_ISSUE = `acme/shop#91`
/** The parked run's question, as Now's answer panel shows it. */
export const PARKED_QUESTION = `Should money left in a budget roll over to the next month?`
/** The answer the pictures type into the answer panel. */
export const PARKED_ANSWER =
  `Yes, roll it over, but cap it at one month's budget. Show the carried amount on its own line.`

/** The Claude accounts of the operator's group, with the projects that run on each. */
export const SHOWCASE_ACCOUNTS = [
  {
    name: `main`,
    projects: [`shop`, `ringmaster`, `seed`],
    session: 34,
    weekly: 46,
    resets: 70,
  },
  { name: `oss`, projects: [`ts-libs`, `preact-components`], session: 8, weekly: 21, resets: 110 },
] as const

/**
 * The operator's own account, the one Limits always lists: signed in and in the group, with a
 * light reading, so it shows no sign-in error.
 */
const PERSONAL_ACCOUNT = { name: `personal`, session: 3, weekly: 9, resets: 140 }

/**
 * The group's daily limit in whole dollars, which Now's "today" reads against. Spend's chart runs
 * from $0 to 1.2 × this: $60 at $50, a round tick, so no axis label lands on the chart's title.
 */
export const SHOWCASE_DAILY_LIMIT_USD = 50

/** Each project's queued issues and its spend over the last 7 days, as Projects lists them. */
const PROJECT_WEEK: Record<string, { queued: number; spend7Micros: number }> = {
  shop: { queued: 4, spend7Micros: 74_200_000 },
  ringmaster: { queued: 2, spend7Micros: 58_600_000 },
  seed: { queued: 3, spend7Micros: 45_900_000 },
  "ts-libs": { queued: 1, spend7Micros: 13_400_000 },
  "preact-components": { queued: 2, spend7Micros: 10_100_000 },
}

/** The order Priorities shows, first first, with each project's weight and today's focus. */
export const SHOWCASE_PRIORITIES = {
  order: [`shop`, `ringmaster`, `seed`, `ts-libs`, `preact-components`],
  weights: { shop: 5, ringmaster: 3, seed: 2, "ts-libs": 1, "preact-components": 1 },
  focus: [`shop`],
  mode: `share`,
  waitHours: 6,
}

/** How many of each project's runs may go at once, as Limits shows it. */
const LEAD_LIMITS: Record<string, number> = {
  shop: 2,
  ringmaster: 1,
  seed: 1,
  "ts-libs": 1,
  "preact-components": 1,
}

/** The runs the screens show, newest first: the five public projects of the last week. */
export const SHOWCASE_RUNS: ShowcaseRun[] = [
  {
    project: `ringmaster`,
    issue: RUNNING_ISSUE,
    title: `Product screenshots for the site`,
    status: `running`,
    costMicros: 2_140_000,
    startedMinutesAgo: 18,
    minutes: 0,
    activity: `Encoding the dark Now screenshot at three widths.`,
  },
  {
    project: `seed`,
    issue: `spy4x/seed#421`,
    title: `Passkey sign-in on the admin host`,
    status: `running`,
    costMicros: 1_610_000,
    startedMinutesAgo: 41,
    minutes: 0,
    activity: `Waiting for the reviewer's verdict on PR #422.`,
  },
  {
    ...finished(`shop`, 88, `Import bank statements from CSV`, `done`, 4.85, 140, 52),
    summary: `Added a CSV import on the Transactions page. It reads the date, amount and ` +
      `description columns of the five banks in the issue, shows a preview, and skips rows ` +
      `already imported. Tests cover each bank's sample file. The PR merged after one review ` +
      `round.`,
    prs: [`https://github.com/acme/shop/pull/89`],
    notes: [
      `Read the issue and the five sample statements.`,
      `Opened PR #89: CSV import with a preview on the Transactions page.`,
      `Reviewer: changes requested. A file uploaded twice imports its rows twice.`,
      `Fixed: rows already imported are skipped by date, amount and description.`,
      `Reviewer: approved, no findings left.`,
      `CI green on the head commit. Merged PR #89.`,
    ],
  },
  finished(`seed`, 412, `Offline search across notes`, `done`, 3.2, 300, 41, 413),
  {
    ...finished(`ts-libs`, 97, `Retry with backoff in the HTTP client`, `done`, 0.95, 420, 18, 98),
    model: `sonnet`,
  },
  finished(
    `preact-components`,
    210,
    `Keyboard support for the date picker`,
    `timeout`,
    6.4,
    610,
    90,
  ),
  finished(`shop`, 91, `Budgets per category`, `parked`, 2.75, 900, 35),
  finished(`seed`, 415, `Sign in with a passkey`, `done`, 5.1, 1500, 64, 416),
  {
    ...finished(`shop`, 93, `Recurring transactions`, `blocked`, 1.8, 2000, 22),
    blockedBy: [{ issue: PARKED_ISSUE, title: `Budgets per category` }],
  },
  finished(`ringmaster`, 160, `Lessons on the run page`, `done`, 3.95, 2900, 47, 161),
  finished(`ts-libs`, 99, `Typed environment loader`, `done`, 1.1, 4300, 15, 100),
  finished(`shop`, 95, `Split a transaction`, `done`, 3.6, 5200, 44, 96),
  finished(`seed`, 418, `Export users as CSV in the admin panel`, `done`, 2.4, 5800, 33, 419),
  finished(`preact-components`, 214, `Tooltips on the icon rail`, `done`, 0.8, 7000, 12, 215),
  finished(`shop`, 97, `Currency rates at the transaction date`, `failed`, 2.9, 8600, 38),
  finished(`ringmaster`, 158, `Weekly pace bar on Limits`, `done`, 4.4, 9300, 55, 159),
]

/** The asks under "Needs you", oldest first: the parked run's question and one decision. */
export const SHOWCASE_ASKS: ShowcaseAsk[] = [
  {
    project: `shop`,
    issue: PARKED_ISSUE,
    kind: `question`,
    question: PARKED_QUESTION,
    context: `The issue asks for monthly budgets per category but does not say what happens to ` +
      `money left at the end of the month. I parked the run rather than guess.`,
    minutesAgo: 880,
  },
  {
    project: `preact-components`,
    issue: `spy4x/preact-components#210`,
    kind: `decision`,
    question: `Ship keyboard support for the date picker as version 3?`,
    context: `Arrow keys need onChange to fire per day, which breaks two apps that read it ` +
      `once per pick.`,
    options: [
      { label: `Release 3.0`, detail: `One breaking change, with a migration note.` },
      { label: `Keep 2.x`, detail: `Add the keys behind a new prop; no app changes.` },
    ],
    minutesAgo: 560,
  },
]

/** The morning digest the digest page shows: what merged, what waits, what the retro changed. */
export const SHOWCASE_DIGEST = {
  summary: `Merged 4 issues overnight for $12.10. Two things wait on you.`,
  done: 4,
  text: [
    `Merged overnight`,
    `- shop#88 Import bank statements from CSV: https://github.com/acme/shop/pull/89`,
    `- seed#412 Offline search across notes: https://github.com/spy4x/seed/pull/413`,
    `- ts-libs#97 Retry with backoff in the HTTP client: https://github.com/spy4x/ts-libs/pull/98`,
    `- seed#415 Sign in with a passkey: https://github.com/spy4x/seed/pull/416`,
    ``,
    `Waits for you`,
    `- shop#91 Budgets per category: should unspent money roll over? The run is parked.`,
    `- preact-components#210: release keyboard support as 3.0, or keep 2.x?`,
    ``,
    `What the retro changed`,
    `- The reviewer now runs the browser tests of a changed page before it approves.`,
    `- Runs on preact-components stop at 60 minutes instead of 90: two timed out on one flaky test.`,
  ].join(`\n`),
}

/** A finished run of `acme/<project>#<number>`, costing `usd`, merged as PR `pr` when given. */
function finished(
  project: string,
  number: number,
  title: string,
  status: string,
  usd: number,
  startedMinutesAgo: number,
  minutes: number,
  pr?: number,
): ShowcaseRun {
  return {
    project,
    issue: `acme/${project}#${number}`,
    title,
    status,
    costMicros: Math.round(usd * 1_000_000),
    startedMinutesAgo,
    minutes,
    ...(pr ? { prs: [`https://github.com/acme/${project}/pull/${pr}`] } : {}),
  }
}

/** Minutes since midnight of the engine's day at `now`. */
export function minutesIntoEngineDay(now: Date): number {
  const parts = new Intl.DateTimeFormat(`en-GB`, {
    timeZone: ENGINE_TIME_ZONE,
    hour: `numeric`,
    minute: `numeric`,
    hourCycle: `h23`,
  }).formatToParts(now)
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return part(`hour`) * 60 + part(`minute`)
}

/**
 * `run` placed against the engine's day at `now`: a run of the last 24 hours starts today however
 * early in the engine's day the pictures are taken, so "today" on Now always holds the same runs.
 * A run that fits in the first half of the time since midnight keeps its age; an older one is
 * squeezed into the second half. Their order stays; a run never lasts longer than it has been
 * going, so a picture taken just after midnight shows short runs.
 */
export function placeRun(run: ShowcaseRun, now: Date): ShowcaseRun {
  if (run.startedMinutesAgo >= 1440) return run
  const room = Math.max(minutesIntoEngineDay(now) - 1, 2)
  const half = room / 2
  if (run.startedMinutesAgo <= half) return run
  const startedMinutesAgo = Math.round(
    half + (run.startedMinutesAgo - half) * half / (1440 - half),
  )
  return { ...run, startedMinutesAgo, minutes: Math.min(run.minutes, startedMinutesAgo) }
}

/** What today's runs cost in micros: those of the last day, which {@link placeRun} puts there. */
export function todayMicros(): number {
  return SHOWCASE_RUNS.filter((run) => run.startedMinutesAgo < 1440)
    .reduce((sum, run) => sum + run.costMicros, 0)
}

/** `YYYY-MM-DD` of `date` in the engine's zone. */
function engineDay(date: Date): string {
  return new Intl.DateTimeFormat(`en-CA`, { timeZone: ENGINE_TIME_ZONE }).format(date)
}

/** The spend per project over the month, most first, with its sessions. */
const SPEND_BY_PROJECT = [
  { project: `shop`, micros: 212_400_000, sessions: 96 },
  { project: `ringmaster`, micros: 168_900_000, sessions: 81 },
  { project: `seed`, micros: 131_300_000, sessions: 64 },
  { project: `ts-libs`, micros: 38_700_000, sessions: 27 },
  { project: `preact-components`, micros: 29_100_000, sessions: 22 },
]

/**
 * The Spend page's read for the days `from` to `to` (engine days, `YYYY-MM-DD`) at `now`. Spend
 * adds up imported Claude Code sessions (`v_sessions`), which no development route writes, so
 * the screenshots serve this read in place of the API's, as `e2e/spend.e2e.ts` does. Its today
 * and limit agree with the staged runs and the group's daily limit; each day's amounts are
 * made up but fixed, so a capture taken twice draws the same chart.
 */
export function showcaseSpend(from: string, to: string, now: Date) {
  const today = engineDay(now)
  const days: string[] = []
  for (const day = new Date(`${from}T12:00:00Z`);; day.setUTCDate(day.getUTCDate() + 1)) {
    const iso = day.toISOString().slice(0, 10)
    if (iso > to || iso > today) break
    days.push(iso)
  }
  // A fixed curve per day of the month: weekdays busier than weekends, no randomness.
  const usd = (iso: string, base: number, swing: number) => {
    const n = Number(iso.slice(8, 10))
    const weekend = [0, 6].includes(new Date(`${iso}T12:00:00Z`).getUTCDay())
    const amount = base + swing * Math.abs(Math.sin(n * 1.7))
    return Math.round((weekend ? amount * 0.45 : amount) * 100) * 10_000
  }
  // At most $36 + $8 + $4 a day: under the chart's $60 top.
  const headless = days.map((d) => d === today ? todayMicros() : usd(d, 20, 16))
  const subagent = days.map((d) => usd(d, 3, 5))
  const interactive = days.map((d) => usd(d, 1, 3))
  const week = showcaseWeek(now)
  return {
    now: now.toISOString(),
    range: { from, to },
    empty: false,
    todayMicros: todayMicros(),
    limitsUsd: SHOWCASE_DAILY_LIMIT_USD,
    held: [],
    lastImport: new Date(now.getTime() - 4 * 60_000).toISOString(),
    // Now's figures. Every staged run started within 30 days, so the 30 days hold them all.
    kpis: {
      merged7: week.merged,
      cost7Micros: week.costMicros,
      merged30: week.merged,
      cost30Micros: SHOWCASE_RUNS.reduce((sum, run) => sum + run.costMicros, 0),
      runsToday: SHOWCASE_RUNS.filter((run) => run.startedMinutesAgo < 1440).length,
      runningNow: SHOWCASE_RUNS.filter((run) => run.status === `running`).length,
      failed7: 1,
    },
    daily: { days, kinds: { headless, subagent, interactive } },
    byProject: SPEND_BY_PROJECT,
    slowSteps: [
      { tool: `Bash`, project: `preact-components`, run: `#210`, sec: 1840, failed: true },
      { tool: `Bash`, project: `seed`, run: `#412`, sec: 612, failed: false },
      { tool: `Agent`, project: `shop`, run: `#88`, sec: 488, failed: false },
    ],
    timeLost: [
      {
        label: `CI wait`,
        note: `Waited on CI checks before a merge.`,
        minutes: 214,
        tokens: null,
        micros: null,
      },
      {
        label: `Flaky test`,
        note: `The date picker's focus test failed twice, then passed.`,
        minutes: 38,
        tokens: 182_400,
        micros: 2_910_000,
      },
    ],
  }
}

/**
 * Now's "Merged per $100, 7 days" from the staged runs, so Spend shows the same: each run that is
 * not running leaves its queue item done (`POST /api/test/engine-run`), which `v_goal` counts as
 * merged today. The week's cost is that of the runs started in the last 7 engine days.
 */
function showcaseWeek(now: Date): { merged: number; costMicros: number } {
  const first = engineDay(new Date(now.getTime() - 6 * 86_400_000))
  return {
    merged: SHOWCASE_RUNS.filter((run) => run.status !== `running`).length,
    costMicros: SHOWCASE_RUNS.map((run) => placeRun(run, now))
      .filter((run) => engineDay(new Date(now.getTime() - run.startedMinutesAgo * 60_000)) >= first)
      .reduce((sum, run) => sum + run.costMicros, 0),
  }
}

/**
 * `list`, the Projects page's read, with each project's queued issues and week of spend:
 * `GET /api/engine/projects` counts queued items and reads imported sessions, which no
 * development route writes, so the screenshots fill them in here.
 */
export function showcaseProjects(list: { projects: { name: string }[] }) {
  return {
    ...list,
    projects: list.projects.map((row) => ({ ...row, ...PROJECT_WEEK[row.name] })),
  }
}

/** Throws with the response body unless the response is a 2xx. */
export async function expectOk(
  what: string,
  response: { ok(): boolean; status(): number; text(): Promise<string> },
): Promise<void> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`)
}

/** Posts `data` to the development route `path` and throws unless it answers 2xx. */
async function dev(api: APIRequestContext, app: string, path: string, data: unknown) {
  const response = await api.post(`${app}/api/test/${path}`, { data })
  await expectOk(path, response)
  return response
}

/**
 * Signs the operator up on the stack at `app`, makes them an administrator, and adds the runs,
 * oldest first as the mirror would, with their timeline notes; then the checkouts and accounts of
 * the five projects, the accounts' usage readings, the asks and the digest. Answers each run's id
 * by its issue, and the digest's id under `digest`.
 */
export async function stageShowcase(
  api: APIRequestContext,
  app: string,
  now = new Date(),
): Promise<Map<string, string>> {
  const headers = { origin: app, "sec-fetch-site": `same-origin` }
  await expectOk(
    `sign-up`,
    await signUpWithCode(api, `${app}/api/auth/password/sign-up`, {
      headers,
      data: { email: OPERATOR_EMAIL, password: PASSWORD },
    }),
  )
  await expectOk(`sign-out`, await api.post(`${app}/api/auth/sign-out`, { headers }))
  await dev(api, app, `set-role`, { login: OPERATOR_EMAIL, role: OPERATOR_ROLE })
  const ids = new Map<string, string>()
  for (const [i, shown] of [...SHOWCASE_RUNS].reverse().entries()) {
    const { notes, ...run } = placeRun(shown, now)
    const response = await dev(api, app, `engine-run`, { name: `lead-${i + 1}`, ...run })
    const id = (await response.json() as { id: string }).id
    ids.set(run.issue, id)
    if (notes) await dev(api, app, `engine-run/notes`, { id, notes })
  }
  for (const account of SHOWCASE_ACCOUNTS) {
    for (const name of account.projects) {
      await dev(api, app, `engine-checkout`, { name, account: account.name, login: OPERATOR_EMAIL })
    }
    await dev(api, app, `engine-usage`, {
      account: account.name,
      session: account.session,
      weekly: account.weekly,
      weeklyResetsInHours: account.resets,
    })
  }
  // A checkout seen with the personal account signs it in and puts it in the operator's group.
  await dev(api, app, `engine-checkout`, {
    name: SHOWCASE_ACCOUNTS[0].projects[0],
    account: PERSONAL_ACCOUNT.name,
    login: OPERATOR_EMAIL,
  })
  await dev(api, app, `engine-usage`, {
    account: PERSONAL_ACCOUNT.name,
    session: PERSONAL_ACCOUNT.session,
    weekly: PERSONAL_ACCOUNT.weekly,
    weeklyResetsInHours: PERSONAL_ACCOUNT.resets,
  })
  for (const { issue, ...ask } of SHOWCASE_ASKS) {
    await dev(api, app, `engine-ask`, { ...ask, issue, runId: ids.get(issue) })
  }
  await dev(api, app, `engine-digests/clear`, {})
  const digest = await dev(api, app, `engine-digest`, { ...SHOWCASE_DIGEST, hoursAgo: 1 })
  ids.set(`digest`, (await digest.json() as { id: string }).id)
  return ids
}

/** The projects read the way Limits and Priorities read it, for the values to expect. */
interface ProjectsRead {
  projects: { name: string; leadLimit: number }[]
  priorities?: typeof SHOWCASE_PRIORITIES
  groupLimits?: { id: string; limitUsd: number }[]
}

/**
 * Sets the engine up as the owner would in the panel, as the signed-in operator in `page`: adds
 * the five projects on their accounts, sets each lead limit, the priorities and the group's daily
 * limit. Call it after {@link stageShowcase} and {@link signInOperator}.
 */
export async function configureShowcase(page: Page, app: string): Promise<void> {
  const call = async (name: string, data: unknown) =>
    await expectOk(name, await callOperation(page, app, name, data))
  for (const account of SHOWCASE_ACCOUNTS) {
    for (const name of account.projects) {
      await call(`engine.project.add`, { name, account: account.name })
    }
  }
  const read = async () =>
    await (await page.request.get(`${app}/api/engine/projects`)).json() as ProjectsRead
  const before = await read()
  for (const project of before.projects) {
    const value = LEAD_LIMITS[project.name]
    if (value === undefined) continue
    await call(`engine.project.lead-limit`, {
      name: project.name,
      value,
      expected: project.leadLimit,
    })
  }
  if (before.priorities) {
    await call(`engine.priorities.set`, { value: SHOWCASE_PRIORITIES, expected: before.priorities })
  }
  const group = before.groupLimits?.[0]
  if (!group) throw new Error(`the operator's group has no daily limit row`)
  await call(`engine.group.limit`, {
    group: group.id,
    value: SHOWCASE_DAILY_LIMIT_USD,
    expected: group.limitUsd,
  })
}

/**
 * Deletes the operator and everything that would stop a new sign-up, through the development route
 * `/api/test/cleanup-user`. Runs stay: `e2e:local` throws its database away.
 */
export async function cleanupShowcase(api: APIRequestContext, app: string): Promise<void> {
  await expectOk(
    `cleanup`,
    await api.post(`${app}/api/test/cleanup-user`, { data: { login: OPERATOR_EMAIL } }),
  )
}

/**
 * Signs the operator in through the form, in `page`, whose context has the stack's `baseURL`.
 * First loads the sign-in page until it shows its form, for up to eight minutes: a cold dev server
 * on a busy machine compiles for minutes and drops connections meanwhile, which no picture should
 * fail on.
 */
export async function signInOperator(page: Page): Promise<void> {
  const deadline = Date.now() + 480_000
  for (;;) {
    try {
      await page.goto(`/sign-in`, { timeout: 120_000 })
      await page.locator(`[data-e2e=auth-form-login]`).waitFor({ timeout: 120_000 })
      break
    } catch (error) {
      if (Date.now() > deadline) throw error
      await page.waitForTimeout(5_000)
    }
  }
  await signIn(page, OPERATOR_EMAIL, PASSWORD)
}
