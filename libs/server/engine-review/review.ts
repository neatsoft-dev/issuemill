/**
 * `deno task engine:review`, the daily product review (docs/engine-review.md). The feature itself
 * comes from Seed: a product's `deno task signals` writes a scrubbed bundle of its signals, and its
 * `infra/agents/self-improve.md` tells an agent what to file. This is only its trigger: for each
 * project whose review is on, it runs that checkout's signals task itself, so no setting or token
 * reaches a run, then starts one read run in the checkout on the checkout's brief, unless a stop
 * holds. That run may open pages of the product's own site, when the checkout names its host
 * ({@link SITE_HOST_KEY}). Projects go oldest review first. A review that cannot start is sent to
 * the owner in one
 * notice. The run files and comments only in the product's own repository. One project's check
 * and start hold a lock, so two jobs at once start one review. `--dry-run <project>` does the same
 * with `claude` in the foreground and read-only tools, starting no run; it is the owner's own
 * command, so it checks no stop and its cost is not counted. Every machine access is a port, so
 * the tests start nothing.
 *
 * @module
 */
import type postgres from "postgres"
import { issueHeader, originLabel, REVIEW_AGENT } from "@server/engine-queue/issue-origin.ts"
import { RunMode } from "@domain/engine"
import { type } from "arktype"
import { delay } from "@std/async"
import { DEPLOY_MARKER_MAX_MS, guard, readOwnPause } from "@server/engine-queue/+lib.ts"
import { readProjectGroupHold } from "@server/engine-settings/groups.ts"
import { localDayBounds } from "@server/engine-overview/days.ts"
import { checkoutOf, ownerRepo } from "@server/engine-settings/install.ts"
import {
  fetchHooks,
  INSTALL_DIR,
  type Outcome,
  READ_RUN_REFUSED,
  runProject,
  RunStatus,
  type StartInput,
} from "@server/engine-runs/+lib.ts"
import { retroStop } from "@server/engine-lessons/+lib.ts"
import { scrubCommand } from "@spy4x/platform/universal/error-reporter"
import { type Push, PushKind, type PushOutcome } from "@server/engine-pushes/+lib.ts"

/** The brief a Seed product ships for its agent, relative to its checkout. */
export const SIGNALS_BRIEF = `infra/agents/self-improve.md`

/** The env file of a product's checkout that sets what its signals read, relative to it. */
export const SIGNALS_ENV = `infra/envs/.env.signals`

/** Its optional key for the host of the product's own site, such as `example.com`. */
export const SITE_HOST_KEY = `SIGNALS_SITE_HOST`

/**
 * One lower-case public DNS name: two labels or more of letters, digits and inner dashes, the last
 * starting with a letter, so no IP address, scheme, port, path, wildcard or second host fits.
 */
