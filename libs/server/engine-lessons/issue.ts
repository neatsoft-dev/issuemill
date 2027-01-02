/**
 * `deno task engine:issue create|comment|close`: writes an issue or comment in the owner's
 * `issuemill` repository, and no other, with a body on standard input, after the secret scan
 * (docs/engine-lessons.md). A read run may not carry
 * `--body-file` (`SECRET_READS`), so this command is how the retro posts a multi-line body. It
 * takes no flag that names a file, so it cannot post a file from disk. Prints nothing itself; the
 * entry script prints the outcome as one JSON line.
 *
 * @module
 */
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { issueHeader, ORIGIN_LABEL_LOOKS, originLabel } from "@server/engine-queue/issue-origin.ts"
import { GATE_MARKER } from "@server/engine-queue/refs.ts"
import { ownerRepo } from "@server/engine-settings/+lib.ts"

/** What the command needs from the machine. */
export interface IssueCliDeps {
  /** Standard input, at most `max` bytes; throws when there are more. */
  readStdin(max: number): Promise<Uint8Array>
  /** Whether the title and body are safe to post; a scan that cannot run answers false. */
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

/** The labels a new issue may carry, never `p1-critical`, which would put it first in the queue. */
const LABELS = [
  `p1-tooling`,
  `p2-high`,
  `bug`,
  `enhancement`,
  `documentation`,
  `refactoring`,
  `ci`,
  `testing`,
  `security`,
  `effort-low`,
  `effort-medium`,
  `effort-high`,
  `origin-review`,
] as const

const RETRO_ORIGIN_LABEL = originLabel(`retro`)

const CreateArgs = type({
  title: Line,
  labels: type.enumerated(...LABELS).array(),
})

const IssueNumber = type(/^[1-9]\d{0,9}$/)

/**
 * Splits and checks the arguments into the `gh` command that posts, without its body, and the
 * title of a create. Throws on a missing, malformed or unknown argument: `-R`, which is the
 * owner's `issuemill` repository exactly, and `--title` (create) or the issue number (comment or
 * close) are required, `--label` repeats, and nothing else is accepted.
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
  const repo = ownerRepo(`issuemill`)
  if (one(`-R`) !== repo) throw new Error(`engine:issue writes only to ${repo}`)
  if (action === `create`) {
    if (words.length > 0) throw new Error(`create takes no word but its flags`)
    const checked = CreateArgs({ title: one(`--title`), labels: values[`--label`] })
    if (checked instanceof type.errors) throw new Error(checked.summary.slice(0, 300))
    const labels = [...new Set([...checked.labels, RETRO_ORIGIN_LABEL])]
    return {
      repo,
      title: checked.title,
      argv: [
        `gh`,
        `issue`,
        `create`,
        `--repo=${repo}`,
        `--title=${checked.title}`,
        ...labels.map((label) => `--label=${label}`),
      ],
    }
  }
  if (words.length !== 1) throw new Error(`give one issue number`)
  const issue = IssueNumber(words[0])
  if (issue instanceof type.errors) throw new Error(issue.summary.slice(0, 300))
  return { argv: [`gh`, `issue`, action, issue, `--repo=${repo}`] }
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
 * Creates, comments on or closes one issue. Bad arguments or bodies exit 2, another repository or
 * label among them. A failed scan or refused post exits 1. One scan reads the title and the body;
 * its finding is never printed. Every value reaches `gh` as `--flag=value`, so a value cannot
 * become a flag.
 */
export async function main(args: readonly string[], deps: IssueCliDeps): Promise<IssueCliOutcome> {
  let post: ReturnType<typeof postArgv>
  let body: string
  try {
    post = postArgv(args)
    body = await bodyText(deps)
    if (args[0] === `create`) {
      const content = body.replace(
        /^<!-- agent -->\r?\n(?:\s*<!-- issue-origin .* -->[ \t]*(?:\r?\n|$))*/,
        ``,
      )
      if (!content.trim()) throw new Error(`the body is empty`)
      body = `${issueHeader(`retro`)}\n${content}`
      if (new TextEncoder().encode(body).length > ISSUE_MAX_BYTES) {
        throw new Error(`the issue body exceeds ${ISSUE_MAX_BYTES} bytes`)
      }
    }
  } catch (error) {
    return { code: 2, body: { success: false, error: `${(error as Error).message}\n${USAGE}` } }
  }
  const text = post.title === undefined ? body : `${post.title}\n${body}`
  if (!(await deps.scan(text).catch(() => false))) {
    return {
      code: 1,
      body: {
        success: false,
        error: `not posted: gitleaks found a secret in the title or body, or could not run; ` +
          `redact it and try again`,
      },
    }
  }
  const flag = args[0] === `close` ? `--comment` : `--body`
  const run = (argv: string[]) => deps.exec(argv, AbortSignal.timeout(POST_TIMEOUT_MS))
  let posted = await run([...post.argv, `${flag}=${body}`])
  if (args[0] === `create` && !posted.success && /label/i.test(posted.stderr)) {
    try {
      await run([
        `gh`,
        `label`,
        `create`,
        RETRO_ORIGIN_LABEL,
        `-R`,
        post.repo!,
        ...ORIGIN_LABEL_LOOKS[RETRO_ORIGIN_LABEL],
      ])
    } catch {
      // Best-effort: an existing or refused label never blocks the retry below.
    }
    posted = await run([...post.argv, `${flag}=${body}`])
    if (!posted.success && /label/i.test(posted.stderr)) {
      const withoutOrigin = post.argv.filter((arg) => arg !== `--label=${RETRO_ORIGIN_LABEL}`)
      posted = await run([...withoutOrigin, `${flag}=${body}`])
    }
  }
  return posted.success
    ? { code: 0, body: { success: true, output: posted.stdout.trim() } }
    : { code: 1, body: { success: false, error: posted.stderr.trim().slice(0, 1_000) } }
}
