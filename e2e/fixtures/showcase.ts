/**
 * The staged operator and lead runs that the website's pictures show: the screenshots
 * (`apps/mpa/screenshots/capture.ts`) and the demo video (`media/demo/recipe/record.ts`). Both run
 * on a stack of their own (`deno task e2e:local` with `E2E_COMMAND`), never against real data.
 *
 * One operator, `operator@example.com`, signs up through the real sign-up path with a password
 * made per run, and becomes the operator (role 2). The runs are made up, on five public projects,
 * and go in through the development route `/api/test/engine-run`.
 */
import type { APIRequestContext, Page } from "playwright"
import { signIn } from "./app.ts"
import { signUpWithCode } from "./sign-up.ts"

export const OPERATOR_EMAIL = `operator@example.com`
/** Made per run and never written anywhere. */
const PASSWORD = `Sd-${crypto.getRandomValues(new Uint32Array(4)).join(``)}`
const OPERATOR_ROLE = 2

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
}

/** The run still going, whose activity line the demo video changes. */
export const RUNNING_ISSUE = `spy4x/ringmaster#164`
/** The finished run with a report and a pull request, whose page both show. */
export const REPORTED_ISSUE = `spy4x/pursekin#88`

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
    activity: `Encoding the dark dashboard shot at three widths.`,
  },
  {
    ...finished(`pursekin`, 88, `Import bank statements from CSV`, `done`, 4.85, 140, 52),
    summary:
      `Added a CSV import on the Transactions page. It reads the date, amount and description ` +
      `columns of the five banks in the issue, shows a preview, and skips rows already imported. ` +
      `Tests cover each bank's sample file. The PR merged after one review round.`,
    prs: [`https://github.com/spy4x/pursekin/pull/89`],
  },
  finished(`seed`, 412, `Offline search across notes`, `done`, 3.2, 300, 41),
  {
    ...finished(`ts-libs`, 97, `Retry with backoff in the HTTP client`, `done`, 0.95, 420, 18),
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
  finished(`pursekin`, 91, `Budgets per category`, `parked`, 2.75, 900, 35),
  finished(`seed`, 415, `Sign in with a passkey`, `done`, 5.1, 1500, 64),
  finished(`pursekin`, 93, `Recurring transactions`, `blocked`, 1.8, 2000, 22),
  finished(`ringmaster`, 160, `Lessons on the run page`, `done`, 3.95, 2900, 47),
  finished(`ts-libs`, 99, `Typed environment loader`, `done`, 1.1, 4300, 15),
  finished(`pursekin`, 95, `Split a transaction`, `done`, 3.6, 5200, 44),
  finished(`seed`, 418, `Export users as CSV in the admin panel`, `done`, 2.4, 5800, 33),
  finished(`preact-components`, 214, `Tooltips on the icon rail`, `done`, 0.8, 7000, 12),
  finished(`pursekin`, 97, `Currency rates at the transaction date`, `failed`, 2.9, 8600, 38),
]

/** A finished run of `spy4x/<project>#<number>`, costing `usd`. */
function finished(
  project: string,
  number: number,
  title: string,
  status: string,
  usd: number,
  startedMinutesAgo: number,
  minutes: number,
): ShowcaseRun {
  return {
    project,
    issue: `spy4x/${project}#${number}`,
    title,
    status,
    costMicros: Math.round(usd * 1_000_000),
    startedMinutesAgo,
    minutes,
  }
}

/** Throws with the response body unless the response is a 2xx. */
export async function expectOk(
  what: string,
  response: { ok(): boolean; status(): number; text(): Promise<string> },
): Promise<void> {
  if (!response.ok()) throw new Error(`${what}: ${response.status()} ${await response.text()}`)
}

/**
 * Signs the operator up on the stack at `app`, makes them the operator and adds the runs, oldest
 * first as the mirror would. Answers each run's id by its issue.
 */
export async function stageShowcase(
  api: APIRequestContext,
  app: string,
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
  await expectOk(
    `set-role`,
    await api.post(`${app}/api/test/set-role`, {
      data: { login: OPERATOR_EMAIL, role: OPERATOR_ROLE },
    }),
  )
  const ids = new Map<string, string>()
  for (const [i, run] of [...SHOWCASE_RUNS].reverse().entries()) {
    const response = await api.post(`${app}/api/test/engine-run`, {
      data: { name: `lead-${i + 1}`, ...run },
    })
    await expectOk(`run ${run.issue}`, response)
    ids.set(run.issue, (await response.json() as { id: string }).id)
  }
  return ids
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

/** Signs the operator in through the form, in `page`, whose context has the stack's `baseURL`. */
export async function signInOperator(page: Page): Promise<void> {
  await signIn(page, OPERATOR_EMAIL, PASSWORD)
}
