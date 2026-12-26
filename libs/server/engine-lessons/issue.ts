/**
 * `deno task engine:issue create|comment|close`: writes an issue or comment with a body on
 * standard input, after the secret scan (docs/engine-lessons.md). A read run may not carry
 * `--body-file` (`SECRET_READS`), so this command is how the retro posts a multi-line body. It
 * takes no flag that names a file, so it cannot post a file from disk. Prints nothing itself; the
 * entry script prints the outcome as one JSON line.
 *
 * @module
 */
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { GATE_MARKER } from "@server/engine-queue/refs.ts"

/** What the command needs from the machine. */
export interface IssueCliDeps {
  /** Registered projects and the installation's tooling repositories. */
  repos(): Promise<readonly string[]>
  /** The name GitHub gives each of `repos` now. */
  currentNames(repos: readonly string[]): Promise<readonly string[]>
  /** Standard input, at most `max` bytes; throws when there are more. */
  readStdin(max: number): Promise<Uint8Array>
  /** Whether the body is safe to post; a scan that cannot run answers false. */
  scan: SecretScan
  /** Runs `gh` to its end, killed when `signal` aborts. */
  exec(argv: string[], signal: AbortSignal): Promise<RunCommandResult>
}

/** A command's outcome: its exit code and the one JSON value it prints. */
export interface IssueCliOutcome {
  code: number
  body: { success: true; output: string } | { success: false; error: string }
}

/**
 * The largest body, in bytes: GitHub refuses a body over 65,536 characters, and a byte count
 * never undercounts characters. It also keeps the body under Linux's 128 KiB limit on one
 * argument, since the body reaches `gh` as `--body=<text>`.
 */
export const ISSUE_MAX_BYTES = 65_536

/** How long `gh` may take to post. */
export const POST_TIMEOUT_MS = 60_000

/** The first line every body the engine posts starts with. */
export const AGENT_MARKER = `<!-- agent -->`

/** How the command is called. */
export const USAGE = [
  `engine:issue create -R <owner/repo> --title <title> [--label <label>]... <<'EOF'`,
  `engine:issue comment <number> -R <owner/repo> <<'EOF'`,
  `engine:issue close <number> -R <owner/repo> <<'EOF'`,
  `  (the body on standard input, its first line ${AGENT_MARKER}, then EOF)`,
].join(`\n`)

/** One line of visible text, as a push title. */
const Line = /^(?=.*\S)[^\p{Cc}]{1,200}$/u

const Repo = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/
const CreateArgs = type({
  repo: Repo,
  title: Line,
  labels: type(/^[^\p{Cc},]{1,50}$/u).array(),
})

const NumberedArgs = type({ repo: Repo, issue: /^[1-9]\d{0,9}$/ })

/**
 * Splits and checks the arguments into the `gh` command that posts, without its body. Throws on a
 * missing, malformed or unknown argument: `-R` and `--title` (create) or the issue number
 * (comment or close) are required, `--label` repeats, and nothing else is accepted.
 */
function postArgv(args: readonly string[]) {
  const [action, ...rest] = args
  if (action !== `create` && action !== `comment` && action !== `close`) {
    throw new Error(`give create, comment or close`)
  }
  const values: Record<string, string[]> = { "-R": [], "--title": [], "--label": [] }
  const allowed = action === `create` ? [`-R`, `--title`, `--label`] : [`-R`]
  const words: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (allowed.includes(arg)) {
      const value = rest[++i]
      if (value === undefined) throw new Error(`${arg} needs a value`)
      values[arg].push(value)
    } else if (arg.startsWith(`-`)) throw new Error(`unknown flag ${arg.slice(0, 40)}`)
    else words.push(arg)
  }
  const one = (flag: string) => {
    if (values[flag].length !== 1) throw new Error(`give ${flag} once`)
    return values[flag][0]
  }
  if (action === `create`) {
    if (words.length > 0) throw new Error(`create takes no word but its flags`)
    const checked = CreateArgs({
      repo: one(`-R`),
      title: one(`--title`),
      labels: values[`--label`],
    })
    if (checked instanceof type.errors) throw new Error(checked.summary.slice(0, 300))
    return {
      repo: checked.repo,
      argv: [
        `gh`,
        `issue`,
        `create`,
        `--repo=${checked.repo}`,
        `--title=${checked.title}`,
        ...checked.labels.map((label) => `--label=${label}`),
      ],
    }
  }
  if (words.length !== 1) throw new Error(`give one issue number`)
  const checked = NumberedArgs({ repo: one(`-R`), issue: words[0] })
  if (checked instanceof type.errors) throw new Error(checked.summary.slice(0, 300))
  return {
    repo: checked.repo,
    argv: [`gh`, `issue`, action, checked.issue, `--repo=${checked.repo}`],
  }
}

/**
 * The body from standard input: at most {@link ISSUE_MAX_BYTES}, not blank, marked, and without
 * {@link GATE_MARKER}, also with invisible characters in it, so no run forges a passed review.
 */
async function bodyText(deps: IssueCliDeps): Promise<string> {
  const text = new TextDecoder(`utf-8`, { fatal: true }).decode(
    await deps.readStdin(ISSUE_MAX_BYTES),
  )
  if (text.includes(`\0`)) throw new Error(`invalid body`)
  if (text.replace(/\p{C}/gu, ``).includes(GATE_MARKER)) {
    throw new Error(`the body may never hold ${GATE_MARKER}`)
  }
  if (!text.startsWith(`${AGENT_MARKER}\n`) && !text.startsWith(`${AGENT_MARKER}\r\n`)) {
    throw new Error(`the body's first line must be ${AGENT_MARKER}`)
  }
  if (!text.slice(AGENT_MARKER.length).trim()) throw new Error(`the body is empty`)
  return text
}

/**
 * Creates, comments on or closes one issue. Bad arguments or bodies exit 2. An unknown repository,
 * failed lookup, failed scan or refused post exits 1. A repository is known by its registered name
 * or the one GitHub gives it now, asked only when the name is not registered. The scan's finding is
 * never printed. Every value reaches `gh` as `--flag=value`, so a value cannot become a flag.
 */
export async function main(args: readonly string[], deps: IssueCliDeps): Promise<IssueCliOutcome> {
  let post: ReturnType<typeof postArgv>
  let body: string
  try {
    post = postArgv(args)
    body = await bodyText(deps)
  } catch (error) {
    return { code: 2, body: { success: false, error: `${(error as Error).message}\n${USAGE}` } }
  }
  try {
    const repos = await deps.repos()
    if (!repos.includes(post.repo) && !(await deps.currentNames(repos)).includes(post.repo)) {
      return { code: 1, body: { success: false, error: `not posted: unregistered repository` } }
    }
  } catch {
    return { code: 1, body: { success: false, error: `not posted: repository lookup failed` } }
  }
  if (!(await deps.scan(body))) {
    return {
      code: 1,
      body: {
        success: false,
        error: `not posted: gitleaks found a secret in the body, or could not run; ` +
          `redact the body and try again`,
      },
    }
  }
  const flag = args[0] === `close` ? `--comment` : `--body`
  const posted = await deps.exec(
    [...post.argv, `${flag}=${body}`],
    AbortSignal.timeout(POST_TIMEOUT_MS),
  )
  return posted.success
    ? { code: 0, body: { success: true, output: posted.stdout.trim() } }
    : { code: 1, body: { success: false, error: posted.stderr.trim().slice(0, 1_000) } }
}
