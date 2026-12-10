/**
 * `deno task engine:issue create|comment`: files an issue or a comment whose body arrives on
 * standard input, after the secret scan (docs/engine-lessons.md). A read run may not carry
 * `--body-file` (`SECRET_READS`), so this command is how the retro posts a multi-line body. It
 * takes no flag that names a file, so it cannot post a file from disk. Prints nothing itself; the
 * entry script prints the outcome as one JSON line.
 *
 * @module
 */
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import type { SecretScan } from "@server/engine-pushes/scan.ts"

/** What the command needs from the machine. */
export interface IssueCliDeps {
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
  `  (the body on standard input, its first line ${AGENT_MARKER}, then EOF)`,
].join(`\n`)

/** One line of visible text, as a push title. */
const Line = /^(?=.*\S)[^\p{Cc}]{1,200}$/u

const CreateArgs = type({
  repo: /^[\w.-]+\/[\w.-]+$/,
  title: Line,
  labels: type(/^[^\p{Cc},]{1,50}$/u).array(),
})

const CommentArgs = type({ repo: /^[\w.-]+\/[\w.-]+$/, issue: /^[1-9]\d{0,9}$/ })

/**
 * Splits and checks the arguments into the `gh` command that posts, without its body. Throws on a
 * missing, malformed or unknown argument: `-R` and `--title` (create) or the issue number
 * (comment) are required, `--label` repeats, and nothing else is accepted.
 */
export function postArgv(args: readonly string[]): string[] {
  const [action, ...rest] = args
  if (action !== `create` && action !== `comment`) throw new Error(`give create or comment`)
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
    return [
      `gh`,
      `issue`,
      `create`,
      `--repo=${checked.repo}`,
      `--title=${checked.title}`,
      ...checked.labels.map((label) => `--label=${label}`),
    ]
  }
  if (words.length !== 1) throw new Error(`give one issue number`)
  const checked = CommentArgs({ repo: one(`-R`), issue: words[0] })
  if (checked instanceof type.errors) throw new Error(checked.summary.slice(0, 300))
  return [`gh`, `issue`, `comment`, checked.issue, `--repo=${checked.repo}`]
}

/** The body from standard input: at most {@link ISSUE_MAX_BYTES}, not blank, marked. */
async function bodyText(deps: IssueCliDeps): Promise<string> {
  const text = new TextDecoder().decode(await deps.readStdin(ISSUE_MAX_BYTES))
  if (!text.startsWith(AGENT_MARKER)) {
    throw new Error(`the body's first line must be ${AGENT_MARKER}`)
  }
  if (!text.slice(AGENT_MARKER.length).trim()) throw new Error(`the body is empty`)
  return text
}

/**
 * Posts one issue or comment. A bad argument or body answers exit code 2 and runs nothing; a body
 * the scan does not pass, or a post `gh` refuses, answers exit code 1. The scan's finding is never
 * printed. Every value reaches `gh` as `--flag=value`, so a value cannot become a flag.
 */
export async function main(args: readonly string[], deps: IssueCliDeps): Promise<IssueCliOutcome> {
  let argv: string[]
  let body: string
  try {
    argv = postArgv(args)
    body = await bodyText(deps)
  } catch (error) {
    return { code: 2, body: { success: false, error: `${(error as Error).message}\n${USAGE}` } }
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
  const posted = await deps.exec([...argv, `--body=${body}`], AbortSignal.timeout(POST_TIMEOUT_MS))
  return posted.success
    ? { code: 0, body: { success: true, output: posted.stdout.trim() } }
    : { code: 1, body: { success: false, error: posted.stderr.trim().slice(0, 1_000) } }
}
