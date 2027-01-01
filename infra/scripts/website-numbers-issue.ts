/**
 * `deno task website:numbers-issue`: opens this week's issue in spy4x/issuemill asking a lead to
 * refresh the website's numbers (docs/website-numbers.md), or, when one is open, updates its title
 * and body; never a second one. The issue is found by {@link MARKER} in its body, not by its title.
 * It carries `p2-high` and `documentation` and goes in the open milestone due first, so the engine's
 * planner takes it (`buildPlan` in libs/server/engine-queue/plan.ts). Bodies reach `gh` through
 * `--body-file`, a private temporary file removed after the call. Every `gh` call goes through an
 * injected {@link Exec}. Prints one JSON line, `{ success, output, error }`.
 *
 * @module
 */
import { type } from "arktype"
import { exitProcess, processEnv } from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { byDue, type Exec, GH_TIMEOUT_MS, Milestone } from "../../libs/server/engine-queue/+lib.ts"
import {
  issueHeader,
  ORIGIN_LABEL_LOOKS,
  originLabel,
} from "../../libs/server/engine-queue/issue-origin.ts"
import { install, issuemillRepo } from "../../libs/server/engine-settings/+lib.ts"
import { tmpParent } from "./engine-experiment.ts"
import { REPO } from "../../libs/domain/engine/machine-names.ts"

/** The `website:numbers-issue` task's permissions; its test holds the task to them. */
export const PERMISSIONS = [`--no-prompt`, `-E`, `-W`, `--allow-run=gh`] as const

/** The repository the issue goes in. */
export { REPO }

/** The hidden line that marks the refresh issue; the body starts after `<!-- agent -->`. */
export const MARKER = `<!-- website-numbers-refresh -->`

/** The labels the issue carries: a priority the planner takes, and the kind of work. */
export const LABELS = [`p2-high`, `documentation`] as const
const ORIGIN_LABEL = originLabel(`website`)

/** An open issue as `gh issue list --json number,body,author,createdAt` gives it. */
const ListedIssue = type({
  number: `number.integer > 0`,
  body: `string`,
  author: { login: `string` },
  createdAt: `string`,
})
type ListedIssue = typeof ListedIssue.infer

/** The Monday of the week `now` falls in, `YYYY-MM-DD`, in `timeZone`. */
export function mondayOf(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat(`en-CA`, {
    timeZone,
    year: `numeric`,
    month: `2-digit`,
    day: `2-digit`,
  }).format(now)
  const day = new Date(`${parts}T00:00:00Z`)
  const back = (day.getUTCDay() + 6) % 7
  return new Date(day.getTime() - back * 86_400_000).toISOString().slice(0, 10)
}

/** The issue's title for the week of `monday`. */
export function issueTitle(monday: string): string {
  return `Refresh the website's numbers, week of ${monday}`
}

/** The issue's body for the week of `monday`, in the "Issues and reports" shape. */
export function issueBody(monday: string, previous?: string): string {
  const header = previous === undefined
    ? issueHeader(`website`)
    : previous.match(/^<!-- agent -->\r?\n<!-- issue-origin [^\r\n]+ -->(?=\r?\n|$)/)?.[0] ??
      `<!-- agent -->`
  return [
    header,
    MARKER,
    `Asked for by the owner, 2026-12-01:`,
    ``,
    `> I'm okay to share such numbers, but [Issuemill] have been running for not so long, and I ` +
    `think this number will change over time as we are maturing it. So I want instructions to be ` +
    `in place in these documents for GitHub file issues to be filled to update these numbers ` +
    `every week on the website.`,
    ``,
    `## In short`,
    ``,
    `The public website shows Issuemill's real numbers from \`apps/mpa/numbers.json\`: runs, ` +
    `projects, merged pull requests and their cost. This is the refresh for the week of ` +
    `${monday}. A timer opens or updates this issue every Monday.`,
    ``,
    `## Why it matters`,
    ``,
    `Nobody can sign up, so these numbers are the proof the site gives. Stale numbers undersell ` +
    `the product and show dates that look abandoned.`,
    ``,
    `## What I suggest`,
    ``,
    `1. In a fresh worktree of \`main\`, copy the age key from the main checkout: ` +
    `\`deno run --allow-read --allow-write --allow-run=git ` +
    `<dotfiles>/tools/env-key-copy.ts\`, where \`<dotfiles>\` is the folder of the dotfiles ` +
    `checkout.`,
    `2. Decrypt the env files: \`deno task env:decrypt\`.`,
    `3. Run \`DB_HOST=127.0.0.1 DB_PORT=5442 deno task website:numbers\`. It reads the owner's ` +
    `Postgres over a read-only connection and rewrites \`apps/mpa/numbers.json\`.`,
    `4. Check the diff: the dates moved forward, no number dropped or fell without a reason you ` +
    `can name, and the file holds counts and dates only, no project, repository or issue name.`,
    `5. Run \`deno task check\`, then open a pull request with the diff of \`numbers.json\` that ` +
    `closes this issue.`,
    ``,
    `How each number is defined: ` +
    `[docs/website-numbers.md](https://github.com/${issuemillRepo()}/blob/main/docs/website-numbers.md).`,
    ``,
    `## Done when`,
    ``,
    `- [ ] \`apps/mpa/numbers.json\` covers runs up to this week, its \`to\` date later than before.`,
    `- [ ] The file holds no name, only counts and dates.`,
    `- [ ] \`deno task check\` is green and the pull request closes this issue.`,
    ``,
  ].join(`\n`)
}