const SiteHost = type(`string <= 253`).and(
  type(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
)

/** The allow rule that lets a run fetch from `host`; `claudeArgs` adds the hook for it. */
const fetchRule = (host: string): string => `WebFetch(domain:${host})`

/** Every review run's name; {@link reviewReads} looks for it with the run's mode and push rule. */
export const REVIEW_NAME = `review`

/** A project's review started this recently, unless it failed or hit the usage limit, stops the next. */
export const REVIEW_REPEAT_MS = 20 * 3_600_000

/** One review run's limits. */
export const REVIEW_DEADLINE_SEC = 1_800
export const REVIEW_BUDGET_MICROS = 2_000_000
export const REVIEW_MAX_TURNS = 60

/** How long one product's signals task may take. */
export const SIGNALS_TIMEOUT_MS = 5 * 60_000

/** The runtime that runs a checkout's signals script. */
export type SignalsRunner = `bun` | `deno`

/** Whether `packageJsonText` defines a non-empty string `scripts.signals`. */
export function hasSignalsScript(packageJsonText: string | null): boolean {
  if (packageJsonText === null) return false
  try {
    const parsed: unknown = JSON.parse(packageJsonText)
    if (typeof parsed !== `object` || parsed === null || Array.isArray(parsed)) return false
    const scripts = (parsed as Record<string, unknown>).scripts
    if (typeof scripts !== `object` || scripts === null || Array.isArray(scripts)) return false
    const signals = (scripts as Record<string, unknown>).signals
    return typeof signals === `string` && signals.trim().length > 0
  } catch {
    return false
  }
}

/** Chooses `bun` when `${cwd}/package.json` defines `scripts.signals`, else `deno`. */
export async function signalsRunner(
  cwd: string,
  readText: (path: string) => Promise<string | null>,
): Promise<SignalsRunner> {
  return hasSignalsScript(await readText(`${cwd}/package.json`)) ? `bun` : `deno`
}

/** The command string for `runner`'s signals script. */
export const signalsCommand = (runner: SignalsRunner): string =>
  runner === `bun` ? `bun run signals` : `deno task signals`

/** The argv that runs `runner`'s signals script writing to `out`. */
export const signalsArgv = (runner: SignalsRunner, out: string): string[] =>
  runner === `bun`
    ? [`bun`, `run`, `signals`, `--days`, `1`, `--out`, out]
    : [`deno`, `task`, `signals`, `--days`, `1`, `--out`, out]

/**
 * All review runs of one engine day together may cost this much; a running one counts at its
 * budget. Past it, no review starts.
 */
export const REVIEW_DAY_BUDGET_MICROS = 6_000_000

/**
 * The read tools both a review run and a dry run may use. A read run in `dontAsk` mode is refused
 * every tool not named here, so `Read`, `Grep` and `Glob` reach only the product's checkout
 * (`./**`), never a secret elsewhere on the machine; env files stay refused (`READ_RUN_REFUSED`).
 * No command here can write a file: `git log` is left out, because its `--output` writes one.
 */
export const REVIEW_READ_ALLOW = [
  `Read(./**)`,
  `Grep(./**)`,
  `Glob(./**)`,
  `Bash(gh issue list:*)`,
  `Bash(gh issue view:*)`,
  `Bash(gh pr list:*)`,
  `Bash(gh pr view:*)`,
  `Bash(gh search:*)`,
  `Bash(gh label list:*)`,
  `Bash(gh run list:*)`,
] as const

/** The only `gh api` read a review gets: one repository's open milestones. */
const milestoneCommand = (repo: string): string => `gh api repos/${repo}/milestones`

/** The entries of `repos` that name one repository, not `owner/*`. */
const singleRepos = (repos: readonly string[]): string[] =>
  repos.filter((repo) => !repo.endsWith(`/*`))

/**
 * The milestone rules of a run on `repos`, each one exact command. `gh api` also writes
 * (`-X DELETE`), so a rule with a wildcard would let it change a repository: `owner/*` gets none.
 */
export const milestoneReads = (repos: readonly string[]): string[] =>
  singleRepos(repos).map((repo) => `Bash(${milestoneCommand(repo)})`)

/** The note that names every read a run on `repos` may use, and has it report the ones it missed. */
export function readNotes(repos: readonly string[]): string[] {
  const milestones = singleRepos(repos).map((repo) => `\`${milestoneCommand(repo)}\``)
  return [
    `- Read files only with the Read, Grep and Glob tools, never with \`cat\`, \`ls\` or \`git\`. ` +
    `Your start folder is the checkout, so \`cd\` is never needed.`,
    `- Read GitHub only with \`gh issue list\`, \`gh issue view\`, \`gh pr list\`, \`gh pr view\`, ` +
    `\`gh label list\` and \`gh run list\`, each with \`--repo <owner/repo>\`, and with ` +
    `\`gh search\` (\`gh search repos --owner <owner>\` lists repositories).` +
    (milestones.length
      ? ` Open milestones: exactly ${milestones.join(`, `)}, with nothing added.`
      : ``) +
    ` An issue's own milestone: \`gh issue list --repo <owner/repo> --json number,title,milestone\`.`,
    `- Run each command alone: no \`cd\`, \`;\`, \`&&\`, \`$(…)\`, loop or pipe. Narrow the output ` +
    `with the command's own options (\`--limit\`, \`--json\`, \`--jq\`). Scan a text with ` +
    `\`gitleaks stdin --redact <<'EOF'\`, then the text, then \`EOF\` on its own line. Any command ` +
    `these notes do not name is refused: do not try variants of it.`,
    `- End your final answer with one line, \`Could not read:\`, and each file, repository or kind ` +
    `of command you needed and could not read, or \`nothing\`. Never name the direction there.`,
  ]
}

/** The deployed engine's config, whose tasks a run calls from the project's checkout. */
export const engineConfig = (): string => `${INSTALL_DIR}/deno.jsonc`

/** The command a run asks for a push with, before its title and body. */
export const pushCommand = (): string =>
  `deno task --config ${engineConfig()} engine:agent-run push`

/** The push rule, which only a review run carries: {@link reviewReads} counts runs by it. */
const pushRule = (): string => `Bash(${pushCommand()}:*)`

/**
 * What a review run of `project` may run besides the read tools: {@link REVIEW_READ_ALLOW}, the
 * repository's milestones ({@link milestoneReads}), filing and commenting with `--repo <owner>/<project>`, the scan and the push. The filing rules end in
 * ` *`, the form `claudeArgs` adds the filing hook for: it refuses a second `--repo`, another
 * repository's issue URL and the passed review's marker. With `host`, it may also fetch from it.
 */
export function reviewAllow(project: string, host: string | null = null): string[] {
  const repo = ownerRepo(project)
  return [
    ...REVIEW_READ_ALLOW,
    ...milestoneReads([repo]),
    `Bash(gh issue create --repo ${repo} *)`,
    `Bash(gh issue comment --repo ${repo} *)`,
    `Bash(gitleaks stdin --redact)`,
    pushRule(),
    ...(host ? [fetchRule(host)] : []),
  ]
}

/** The checkout a project's review reads: its main checkout, `<code root>/<project>`. */
export const projectCheckout = (project: string): string => checkoutOf(project)

/** Where a day's bundle goes, relative to the checkout (Seed's own default). */
export const signalsOut = (date: string): string => `.signals/${date}`

/** A command's exit code and what it printed. */
export interface CommandAnswer {
  code: number
  text: string
}

/** What the command needs from the machine. */
export interface ReviewDeps {
  /** What `systemctl --user is-active` printed for the old engine; throws if it never ran. */
  oldEngineState(): Promise<string>
  /** Why a deploy refuses starts, or null. Only the scheduled reviews signal a running deploy. */
  deployRefusal(onRunning: () => void): Promise<string | null>
  /** Why the new engine is paused (`engine_pause`), or null. */
  ownPause(): Promise<string | null>
  /** Why the group of the project a run in `cwd` is of reached its daily limit, or null. */
  groupHold(cwd: string): Promise<string | null>
  /** When the newest review in `cwd` that did not fail or hit the usage limit started, or null. */
  lastReview(cwd: string): Promise<Date | null>
  /** What the review runs of this engine day cost, a running one at its budget, in micros. */
  dayCost(): Promise<number>
  /** When the newest review run of each checkout started, whatever its status. */
  lastStarts(): Promise<Map<string, Date>>
  /** Every project whose review is on. */
  reviews(): Promise<string[]>
  /** A file's text, or null when it is missing. */
  readText(path: string): Promise<string | null>
  /** `SIGNALS_SITE_HOST` of the checkout `cwd`, as written, or null when it is not set. */
  siteHost(cwd: string): Promise<string | null>
  /** Whether a path exists. */
  exists(path: string): Promise<boolean>
  /** Runs `bun run signals` or `deno task signals --days 1 --out <out>` in `cwd`, with a cleared environment. */
  signals(cwd: string, out: string, runner?: SignalsRunner): Promise<CommandAnswer>
  /** Best-effort: ensures `labels` exist in `repo` before a review run starts. */
  ensureLabels?(repo: string, labels: readonly string[]): Promise<void>
  /** Starts one run through the lifecycle. */
  start(input: StartInput): Promise<Outcome>
  /** A second caller with the same key waits until `fn` finishes. */
  exclusive<T>(key: string, fn: () => Promise<T>): Promise<T>
  /** Runs `claude -p` in `cwd` with `args` and `brief` as its prompt, for a dry run. */
  ask(args: string[], brief: string, cwd: string): Promise<CommandAnswer>
  /** Tells the owner that a review could not start. */
  push(push: Push): Promise<PushOutcome>
  now(): Date
  home: string
}

/**
 * The first key of the review jobs' lock. Not the switch's `REVIEW_LOCK`, which the switch
 * holds as a transaction lock for its whole signals task.
 */
const REVIEW_JOB_LOCK = 4_900_724

/**
 * The review's database reads and its lock. A review run is a run named `review` in read mode
 * that carries {@link pushRule}: `runs` has no kind column, and no other run carries that rule.
 * The lock is a session-level advisory lock on a connection of its own, so the
 * database must be Postgres itself, not a pooler in transaction mode.
 */
export function reviewReads(
  sql: postgres.Sql,
  now: () => Date,
): Pick<
  ReviewDeps,
  `ownPause` | `groupHold` | `lastReview` | `lastStarts` | `dayCost` | `exclusive`
> {
  const marked = () =>
    sql`name = ${REVIEW_NAME} AND mode = ${RunMode.Read} AND allow @> ${[pushRule()]}::text[]`
  return {
    exclusive: async (project, fn) => {
      const lock = await sql.reserve()
      try {
        await lock`SELECT pg_advisory_lock(${REVIEW_JOB_LOCK}, hashtext(${project}))`
        try {
          return await fn()
        } finally {
          await lock`SELECT pg_advisory_unlock(${REVIEW_JOB_LOCK}, hashtext(${project}))`
        }
      } finally {
        lock.release()
      }
    },
    ownPause: () => readOwnPause(sql, now()),
    groupHold: (cwd) => readProjectGroupHold(sql, runProject(null, cwd), now()),
    lastReview: (cwd) => lastRunOf(sql, marked(), cwd),
    lastStarts: async () => {
      const rows = await sql<{ cwd: string; at: Date }[]>`
        SELECT cwd, MAX(started_at) AS at FROM runs WHERE ${marked()} GROUP BY cwd`
      return new Map(rows.map((row) => [row.cwd, row.at]))
    },
    // Not the last 24 hours: yesterday's runs would still count when the timer fires, all the more
    // after a job caught up late.
    dayCost: () => costSince(sql, marked(), localDayBounds(now()).start),
  }
}

/** When the newest run that `match` selects in `cwd`, and that did not fail or hit the usage limit, started. */
export async function lastRunOf(
  sql: postgres.Sql,
  match: postgres.PendingQuery<postgres.Row[]>,
  cwd: string,
): Promise<Date | null> {
  const [row] = await sql<{ at: Date | null }[]>`
    SELECT MAX(started_at) AS at FROM runs
    WHERE ${match} AND cwd = ${cwd}
      AND status NOT IN (${RunStatus.Failed}, ${RunStatus.Limited})`
  return row?.at ?? null
}

/** What the runs `match` selects, started after `since`, cost, a running one at its budget, in micros. */
export async function costSince(
  sql: postgres.Sql,
  match: postgres.PendingQuery<postgres.Row[]>,
  since: Date,
): Promise<number> {
  const [row] = await sql<{ micros: string | null }[]>`
    SELECT SUM(CASE WHEN status = ${RunStatus.Running} THEN budget_micros
                    ELSE COALESCE(cost_micros, 0) END) AS micros
    FROM runs
    WHERE ${match} AND started_at > ${since}`
  return Number(row?.micros ?? 0)
}

/** Recheck every stop, sharing one deploy deadline across the job's launch attempts. */
export async function engineStop(
  deps: Pick<ReviewDeps, `oldEngineState` | `deployRefusal` | `ownPause`>,
  deadline = Date.now() + DEPLOY_MARKER_MAX_MS,
): Promise<string | null> {
  while (true) {
    let running = false
    const stop = await guard({
      oldEngineState: () => deps.oldEngineState(),
      deployRefusal: () => deps.deployRefusal(() => running = true),
    })
    if (!running) return stop ?? retroStop(await deps.ownPause())
    const remaining = deadline - Date.now()
    if (remaining <= 0) return stop
    await delay(Math.min(60_000, remaining))
  }
}

/**
 * Why `cwd`'s review does not start, or null, in this order: its group reached its daily limit; a
 * review there started within {@link REVIEW_REPEAT_MS}; the reviews of the day reached
 * {@link REVIEW_DAY_BUDGET_MICROS}, counting this one's budget.
 */
export async function projectStop(deps: ReviewDeps, cwd: string): Promise<string | null> {
  const group = await deps.groupHold(cwd)
  if (group) return group
  const last = await deps.lastReview(cwd)
  if (last && deps.now().getTime() - last.getTime() < REVIEW_REPEAT_MS) {
    return `one already ran at ${last.toISOString()}`
  }
  const spent = await deps.dayCost()
  if (spent + REVIEW_BUDGET_MICROS > REVIEW_DAY_BUDGET_MICROS) {
    return `today's reviews cost $${(spent / 1_000_000).toFixed(2)} of ` +
      `$${REVIEW_DAY_BUDGET_MICROS / 1_000_000}`
  }
  return null
}

/** What the runner adds to the checkout's brief. */
export interface RunnerNotes {
  project: string
  /** The product's repository, `<owner>/<project>`, the only one the run may file in. */
  repo: string
  date: string
  out: string
  push: string
  dry: boolean
  /** The host of the product's own site, the only one the run may fetch from, or null. */
  host: string | null
  /** The signals command that already ran (defaults to `deno task signals`). */
  signals?: string
}

/** The two-line header is public even when GitHub hides it in rendered Markdown. */
export function reviewOrigin(source: `product` | `direction`): string {
  return `- Start new issues only with these two lines, once. Comments keep only the agent marker. ` +
    `Add \`--label ${originLabel(source)}\` to new issues; if GitHub refuses that label, file ` +
    `without it. ` +
    `Use your actual model name if known more precisely than the configured alias. ` +
    `Give the specific public reason in one short sentence in why. Escape JSON on one line. ` +
    `Include no names of clients or repositories, private text, raw prompts, account or session ` +
    `identifiers, secrets or double hyphens in its values.\n${issueHeader(source)}`
}

/**
 * The checkout's brief with the runner's notes after it: where today's bundle is, that it is
 * written already, the reads it may use ({@link readNotes}), the one form a filing and a comment may take (`filingHookCommand`), the push
 * that replaces the product's own notifier, the address of the product's site when it has one, and,
 * for a dry run, to file nothing.
 */
export function reviewBrief(brief: string, notes: RunnerNotes): string {
  return [
    brief.trim(),
    ``,
    `## From the runner`,
    ``,
    `- These notes win over the brief above whenever the two differ.`,
    `- Project \`${notes.project}\`, ${notes.date}.`,
    `- Today's bundle is written already: \`${notes.out}/signals.md\` and ` +
    `\`${notes.out}/signals.json\`. Do not run \`${notes.signals ?? `deno task signals`}\` again.`,
    ...readNotes([notes.repo]),
    `- File and comment only in \`${notes.repo}\`, one command alone: ` +
    `\`gh issue create --repo ${notes.repo} --title '…' --body '…' --label <label>\` or ` +
    `\`gh issue comment --repo ${notes.repo} <number> --body '…'\`. Quote the title and body ` +
    `inline, in single quotes when the text has backticks or \`$\` (write a \`'\` in it as ` +
    `\`'\\''\`). Give the issue's number, never its URL, and no heredoc, pipe, \`$(…)\` or other ` +
    `flag. Any other form is refused.`,
    reviewOrigin(`product`),
    `- Notify the owner with \`${notes.push} --notice "Decided: <issue title>" "<one sentence ` +
    `and the link>"\` instead of \`deno task signals:notify\`.`,
    ...(notes.host
      ? [
        `- The product's own address is \`https://${notes.host}\`. Check a target about the live ` +
        `site by opening pages there with WebFetch. Every other address is refused, so do not try ` +
        `one. Never put words of the direction in an address.`,
      ]
      : []),
    ...(notes.dry
      ? [
        `- This is a dry run: follow the brief's dry-run section. File, comment and notify nothing.`,
      ]
      : []),
    ``,
  ].join(`\n`)
}

/** A review run of `project` in its checkout `cwd` on `brief`. */
export const reviewInput = (
  brief: string,
  cwd: string,
  project: string,
  host: string | null,
): StartInput => ({
  name: REVIEW_NAME,
  mode: RunMode.Read,
  ...REVIEW_AGENT,
  cwd,
  deadlineSec: REVIEW_DEADLINE_SEC,
  budgetMicros: REVIEW_BUDGET_MICROS,
  maxTurns: REVIEW_MAX_TURNS,
  allow: reviewAllow(project, host),
  brief,
})

/**
 * The `claude` arguments of a dry run: read tools only, no env file, the same model and limits as
 * the run it stands for (a review's unless given). `reads` are that run's own read rules, beside
 * {@link REVIEW_READ_ALLOW}. With `host`, also the fetch rule and its hook,
 * as the real run has them.
 */
export const dryArgs = (
  reads: readonly string[],
  maxTurns = REVIEW_MAX_TURNS,
  budgetMicros = REVIEW_BUDGET_MICROS,
  host: string | null = null,
): string[] => [
  `--model`,
  `opus`,
  `--effort`,
  `medium`,
  `--max-turns`,
  String(maxTurns),
  `--max-budget-usd`,
  String(budgetMicros / 1_000_000),
  `--output-format`,
  `text`,
  `--permission-mode`,
  `dontAsk`,
  `--permission-prompts`,
  `none`,
  // Before `--allowedTools`, whose list takes every argument up to the next flag.
  ...(host ? [`--settings`, JSON.stringify({ hooks: fetchHooks([host]) })] : []),
  `--allowedTools`,
  ...REVIEW_READ_ALLOW,
  ...reads,
  ...(host ? [fetchRule(host)] : []),
  `--disallowedTools`,
  ...READ_RUN_REFUSED,
]

/** `YYYY-MM-DD` of `at` in UTC. */
const day = (at: Date): string => at.toISOString().slice(0, 10)

/** A project's name as the engine knows it: a short slug. */
const ProjectName = type(/^[a-z0-9][a-z0-9._-]{0,99}$/)

/** What the arguments ask for: the daily job, a dry run, a brief check, or a refusal. */
export type ReviewArgs =
  | { live: true }
  | { dry: string }
  | { checkBriefs: true }
  | { refused: string }

const USAGE = `usage: engine:review [--dry-run <project> | --check-briefs]`

/** Splits the arguments: none for the daily job, `--dry-run <project>`, or `--check-briefs`. */
export function reviewArgs(args: readonly string[]): ReviewArgs {
  if (args.length === 0) return { live: true }
  if (args.length === 1 && args[0] === `--check-briefs`) return { checkBriefs: true }
  if (args.length !== 2 || args[0] !== `--dry-run`) return { refused: USAGE }
  return ProjectName(args[1]) instanceof type.errors ? { refused: USAGE } : { dry: args[1] }
}

/**
 * The last 300 characters of a failed command's output, on one line, secrets masked before the cut,
 * which could hide half of one from the notice's scan. `scrubCommand` keeps 4000 characters at most,
 * so white space shrinks first: padding cannot push a secret's label out of them.
 */
const tail = (text: string): string => {
  const short = text.trim().replace(/\s+/g, (space) => space.includes(`\n`) ? `\n` : ` `)
  return scrubCommand(short.slice(-4_000)).replace(/\s+/g, ` `).slice(-300)
}

/**
 * Gets `project`'s brief and today's bundle ready: the checkout and its brief must exist, a site
 * host it sets must be one host name, and its signals task must succeed. Answers the brief with the
 * runner's notes, or why it cannot.
 */
async function prepare(
  deps: ReviewDeps,
  project: string,
  dry: boolean,
): Promise<{ cwd: string; brief: string; host: string | null } | { refused: string }> {
  const cwd = projectCheckout(project)
  if (!await deps.exists(cwd)) return { refused: `no checkout at ${cwd}` }
  const brief = await deps.readText(`${cwd}/${SIGNALS_BRIEF}`)
  if (brief === null) {
    return { refused: `no ${SIGNALS_BRIEF} in ${cwd}: take Seed's self-improving feature first` }
  }
  const set = await deps.siteHost(cwd)
  const host = set?.trim() ? set : null
  if (host !== null && SiteHost(host) instanceof type.errors) {
    // The value is not echoed: it may be a token pasted into the wrong line.
    return {
      refused: `${SITE_HOST_KEY} in ${cwd}/${SIGNALS_ENV} is not a host name such as example.com`,
    }
  }
  const date = day(deps.now())
  const out = signalsOut(date)
  const runner = await signalsRunner(cwd, deps.readText)
  const command = signalsCommand(runner)
  const signals = await deps.signals(cwd, out, runner)
  if (signals.code !== 0) {
    return { refused: `${command} exited ${signals.code}: ${tail(signals.text)}` }
  }
  const push = pushCommand()
  const repo = ownerRepo(project)
  return {
    cwd,
    host,
    brief: reviewBrief(brief, { project, repo, date, out, push, dry, host, signals: command }),
  }
}

/** The notice a review job sends: its title, and the word its own output lines start with. */
export interface FaultNotice {
  title: string
  prefix: `review` | `direction` | `docs`
}

const DAILY_NOTICE: FaultNotice = { title: `Daily review could not start`, prefix: `review` }

/**
 * Sends the owner one notice naming `faults`, a job's lines for what could not start, when there
 * are any. A notice that did not go out adds one last line to `answer`.
 */
export async function tellOwner(
  deps: Pick<ReviewDeps, `push`>,
  notice: FaultNotice,
  answer: CommandAnswer,
  faults: string[],
): Promise<CommandAnswer> {
  if (faults.length === 0) return answer
  const { sent, detail } = await deps.push({
    kind: PushKind.Notice,
    title: notice.title,
    body: faults.join(`\n`),
  })
  return sent
    ? answer
    : { ...answer, text: `${answer.text}\n${notice.prefix}: the owner was not told: ${detail}` }
}

/**
 * The daily job checks {@link engineStop} at entry and before each start. It skips enabled projects
 * on {@link projectStop}, or gets their brief and bundle ready and starts their run, all
 * inside {@link ReviewDeps.exclusive}, so a second job waits and then sees this one's run. One line
 * per project. A name that is not a project's slug (`../x`, `a/b`) is refused first, before any
 * path is built from it; the others go by their newest review run, never reviewed first, then
 * oldest, ties in the order {@link ReviewDeps.reviews} gave. Such a name, a checkout without the
 * feature, a failed signals task or a failed start is exit 1, after the other projects had their
 * turn, and their lines go to the owner in one notice ({@link tellOwner}).
 */
async function live(deps: ReviewDeps): Promise<CommandAnswer> {
  const deadline = Date.now() + DEPLOY_MARKER_MAX_MS
  let stop = await engineStop(deps, deadline)
  if (stop) return { code: 0, text: `review: ${stop}` }
  const projects = await deps.reviews()
  if (projects.length === 0) return { code: 0, text: `review: no project has its review on` }
  const lines: string[] = []
  const faults: string[] = []
  const fault = (line: string) => {
    lines.push(line)
    faults.push(line)
  }
  const named = projects.filter((project) => {
    if (!(ProjectName(project) instanceof type.errors)) return true
    fault(`review ${project}: refused: not a project name`)
    return false
  })
  const starts = await deps.lastStarts()
  const startedAt = (project: string) => starts.get(projectCheckout(project))?.getTime() ?? 0
  for (const project of named.sort((a, b) => startedAt(a) - startedAt(b))) {
    try {
      lines.push(
        await deps.exclusive(project, async () => {
          const cwd = projectCheckout(project)
          const why = await deps.exists(cwd) ? await projectStop(deps, cwd) : null
          if (why) return `review ${project}: ${why}`
          const ready = await prepare(deps, project, false)
          if (`refused` in ready) throw new Error(ready.refused)
          stop = await engineStop(deps, deadline)
          if (stop) return `review: ${stop}`
          if (!(await deps.reviews()).includes(project)) return `review ${project}: switched off`
          const reason = await projectStop(deps, cwd)
          if (reason) return `review ${project}: ${reason}`
          await deps.ensureLabels?.(ownerRepo(project), [originLabel(`product`)]).catch(() => {})
          const { body } = await deps.start(
            reviewInput(ready.brief, ready.cwd, project, ready.host),
          )
          if (!body.success) throw new Error(body.error)
          return `review ${project}: started ${JSON.stringify(body.output)}`
        }),
      )
    } catch (error) {
      fault(`review ${project}: could not start: ${(error as Error).message}`)
    }
    if (stop) break
  }
  const answer = { code: faults.length ? 1 : 0, text: lines.join(`\n`) }
  return tellOwner(deps, DAILY_NOTICE, answer, faults)
}

/** A dry run: the bundle, then what `claude` would file. Starts and files nothing. */
async function dry(deps: ReviewDeps, project: string): Promise<CommandAnswer> {
  const ready = await prepare(deps, project, true)
  if (`refused` in ready) return { code: 1, text: `review ${project}: ${ready.refused}` }
  const summary = await deps.readText(`${ready.cwd}/${signalsOut(day(deps.now()))}/signals.md`)
  const reads = milestoneReads([ownerRepo(project)])
  const args = dryArgs(reads, REVIEW_MAX_TURNS, REVIEW_BUDGET_MICROS, ready.host)
  const answer = await deps.ask(args, ready.brief, ready.cwd)
  return {
    code: answer.code === 0 ? 0 : 1,
    text: [
      `# Dry run of the daily review: ${project}, ${day(deps.now())}`,
      ``,
      `## The signals`,
      ``,
      (summary ?? `(no signals.md was written)`).trim(),
      ``,
      `## What the review would file`,
      ``,
      answer.text.trim(),
    ].join(`\n`),
  }
}

/**
 * Read-only preflight: checks every enabled project for its checkout and {@link SIGNALS_BRIEF}.
 * Never runs project code or an agent, sends no notice, writes nothing, and never displays file
 * contents, absolute paths, or raw errors.
 */
async function checkBriefs(deps: ReviewDeps): Promise<CommandAnswer> {
  let projects: string[]
  try {
    projects = await deps.reviews()
  } catch {
    return { code: 1, text: `review: could not list enabled projects` }
  }
  if (projects.length === 0) return { code: 0, text: `review: no project has its review on` }
  const lines: string[] = []
  let failed = false
  const fail = (line: string) => {
    failed = true
    lines.push(line)
  }
  for (const project of projects) {
    if (ProjectName(project) instanceof type.errors) {
      const safe = project.replace(/[\r\n\t]+/g, ` `)
      fail(`review ${safe}: refused: not a project name`)
      continue
    }
    let cwd: string
    try {
      cwd = projectCheckout(project)
    } catch {
      fail(
        `review ${project}: checkout unavailable: verify ENGINE_CHECKOUTS and clone the repository`,
      )
      continue
    }
    let exists: boolean
    try {
      exists = await deps.exists(cwd)
    } catch {
      fail(`review ${project}: could not check checkout: check host permissions`)
      continue
    }
    if (!exists) {
      fail(
        `review ${project}: missing checkout: clone the repository into the configured code root`,
      )
      continue
    }
    let brief: string | null
    try {
      brief = await deps.readText(`${cwd}/${SIGNALS_BRIEF}`)
    } catch {
      fail(`review ${project}: could not read ${SIGNALS_BRIEF}: verify it is a readable file`)
      continue
    }
    if (brief === null) {
      fail(`review ${project}: missing ${SIGNALS_BRIEF}: take Seed's self-improving feature first`)
      continue
    }
    lines.push(`review ${project}: ok (${SIGNALS_BRIEF} available)`)
  }
  return { code: failed ? 1 : 0, text: lines.join(`\n`) }
}

/** Runs the job, dry run, or brief check the arguments ask for; usage errors are exit 2. */
export async function main(args: readonly string[], deps: ReviewDeps): Promise<CommandAnswer> {
  const parsed = reviewArgs(args)
  if (`refused` in parsed) return { code: 2, text: parsed.refused }
  try {
    if (`checkBriefs` in parsed) return await checkBriefs(deps)
    return `live` in parsed ? await live(deps) : await dry(deps, parsed.dry)
  } catch (error) {
    if (`checkBriefs` in parsed) return { code: 1, text: `review: could not check briefs` }
    const line = `the review could not run: ${(error as Error).message}`
    return tellOwner(deps, DAILY_NOTICE, { code: 1, text: line }, `live` in parsed ? [line] : [])
  }
}