/** The task's result line. */
export interface Result {
  success: boolean
  output?: { action: `created` | `edited`; issue: string; warning?: string }
  error?: string
}

/** What {@link main} needs: `gh`, a private temporary file for the body, and the time. */
export interface IssueDeps {
  exec: Exec
  writeTemp(text: string): Promise<string>
  remove(path: string): Promise<void>
  now(): Date
}

/** Runs `gh args`, throwing with the command's first words and `gh`'s error when it fails. */
async function gh(exec: Exec, args: string[]): Promise<string> {
  const out = await exec([`gh`, ...args], { signal: AbortSignal.timeout(GH_TIMEOUT_MS) })
  if (!out.success) {
    throw new Error(`gh ${args.slice(0, 2).join(` `)} failed: ${out.stderr.trim().slice(0, 300)}`)
  }
  return out.stdout
}

/** Parses `text` as JSON and checks it against `shape`, naming `what` when either fails. */
function parsed<T>(text: string, shape: (data: unknown) => T | type.errors, what: string): T {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`${what} printed no JSON`)
  }
  const checked = shape(data)
  if (checked instanceof type.errors) throw new Error(`${what}: ${checked.summary.slice(0, 300)}`)
  return checked
}

/** The open refresh issues, oldest first: the owner's account and {@link MARKER} in the body. */
export async function openRefreshIssues(exec: Exec): Promise<ListedIssue[]> {
  const fields = `number,body,author,createdAt`
  const repo = issuemillRepo()
  const args = [`issue`, `list`, `-R`, repo, `--state`, `open`, `--limit`, `1000`, `--json`, fields]
  const issues = parsed(await gh(exec, args), ListedIssue.array(), `gh issue list`)
  return issues
    .filter((issue) => issue.author.login === install().owner && issue.body.includes(MARKER))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number)
}

/** The title of the open milestone due first, undated last, or `undefined` when none is open. */
export async function dueMilestone(exec: Exec): Promise<string | undefined> {
  const text = await gh(exec, [
    `api`,
    `repos/${issuemillRepo()}/milestones?state=open&per_page=100`,
  ])
  return byDue(parsed(text, Milestone.array(), `gh api milestones`))[0]?.title
}

/** Best-effort: ensures {@link ORIGIN_LABEL} exists in `repo`. */
async function ensureOriginLabel(exec: Exec, repo: string): Promise<void> {
  try {
    await exec(
      [`gh`, `label`, `create`, ORIGIN_LABEL, `-R`, repo, ...ORIGIN_LABEL_LOOKS[ORIGIN_LABEL]],
      { signal: AbortSignal.timeout(GH_TIMEOUT_MS) },
    )
  } catch {
    // Best-effort: an existing or refused label never blocks creating or editing the issue.
  }
}

/** Runs `gh` with the origin label; retries with `LABELS` only when GitHub refuses a label. */
async function ghWithLabels(
  exec: Exec,
  args: string[],
  flag: `--label` | `--add-label`,
  tail: string[],
): Promise<string> {
  const withOrigin = [...LABELS, ORIGIN_LABEL].flatMap((label) => [flag, label])
  try {
    return await gh(exec, [...args, ...withOrigin, ...tail])
  } catch (error) {
    if (!/label/i.test(error instanceof Error ? error.message : String(error))) throw error
    const fallback = LABELS.flatMap((label) => [flag, label])
    return await gh(exec, [...args, ...fallback, ...tail])
  }
}

/** Opens this week's refresh issue, or updates the oldest open one; see the module's comment. */
export async function main(deps: IssueDeps): Promise<Result> {
  try {
    const monday = mondayOf(deps.now(), install().timeZone)
    const [open, milestone] = await Promise.all([
      openRefreshIssues(deps.exec),
      dueMilestone(deps.exec),
    ])
    const path = await deps.writeTemp(issueBody(monday, open[0]?.body))
    try {
      const title = issueTitle(monday)
      const repo = issuemillRepo()
      const inMilestone = milestone === undefined ? [] : [`--milestone`, milestone]
      await ensureOriginLabel(deps.exec, repo)
      if (open.length === 0) {
        const args = [`issue`, `create`, `-R`, repo, `--title`, title, `--body-file`, path]
        const url = (await ghWithLabels(deps.exec, args, `--label`, inMilestone)).trim()
        return { success: true, output: { action: `created`, issue: url } }
      }
      const [oldest] = open
      const edit = [`issue`, `edit`, String(oldest.number), `-R`, repo, `--title`, title]
      await ghWithLabels(deps.exec, [...edit, `--body-file`, path], `--add-label`, inMilestone)
      const issue = `${repo}#${oldest.number}`
      if (open.length === 1) return { success: true, output: { action: `edited`, issue } }
      const others = open.slice(1).map((other) => `#${other.number}`).join(`, `)
      const warning = `${open.length} refresh issues are open; edited the oldest, close ${others}`
      return { success: true, output: { action: `edited`, issue, warning } }
    } finally {
      await deps.remove(path)
    }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

if (import.meta.main) {
  const fs = runtimeFileSystem
  const result = await main({
    exec: (argv, { signal }) => runCommand(argv, { signal }),
    async writeTemp(text) {
      const path = `${await fs.makeTempDir!(tmpParent(processEnv))}/body.md`
      await fs.writeText(path, text, { mode: 0o600 })
      return path
    },
    remove: (path) => fs.removeTree!(path.slice(0, path.lastIndexOf(`/`))),
    now: () => new Date(),
  })
  console.log(JSON.stringify(result))
  exitProcess(result.success ? 0 : 1)
}
