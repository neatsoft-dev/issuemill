/**
 * `engine:facts <pr> <facts-file>` validates evidence for the current PR head and writes each
 * command's output to the Facts block (passed checks keep their last 3 lines; failures keep up
 * to 40). Reused checks identify the earlier commit that ran them (docs/engine-runs.md, "Facts").
 *
 * The commands come only from the lead's local facts file, never from the PR body or any GitHub
 * text: running text from GitHub is running someone else's code. So the file must not be tracked in
 * the worktree (the PR's own branch would then supply it), and a PR whose author is not the owner
 * is refused. Each command runs from an argument list, never a shell: a command with an unquoted
 * `|`, `;`, `&`, `<`, `>`, `$` or backtick is refused, and a lead that needs a pipe writes
 * `bash -c '…'` itself. Every output is masked by `scrubCommand` and each fact's section passes the
 * engine's secret scan before anything reaches GitHub; a section the scan flags stops the write and
 * is named. So does a fact that proves nothing: a failed command or empty output (a passing
 * `tsc --noEmit`, `deno check`, `oxlint` or `dprint check` may be empty), or, for a command the facts file starts with `! `
 * to expect that, a success with output; and any command that timed out, was killed or did not
 * start.
 *
 * Only the text between {@link BEGIN} and {@link END} changes; the rest of the body stays byte for
 * byte. A body without the markers gets the block appended. Before any fact runs, a body whose
 * "What changed" or "Checks" bullet names no fact of the file (`(fact: <name>)`, or `(fact: none)`
 * under "What changed" only), or whose Checks bullet is not labelled with the head
 * (`(at <short head>)`), is refused.
 *
 * @module
 */
import { resolve } from "@std/path"
import { type } from "arktype"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { sha256Hex } from "@spy4x/platform/tokens"
import { scrubCommand } from "@spy4x/platform/universal/error-reporter"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { install, ownerRepo } from "@server/engine-settings/install.ts"

/** The marker that opens the Facts block this command owns. */
export const BEGIN = `<!-- facts -->`

/** The marker that closes it. */
export const END = `<!-- /facts -->`

/** Default for a quick fact. */
export const FACT_TIMEOUT_MS = 180_000

const SLOT_TASKS = new Set([`check`, `guards`, `e2e`, `e2e:local`, `screens`, `lighthouse`])
const CHECK_TASKS = new Set([
  ...SLOT_TASKS,
  `ts:check`,
  `lint:check`,
  `fmt:check`,
  `test`,
  `test:affected`,
  `test:runtime`,
  `test:runtimes`,
  `test:integration`,
  `test:integration:throwaway`,
  `test:engine-systemd`,
  `test:backup`,
  `test:files`,
])
// The host limiter waits 1800s. Allow its final poll and startup before the outer backstop.
const SLOT_WAIT_MS = 1_805_000

/** How long one `git` or `gh` call may take. */
export const STEP_TIMEOUT_MS = 60_000

/** The most lines and characters of one fact's output the block keeps. */
export const MAX_LINES = 40
export const MAX_CHARS = 3_000

/** The most lines and characters of one passed fact's output the block keeps. */
export const PASS_MAX_LINES = 3
export const PASS_MAX_CHARS = 300

/** How the command is called. */
export const USAGE = `usage: engine:facts <pr-number> <facts-file> [--worktree <dir>]`

/**
 * Runs a program from an argument list, in `cwd` when given, killed when `signal` aborts. With
 * `clean`, the program gets a minimal environment, not the caller's.
 */
export type FactExec = (
  argv: string[],
  options: {
    signal: AbortSignal
    cwd?: string
    clean?: true
    slow?: boolean
    slot?: { seconds: number; prefix?: string[] }
  },
) => Promise<RunCommandResult>

/** What the command needs from the machine. */
export interface FactsDeps {
  retry(pr: number): {
    take(): Promise<string | null>
    write(text: string): Promise<void>
  }
  exec: FactExec
  readText(path: string): Promise<string>
  /** Reads a file when it exists, or answers null when missing. */
  readOptionalText?(path: string): Promise<string | null>
  /** Writes `text` to a new private file and answers its path. */
  writeTemp(text: string): Promise<string>
  remove(path: string): Promise<void>
  scan: SecretScan
  /** The caller's folder: the worktree when `--worktree` is not given, and where paths start. */
  cwd: string
  factTimeoutMs?: number
  /** Receives progress lines as facts start, wait for a slot, finish, are reused or stop. */
  log?: (line: string) => void
  /** Saves a fact's full cleaned output to a private store and returns its path, or null. */
  saveOutput?(fileName: string, text: string): Promise<string | null>
  /** Stops running facts between or during commands while keeping already saved proofs. */
  signal?: AbortSignal
}

/** One line of the facts file: a short name and the command that checks it. */
export interface Fact {
  name: string
  command: string
  argv: string[]
  /** The command starts with `! `: a non-zero exit or empty output is what it should give. */
  expectsNothing: boolean
}

/** A fact after its command ran. */
export interface FactResult extends Fact {
  timedOut: boolean
  /** `exit <n>`, `timed out after <s> s`, `killed by <signal>` or `did not start: <why>`. */
  status: string
  output: string
  /** Full escape-stripped output before cutting, for the run's private store. */
  fullOutput?: string
  /** Why the run proves nothing, as the refusal says it; absent when it does. */
  unproven?: string
}

/** The fields `gh api repos/<owner>/<repo>/pulls/<pr>` reads. */
const Pull = type({ user: { login: `string` }, head: { sha: `string` }, body: `string | null` })

/** Characters a shell would treat as syntax; unquoted, they mean the lead wanted a shell. */
const SHELL_SYNTAX = /[|;&<>$`]/
/** Glob characters; unquoted, a shell would expand them, and here they would stay literal. */
const GLOB = /[*?[]/
/** The characters a backslash escapes inside double quotes, as in a shell. */
const DOUBLE_QUOTED_ESCAPES = new Set([`"`, `\\`, `$`, `\``])

/**
 * Splits one command into its argument list as a shell would for plain words: whitespace
 * separates, `'…'` is literal, `"…"` drops the backslash before `"`, `\`, `$` and a backtick and
 * keeps it before anything else, a backslash outside quotes escapes the next character. An
 * unescaped `$` or backtick inside quotes stays literal. Throws on an unclosed quote and on
 * unquoted shell syntax or glob.
 */
export function splitCommand(command: string): string[] {
  const argv: string[] = []
  let word = ``
  let started = false
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === `'`) {
      const end = command.indexOf(`'`, i + 1)
      if (end < 0) throw new Error(`unclosed ' quote`)
      word += command.slice(i + 1, end)
      started = true
      i = end
    } else if (c === `"`) {
      started = true
      for (i++; i < command.length && command[i] !== `"`; i++) {
        if (command[i] === `\\` && DOUBLE_QUOTED_ESCAPES.has(command[i + 1])) i++
        word += command[i]
      }
      if (i >= command.length) throw new Error(`unclosed " quote`)
    } else if (c === `\\` && i + 1 < command.length) {
      word += command[++i]
      started = true
    } else if (/\s/.test(c)) {
      if (started) argv.push(word)
      word = ``
      started = false
    } else if (SHELL_SYNTAX.test(c)) {
      throw new Error(`unquoted ${c}: no shell runs it; write bash -c '…' for a pipe`)
    } else if (GLOB.test(c)) {
      throw new Error(`unquoted ${c}: no shell expands it; write bash -c '…' for a glob`)
    } else {
      word += c
      started = true
    }
  }
  if (started) argv.push(word)
  return argv
}

/**
 * The facts of a facts file: one `name: command` per line, the name before the first colon followed
 * by a space or tab, so a name may hold a colon (`hooks:install task`). Blank lines and lines
 * starting with `#` are skipped. A command starting with `!` and whitespace expects nothing
 * ({@link Fact.expectsNothing}): `command` keeps the `!`, `argv` does not. Throws one error listing
 * every malformed line in file order.
 */
export function parseFacts(text: string): Fact[] {
  const facts: Fact[] = []
  const errors: string[] = []
  for (const [index, raw] of text.split(`\n`).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith(`#`)) continue
    const colon = line.search(/:\s/)
    const name = line.slice(0, colon).trim()
    const command = line.slice(colon + 2).trim()
    try {
      if (colon < 0 || !name || !command) throw new Error(`expected "name: command"`)
      if (command === `!`) throw new Error(`no command after "!"`)
      const expectsNothing = /^!\s/.test(command)
      const argv = splitCommand(expectsNothing ? command.slice(1) : command)
      facts.push({ name, command, argv, expectsNothing })
    } catch (error) {
      errors.push(`line ${index + 1}: ${(error as Error).message}`)
    }
  }
  if (errors.length) throw new Error(errors.join(`\n`))
  if (!facts.length) throw new Error(`the facts file holds no facts`)
  return facts
}

/** A zero-width space: it breaks `<!--` without changing what a reader sees. */
const ZERO_WIDTH = String.fromCodePoint(0x200b)

/** Terminal escape sequences (colours, cursor moves, titles), which a PR body shows as noise. */
// deno-lint-ignore no-control-regex -- matching the escape character is the point
const TERMINAL_ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

/** `text` without terminal escape sequences. */
export function stripEscapes(text: string): string {
  return text.replace(TERMINAL_ESCAPES, ``)
}

/** `text` that can no longer open or close a Facts block. */
function defuse(text: string): string {
  return text.replaceAll(`<!--`, `<!-${ZERO_WIDTH}-`)
}

/** A private key block's first or last line, as `scrubCommand` finds the block. */
const PEM_LINE = /-----(BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g

/** `scrubCommand` masks at most this many characters and drops the rest of a longer text. */
const SCRUB_CHARS = 4_000

/** Non-blank lines before the cut that are masked with the kept ones. */
export const CONTEXT_LINES = 4

/**
 * Find quoted secret fields and command arguments before dropping their names. Scan past
 * escaped quotes, withholding an unfinished value to the end of the stream. Only copy text
 * inside the original window, even when one value spans thousands of lines.
 */
function maskQuotedTail(text: string, start: number): string {
  // Include the field, assignment and flag forms scrubCommand can mask across lines.
  const field =
    /(?:pass(?:word|wd)?|pwd|token|secret|key|credentials?|auth|cookie|session|otp)[\w.-]{0,60}["']?\s*[:=]\s*/
  const flag = /--?[\w-]{0,40}(?:password|passwd|token|secret|api-key|auth-token)[\w-]{0,40}\s+/
  const argument = /--user(?:=|\s+)|-[up]\s*|aws_(?:secret_access_key|session_token)\s+/
  const opener = new RegExp(`(?:${field.source}|${flag.source}|${argument.source})(["'])`, `gi`)
  let result = ``
  let match
  while ((match = opener.exec(text))) {
    const from = opener.lastIndex - 1
    let end = from + 1
    while (end < text.length && text[end] !== match[1]) {
      end += text[end] === `\\` ? 2 : 1
    }
    opener.lastIndex = end + 1
    // Leave complete single-line values to scrubCommand, which knows e.g. Docker port flags.
    if (end < start || (end < text.length && !text.slice(from, end).includes(`\n`))) continue
    result += text.slice(start, from) + `<REDACTED>`
    start = end + 1
  }
  return result + text.slice(start)
}

/**
 * Reserve room for the entire tail by keeping just the ends of nonblank context lines.
 * If the cut falls inside a private key, restart the key at the cut so it stays masked.
 */
function maskWindow(lines: string[], cut: number): string[] {
  const length = lines.slice(cut).join(`\n`).length
  if (length > SCRUB_CHARS) return [`<REDACTED>`]
  const text = lines.join(`\n`)
  const tail = maskQuotedTail(text, text.length - length)
  if (!cut) return scrubCommand(tail).split(`\n`)

  const lastKey = [...text.slice(0, text.length - length).matchAll(PEM_LINE)].at(-1)
  if (lastKey?.[1] === `BEGIN`) {
    const key = lastKey[0] + tail
    return key.length > SCRUB_CHARS ? [`<REDACTED>`] : scrubCommand(key).split(`\n`)
  }
  const context: string[] = []
  const limit = Math.floor((SCRUB_CHARS - MAX_CHARS) / CONTEXT_LINES) - 1
  for (let i = cut - 1; i >= 0 && context.length < CONTEXT_LINES; i--) {
    const line = lines[i].trim().replace(/\s+/g, ` `)
    if (!line) continue
    // A long command can lose the tool name that makes -p a password flag.
    context.unshift(line.length > limit && line.endsWith(` -p`) ? `sshpass -p` : line.slice(-limit))
  }
  const prefix = context.join(`\n`)
  const window = `${prefix}\n${tail}`
  if (window.length > SCRUB_CHARS) return [`<REDACTED>`]
  // Masks collapse lines. Count the masked prefix from the front so collapsed tail lines
  // cannot bring discarded context back into the published output.
  return scrubCommand(window).split(`\n`).slice(scrubCommand(prefix).split(`\n`).length)
}

/**
 * Keep the end of each stream under one line and character limit. Give either stream the space
 * the other leaves free so warnings cannot displace a test run's summary.
 *
 * Masking the whole text would lose the end, because `scrubCommand` keeps only its first
 * {@link SCRUB_CHARS} characters. Masking only the kept lines would leak a secret split by the cut:
 * several masks match a name on one line and its value on a later one (`password:`, `Bearer`,
 * `--token`, `-u`, `-p`, `aws configure set`), and a private key spans many lines. So the masked
 * window also holds the lines just before the cut (see {@link maskWindow}), and only lines of the
 * masked result are kept. Cutting masked text is always safe.
 */
export function tailOutput(
  stdout: string,
  stderr = ``,
  options?: { maxLines?: number; maxChars?: number; showLineCount?: boolean },
): string {
  const maxLines = options?.maxLines ?? MAX_LINES
  const maxChars = options?.maxChars ?? MAX_CHARS
  const showLineCount = options?.showLineCount ?? false
  let truncated = false
  function maskedTail(text: string, context: string[]) {
    if (!text) return []
    const lines = [...context, ...text.split(`\n`)]
    let cut = Math.max(context.length, lines.length - maxLines)
    while (cut < lines.length - 1 && lines.slice(cut).join(`\n`).length > maxChars) cut++
    if (cut > context.length || text.length > maxChars) truncated = true
    const masked = maskWindow(lines, cut)
    return masked.length ? masked : [`<REDACTED>`]
  }

  stdout = stdout.trimEnd()
  stderr = stderr.trimEnd()
  const totalLines = (stdout ? stdout.split(`\n`).length : 0) +
    (stderr ? stderr.split(`\n`).length : 0)
  const outLines = maskedTail(stdout, [])
  // Include stdout as masking context before inserting the heading, which could consume a mask.
  const errLines = maskedTail(stderr, stdout && stderr ? stdout.split(`\n`) : [])
  const separator = stderr ? (stdout ? `\nstderr:\n` : `stderr:\n`) : ``
  // Drop whole lines from the larger stream first. Only split a line after masking it.
  const lineLimit = stderr ? Math.max(1, maxLines - 1) : maxLines
  const charLimit = Math.max(1, maxChars - separator.length)
  while (outLines.length + errLines.length > lineLimit) {
    truncated = true
    const longer = outLines.length > errLines.length ? outLines : errLines
    longer.shift()
  }
  const outLength = outLines.join(`\n`).length
  const errLength = errLines.join(`\n`).length
  if (outLength + errLength > charLimit) truncated = true
  const share = Math.max(charLimit - errLength, Math.min(outLength, Math.ceil(charLimit / 2)))
  function fit(lines: string[], limit: number) {
    while (lines.length > 1 && lines.join(`\n`).length > limit) lines.shift()
    return lines.join(`\n`).slice(-limit)
  }
  const out = fit(outLines, share) + separator + fit(errLines, charLimit - share)
  if (!truncated) return out
  const count = showLineCount ? ` (${totalLines} ${totalLines === 1 ? `line` : `lines`} total)` : ``
  return `… cut to the last ${maxLines} lines or ${maxChars} characters${count}\n${out}`
}

/** Combine trimmed stdout and stderr for storage in the run's private output folder. */
function formatFullOutput(stdout: string, stderr: string): string {
  const out = stdout.trimEnd()
  const err = stderr.trimEnd()
  if (out && err) return `${out}\nstderr:\n${err}`
  if (err) return `stderr:\n${err}`
  return out
}

/** Safe `.log` file name for a fact's saved output under `facts-output/`. */
export function factOutputFileName(name: string, index: number): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, `-`)
    .replace(/\.{2,}/g, `-`)
    .replace(/^[-.]+|[-.]+$/g, ``)
    .slice(0, 60)
    .replace(/^[-.]+|[-.]+$/g, ``) || `fact`
  return index > 0 ? `${clean}-${index + 1}.log` : `${clean}.log`
}

/** The longest run of backticks in `text`. */
function longestTicks(text: string): number {
  return Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
}

/** `text` as inline code whatever backticks it holds. */
function inline(text: string): string {
  const ticks = `\``.repeat(longestTicks(text) + 1)
  return `${ticks} ${text} ${ticks}`
}

/** One fact's section of the block: name, command, status and its output in a fence. */
export function renderFact(fact: FactResult): string {
  const { argv } = factCommand(fact)
  const emptyText = !fact.expectsNothing && !fact.unproven && directCheck(fact) &&
      argv[0] === `deno` && argv[1] === `check`
    ? `exit 0, no output`
    : `(no output)`
  const output = defuse(fact.output) || emptyText
  const fence = `\``.repeat(Math.max(3, longestTicks(output) + 1))
  const command = defuse(scrubCommand(fact.command))
  return `**${defuse(fact.name)}** · ${inline(command)} · ${fact.status}\n\n` +
    `${fence}text\n${output}\n${fence}`
}

/** The whole block, markers included, for the facts run at `head`. */
export function renderBlock(sections: string[], head: string): string {
  return `${BEGIN}\n## Facts\n\nChecks validated at \`${head}\`. Reused checks name the tested commit ` +
    `(\`deno task engine:facts\`); passed checks keep their last ${PASS_MAX_LINES} lines; ` +
    `failures keep up to ${MAX_LINES}.\n\n${sections.join(`\n\n`)}\n${END}`
}

/** Where `marker` stands as a whole line of `body`, so a sentence that names it does not count. */
function markerLines(body: string, marker: string): number[] {
  return [...body.matchAll(new RegExp(`^${marker}$`, `gm`))].map((m) => m.index)
}

/**
 * `body` with its Facts block replaced by `block`, or `block` appended when it has none. A marker
 * counts only as a whole line. Throws when the markers are not exactly one {@link BEGIN} line
 * followed by one {@link END} line.
 */
export function replaceBlock(body: string, block: string): string {
  const begins = markerLines(body, BEGIN)
  const ends = markerLines(body, END)
  if (begins.length === 0 && ends.length === 0) {
    if (!body) return `${block}\n`
    return `${body}${body.endsWith(`\n`) ? `\n` : `\n\n`}${block}\n`
  }
  if (begins.length !== 1 || ends.length !== 1 || ends[0] < begins[0]) {
    throw new Error(`the body's Facts markers are broken: want one ${BEGIN} line before one ${END}`)
  }
  return body.slice(0, begins[0]) + block + body.slice(ends[0] + END.length)
}

const SECTION = /^#{1,6}\s+(what changed|checks)\s*$/i
const HEADING = /^#{1,6}\s/
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+/
const OPENER = /^(\s*)(`{3,}|~{3,})/
const CLOSER = /^\s*(`{3,}|~{3,})\s*$/
const FACT_REF = /\(fact:([^()]*)\)/g
const COMMIT_LABEL = /\(at\s+([0-9a-f]{7,40})\s*\)/gi

/** The spaces before the first character of `line`. */
const indentOf = (line: string): number => line.length - line.trimStart().length

/** `text` with each inline code span (N backticks to the next run of exactly N) blanked out. */
function withoutInlineCode(text: string): string {
  const runs = [...text.matchAll(/`+/g)]
  // closer[k]: the next run after run k with the same length, found in one backward pass.
  const closer: (number | undefined)[] = []
  const lastOfLength = new Map<number, number>()
  for (let k = runs.length - 1; k >= 0; k--) {
    closer[k] = lastOfLength.get(runs[k][0].length)
    lastOfLength.set(runs[k][0].length, k)
  }
  let out = ``
  let at = 0
  for (let k = 0; k < runs.length; k++) {
    const end = closer[k]
    if (end === undefined) continue
    out += `${text.slice(at, runs[k].index)} `
    at = runs[end].index + runs[end][0].length
    k = end
  }
  return out + text.slice(at)
}

/** Use the same command for claim validation and execution, including the slot wrapper. */
function factCommand(fact: Fact) {
  const script = fact.argv[0] === `bash` ? 1 : 0
  const command = fact.argv[script + 1]
  const wrapped = command && command !== `--slots` &&
    fact.argv[script].replace(/^\.\//, ``) === `infra/scripts/heavy.sh`
  const prefix = wrapped ? fact.argv.slice(0, script + 1) : undefined
  const argv = prefix ? fact.argv.slice(prefix.length) : fact.argv
  const task = (argv[0] === `deno` && argv[1] === `task`) ||
      (argv[0] === `bun` && argv[1] === `run`)
    ? argv[2]
    : undefined
  return { argv, prefix, task }
}

/**
 * Python and TypeScript check tools, found by the last segment of the program's path: `checks` says
 * whether the arguments run a check, `info` holds those that only print information or pass without
 * checking anything, and `flag` spells an argument the way the two compare it.
 */
const TOOLS = new Map(
  Object.entries({
    pytest: {
      checks: (_args: string[], _raw: string[]) => true,
      info: `--version -V --collect-only --collectonly --co --fixtures --funcargs ` +
        `--fixtures-per-test --markers --setup-plan --setupplan --setup-only --setuponly --cache-show`,
    },
    ruff: {
      checks: ([action, ...args]: string[], _raw: string[]) =>
        // A bundle such as `-ve` can hide `-e` or `-h`, so short flags must be written separately.
        !args.some((arg) => /^-[^-]./.test(arg)) &&
        ((action === `check` && !args.includes(`--diff`)) ||
          (action === `format` && args.includes(`--check`))),
      info: `--version -V --show-files --show-settings --exit-zero -e --fix-only --add-noqa ` +
        `--add-ignore`,
    },
    tsc: {
      checks: (args: string[], _raw: string[]) =>
        args.includes(`--noemit`) &&
        !args.some((arg, i) => arg === `--noemit` && [`false`, `null`].includes(args[i + 1])),
      info:
        `--version --v --init --showconfig --listfilesonly --all --help --h --? --nocheck --clean ` +
        `--dry --d`,
      // tsc ignores the case of an option name and takes one dash or two.
      flag: (arg: string) =>
        arg.startsWith(`-`) ? `--${arg.replace(/^-+/, ``).toLowerCase()}` : arg,
    },
    vitest: {
      checks: ([action]: string[], _raw: string[]) => action === `run`,
      info: `--version -v --passWithNoTests --pass-with-no-tests --changed`,
    },
    oxlint: {
      checks: (_args: string[], raw: string[]) =>
        !raw.some((arg) =>
          /^-[^-][^=]/.test(arg) || arg.startsWith(`--fix`) || /^(-f|--format)=files$/i.test(arg)
        ) &&
        !raw.some((arg, i) =>
          (arg === `-f` || arg === `--format`) && raw[i + 1]?.toLowerCase() === `files`
        ),
      info: `--silent --no-error-on-unmatched-pattern --init --rules --print-config --lsp ` +
        `--version -V`,
    },
    dprint: {
      checks: ([action, ...args]: string[], _raw: string[]) =>
        action === `check` && !args.some((arg) => /^-[^-][^=]/.test(arg)),
      info: `--allow-no-files --staged --dirty --version -v -V`,
    },
  }).map(([name, { info, ...tool }]) => [name, {
    flag: (arg: string) => arg.split(`=`)[0],
    ...tool,
    info: new Set(info.split(` `)),
  }]),
)

const BUN_TEST_REFUSED = new Set([
  `--pass-with-no-tests`,
  `--changed`,
  `--only`,
  `--shard`,
  `-u`,
  `--update-snapshots`,
  `--version`,
  `-v`,
  `-V`,
])

/** The programs {@link directCheck} accepts, as a refusal names them. */
const ACCEPTED =
  `deno, go, cargo, npm test, bun run, bun test, pytest, ruff check, ruff format --check, ` +
  `tsc --noEmit, vitest run, oxlint, dprint check`

/** `.venv/bin/pytest` is `pytest`. */
const toolName = (program: string): string => program.slice(program.lastIndexOf(`/`) + 1)

/** Only a direct check can establish which revision produced a result. */
function directCheck(fact: Fact): boolean {
  if (fact.expectsNothing || fact.argv.some((arg) => arg === `--help` || arg === `-h`)) return false
  const { argv: [program, ...rest], task } = factCommand(fact)
  if (task) return CHECK_TASKS.has(task)
  const tool = TOOLS.get(toolName(program))
  if (tool) {
    const args = rest.map(tool.flag)
    return tool.checks(args, rest) && !args.some((arg) => tool.info.has(arg))
  }
  const [action, ...args] = rest
  if (program === `deno`) {
    return [`test`, `lint`, `check`].includes(action) ||
      (action === `fmt` && args.includes(`--check`))
  }
  if (program === `bun`) {
    return action === `test` &&
      !args.some((raw) => /^-[^-]./.test(raw) || BUN_TEST_REFUSED.has(raw.split(`=`)[0]))
  }
  return (program === `go` && [`test`, `vet`].includes(action)) ||
    (program === `cargo` && [`test`, `check`, `clippy`].includes(action)) ||
    (program === `npm` && action === `test`)
}

/**
 * What a reviewer would reject in the "What changed" and "Checks" sections of `body`, one text per
 * problem (none: fine). Every list item there must carry `(fact: <name>)` for a name in `facts`, or
 * `(fact: none)` under "What changed"; a Checks item may not say `(fact: none)`, and must also carry
 * `(at <sha>)`, a prefix of `head`. A section runs to the next heading. The Facts block, fenced
 * code and inline code are skipped; a fence closes only on its own character, as long as its opener.
 * An item goes on past blank lines while the next line is indented under its marker, and a fenced
 * block indented under it does not end it. Cost is linear in the text.
 */
export function checkClaims(body: string, facts: Fact[], head: string): string[] {
  const names = new Set(facts.map((fact) => fact.name))
  const indirect = new Set(facts.filter((fact) => !directCheck(fact)).map((fact) => fact.name))
  const bullets: { section: string; lines: string[] }[] = []
  let section = ``
  let bullet: (typeof bullets)[number] | null = null
  let bulletIndent = 0
  let blank = false
  let fence: { char: string; length: number } | null = null
  for (const line of replaceBlock(body, ``).split(/\r?\n/)) {
    if (fence) {
      const close = CLOSER.exec(line)?.[1]
      if (close && close[0] === fence.char && close.length >= fence.length) fence = null
      continue
    }
    const open = OPENER.exec(line)
    if (open) {
      fence = { char: open[2][0], length: open[2].length }
      if (!bullet || open[1].length <= bulletIndent) bullet = null
      blank = false
    } else if (HEADING.test(line)) {
      const name = SECTION.exec(line)?.[1].toLowerCase() ?? ``
      section = name && name[0].toUpperCase() + name.slice(1)
      bullet = null
    } else if (!section) continue
    else if (!line.trim()) blank = true
    else if (ITEM.test(line)) {
      bullets.push(bullet = { section, lines: [line] })
      bulletIndent = indentOf(line)
      blank = false
    } else {
      if (blank && indentOf(line) <= bulletIndent) bullet = null
      bullet?.lines.push(line)
      blank = false
    }
  }
  const problems: string[] = []
  for (const { section, lines } of bullets) {
    const text = withoutInlineCode(lines.join(` `))
    const first = lines[0].trim()
    const said = `${section}: "${first.length > 80 ? `${first.slice(0, 79)}…` : first}"`
    const refs = [...text.matchAll(FACT_REF)].map((m) => m[1].trim())
    if (!refs.length) problems.push(`${said} names no fact`)
    for (const ref of refs) {
      if (ref !== `none` && !names.has(ref)) {
        problems.push(`${said} names ${ref}, not in the facts file`)
      } else if (section === `Checks` && indirect.has(ref)) {
        problems.push(`${said}: ${ref} must run a check directly: ${ACCEPTED}`)
      }
    }
    if (section !== `Checks`) continue
    if (refs.includes(`none`)) {
      problems.push(`${said} says (fact: none): name a fact that runs the check directly`)
    }
    const labels = [...text.matchAll(COMMIT_LABEL)].map((m) => m[1].toLowerCase())
    if (!labels.length) problems.push(`${said} has no (at <short head>) label`)
    for (const label of labels) {
      if (!head.startsWith(label)) {
        problems.push(`${said} ran at ${label}, the head is ${head.slice(0, 7)}`)
      }
    }
  }
  return problems
}

/**
 * Why the run `out` of `fact` proves nothing, or undefined when it does. A command that did not
 * finish (`timedOut`, killed, not started) never proves anything, marked or not. Empty output
 * proves nothing either, except from an accepted `tsc --noEmit`, `deno check`, `oxlint` or
 * `dprint check`, which may print nothing on success.
 */
function unproven(
  fact: Fact,
  out: RunCommandResult,
  timedOut: boolean,
  status: string,
): string | undefined {
  if (timedOut || out.signal || out.error) return status
  const failed = out.code !== 0
  const printed = stripEscapes(out.stdout + out.stderr).trim() !== ``
  if (fact.expectsNothing) {
    return !failed && printed ? `exit 0 with output, though marked "!"` : undefined
  }
  if (failed) return status
  const { argv } = factCommand(fact)
  const tool = toolName(argv[0])
  const silentPass = directCheck(fact) &&
    (tool === `tsc` || tool === `oxlint` || tool === `dprint` ||
      (argv[0] === `deno` && argv[1] === `check`))
  return printed || silentPass ? undefined : `exit 0, no output`
}

/** Runs `fact` in `cwd` and records its status, combined output and whether it proves anything. */
export async function runFact(fact: Fact, cwd: string, deps: FactsDeps): Promise<FactResult> {
  const { argv, prefix, task } = factCommand(fact)
  const heavy = task && SLOT_TASKS.has(task)
  // Integration groups have a 2700s ceiling of their own.
  const runMs = deps.factTimeoutMs ??
    (heavy || task === `test:integration` ? 3_000_000 : FACT_TIMEOUT_MS)
  const slot = prefix || heavy ? { seconds: runMs / 1000, prefix } : undefined
  const ms = runMs + (slot ? SLOT_WAIT_MS : 0)
  const timeout = AbortSignal.timeout(ms)
  const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout
  const slow = !!slot || task === `test:integration`
  const out = await deps.exec(argv, { cwd, signal, clean: true, slot, slow })
  const timedOut = timeout.aborted || (!!slot && out.code === 75) ||
    (slow && [124, 137].includes(out.code))
  // The supervising shell reports signals as 128 + the signal number. Neither such a status
  // nor a GNU timeout launch failure can prove an expected failure.
  const reserved = slow &&
    ([125, 126, 127].includes(out.code) || (out.code > 128 && out.code <= 192))
  // A command that trapped the timeout's signal exits by itself, so the signal alone does not tell.
  const status = timeout.aborted
    ? `timed out after ${ms / 1000} s`
    : timedOut
    ? out.code === 75 ? `timed out waiting for a slot` : `timed out (exit ${out.code})`
    : out.signal
    ? `killed by ${out.signal}`
    : out.error
    ? `did not start: ${out.error}`
    : `exit ${out.code}`
  const passed = !timedOut && !out.signal && !out.error && out.code === 0
  const cleanStdout = stripEscapes(out.stdout)
  const cleanStderr = out.error ? `` : stripEscapes(out.stderr)
  return {
    ...fact,
    timedOut,
    status,
    output: passed
      ? tailOutput(cleanStdout, cleanStderr, {
        maxLines: PASS_MAX_LINES,
        maxChars: PASS_MAX_CHARS,
        showLineCount: true,
      })
      : tailOutput(cleanStdout, cleanStderr),
    fullOutput: formatFullOutput(cleanStdout, cleanStderr),
    unproven: reserved ? status : unproven(fact, out, timedOut, status),
  }
}

/** The command's outcome: what it prints and its exit code. */
export interface FactsOutcome {
  code: number
  text: string
}

/** Runs `argv` as a step that must succeed, answering its stdout trimmed; throws naming it. */
async function step(deps: FactsDeps, argv: string[], cwd?: string): Promise<string> {
  const out = await deps.exec(argv, { cwd, signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })
  if (!out.success) {
    throw new Error(
      `${argv.slice(0, 3).join(` `)} failed: ${(out.stderr || out.error || ``).trim()}`,
    )
  }
  return out.stdout.trim()
}

/** The PR's author, head and body, read with the GitHub REST API. */
async function viewPull(deps: FactsDeps, pr: number, repo: string) {
  const json = await step(deps, [`gh`, `api`, `repos/${repo}/pulls/${pr}`])
  const pull = Pull(JSON.parse(json))
  if (pull instanceof type.errors) {
    throw new Error(`gh api repos/${repo}/pulls/${pr}: ${pull.summary}`)
  }
  return { author: pull.user.login, head: pull.head.sha, body: pull.body ?? `` }
}

/** Parses the arguments; answers null when they are not {@link USAGE}. */
function parseArgs(args: string[]): { pr: number; file: string; worktree?: string } | null {
  const rest = [...args]
  let worktree: string | undefined
  const at = rest.indexOf(`--worktree`)
  if (at >= 0) {
    worktree = rest[at + 1]
    if (!worktree) return null
    rest.splice(at, 2)
  }
  const [pr, file, ...extra] = rest
  if (!pr || !/^[1-9]\d*$/.test(pr) || !file || extra.length) return null
  return { pr: Number(pr), file, worktree }
}

const Revision = type(/^[a-f0-9]{40}$/)
const Snapshot = type({
  head: Revision,
  "retryBody?": `string`,
  proofs: type({ key: `string`, section: `string`, tested: Revision }).array(),
})

// Whole unit runs read every guide and the root README. Only scoped queue tests avoid those.
const CHECK =
  /^deno task (?:ts:check|test:integration(?: tests\/integration\/[\w-]+\.integration\.test\.ts)*|test(?: libs\/server\/engine-queue\/[\w-]+\.test\.ts)+)$/

/** Bind a single-use snapshot to the checkout and PR, discarding damaged or unrelated data. */
async function takeProofs(
  retry: ReturnType<FactsDeps[`retry`]>,
  scope: string,
  repo: string,
  deps: FactsDeps,
  tree: string,
  head: string,
  body: string,
) {
  try {
    const text = await retry.take()
    if (text) {
      const payload = text.slice(64)
      if (await sha256Hex(scope + payload) === text.slice(0, 64)) {
        const saved = Snapshot(JSON.parse(payload))
        if (saved instanceof type.errors) return
        const same = saved.head === head
        if (same) {
          if (saved.retryBody !== await sha256Hex(body)) return
        } else {
          if (repo !== ownerRepo(`issuemill`) || Revision(head) instanceof type.errors) return
          const diff = await deps.exec([
            `git`,
            `-C`,
            tree,
            `diff`,
            `--no-renames`,
            `--name-only`,
            `-z`,
            saved.head,
            head,
            `--`,
          ], { signal: AbortSignal.timeout(STEP_TIMEOUT_MS) })
          if (!diff.success || !diff.stdout.endsWith(`\0`)) return
          const files = diff.stdout.slice(0, -1).split(`\0`)
          if (!files.every((path) => /^(?:README|docs\/(?:[\w-]+\/)*[\w-]+)\.md$/.test(path))) {
            return
          }
        }
        return { same, byKey: new Map(saved.proofs.map((p) => [p.key, p])) }
      }
    }
  } catch {
    // An unavailable cache only costs a fresh run.
  }
}

const BUN_PACKAGE_MANAGER = /^bun@([^\s+]+)(?:\+[^\s]+)?$/

/**
 * Checks the host's `bun --version` against `package.json`'s `packageManager` when it pins Bun.
 * Returns a refusal reason on mismatch or failed probe, or null when no check applies or it matches.
 */
async function checkBunVersion(tree: string, deps: FactsDeps): Promise<string | null> {
  const pkgText = await deps.readOptionalText?.(`${tree}/package.json`)
  if (!pkgText) return null
  let pkg: unknown
  try {
    pkg = JSON.parse(pkgText)
  } catch {
    return null
  }
  if (!pkg || typeof pkg !== `object` || Array.isArray(pkg)) return null
  const pm = (pkg as Record<string, unknown>).packageManager
  if (typeof pm !== `string`) return null
  const match = BUN_PACKAGE_MANAGER.exec(pm)
  if (!match) return null
  const expected = match[1]
  const out = await deps.exec([`bun`, `--version`], {
    cwd: tree,
    clean: true,
    signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
  })
  const actual = out.stdout.trim()
  if (!out.success || !actual) {
    const why = (out.stderr || out.error || `exit ${out.code}`).trim()
    return `package.json requires bun@${expected}, but bun --version failed: ${why}`
  }
  if (actual !== expected) {
    return `package.json requires bun@${expected}, host has bun ${actual}`
  }
  return null
}

/**
 * Runs the facts of `<facts-file>` for PR `<pr>` and writes them into its body. Refuses, writing
 * nothing, when the file is tracked in the worktree, the PR's author is not the owner (`ENGINE_OWNER`), the
 * worktree's HEAD is not the PR's head or has uncommitted changes, the markers are broken, a
 * "What changed" or "Checks" bullet is unbacked or stale ({@link checkClaims}), the secret scan
 * flags a fact, a fact proves nothing (every fact is checked first; each bad one is named with its
 * status, never its output), or the PR changed while the facts ran.
 */
export async function main(args: string[], deps: FactsDeps): Promise<FactsOutcome> {
  const parsed = parseArgs(args)
  if (!parsed) return { code: 1, text: USAGE }
  const { pr } = parsed
  const file = resolve(deps.cwd, parsed.file)
  const tree = resolve(deps.cwd, parsed.worktree ?? `.`)
  const refuse = (reason: string) => ({ code: 1, text: `facts not written: ${reason}` })
  let bodyFile: string | null = null
  try {
    const facts = parseFacts(await deps.readText(file))
    const tracked = await deps.exec(
      [`git`, `-C`, tree, `ls-files`, `--error-unmatch`, `--`, file],
      {
        signal: AbortSignal.timeout(STEP_TIMEOUT_MS),
      },
    )
    if (tracked.success) return refuse(`${file} is tracked in the worktree; keep it local`)
    const repo = await step(
      deps,
      [`gh`, `api`, `repos/{owner}/{repo}`, `--jq`, `.full_name`],
      tree,
    )
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
      throw new Error(`gh api repos/{owner}/{repo}: expected owner/repo, got ${repo}`)
    }
    const pull = await viewPull(deps, pr, repo)
    if (pull.author !== install().owner) {
      return refuse(`${repo}#${pr} is by ${pull.author}, not ${install().owner}`)
    }
    const head = pull.head
    const checkTree = async () => {
      const current = await step(deps, [`git`, `-C`, tree, `rev-parse`, `HEAD`])
      if (current !== head) {
        throw new Error(`the worktree is at ${current}, the PR's head is ${head}`)
      }
      const dirty = await step(deps, [`git`, `-C`, tree, `status`, `--porcelain`, `-uno`])
      if (dirty) throw new Error(`the worktree has uncommitted changes`)
    }
    await checkTree()
    const bad = checkClaims(pull.body, facts, head)
    if (bad.length) return refuse(`the body's claims need fixing:\n- ${bad.join(`\n- `)}`)
    const bunMismatch = await checkBunVersion(tree, deps)
    if (bunMismatch) return refuse(bunMismatch)

    const scope = JSON.stringify([7, repo, pr, tree, pull.author])
    const retry = deps.retry(pr)
    const saved = await takeProofs(retry, scope, repo, deps, tree, head, pull.body)
    const retryBody = await sha256Hex(pull.body)
    const save = async (savedProofs: typeof Snapshot.infer.proofs, bodyHash?: string) => {
      if (!savedProofs.length) return
      const payload = JSON.stringify({ head, retryBody: bodyHash, proofs: savedProofs })
      await retry.write(await sha256Hex(scope + payload) + payload).catch(() => {})
    }
    const clearRetry = () => retry.take().catch(() => {})
    const proofs: typeof Snapshot.infer.proofs = []
    const savedNames: string[] = []
    const sections: string[] = []
    const flagged: string[] = []
    const empty: string[] = []
    const occurrences = new Map<string, number>()
    const usedOutputs = new Set<string>()
    let timedOut = false
    for (const fact of facts) {
      if (deps.signal?.aborted) break
      const id = await sha256Hex(JSON.stringify([fact.name, fact.command]))
      const index = occurrences.get(id) ?? 0
      occurrences.set(id, index + 1)
      const key = `${id}:${index}`
      const cached = saved && (saved.same || CHECK.test(fact.command))
        ? saved.byKey.get(key)
        : undefined
      const { prefix, task } = factCommand(fact)
      const usesSlot = !!(prefix || (task && SLOT_TASKS.has(task)))
      let result: FactResult | undefined
      if (cached) {
        deps.log?.(
          cached.tested === head
            ? `fact ${fact.name}: reused`
            : `fact ${fact.name}: reused (tested at ${cached.tested.slice(0, 7)})`,
        )
      } else {
        deps.log?.(`fact ${fact.name}: start`)
        if (usesSlot) deps.log?.(`fact ${fact.name}: waiting for slot`)
        result = await runFact(fact, tree, deps)
        if (deps.signal?.aborted) {
          deps.log?.(`fact ${fact.name}: stopped`)
          break
        }
        deps.log?.(`fact ${fact.name}: ${result.status}`)
        if (result.fullOutput && deps.saveOutput) {
          let suffix = 0
          let fileName = factOutputFileName(fact.name, suffix)
          while (usedOutputs.has(fileName)) fileName = factOutputFileName(fact.name, ++suffix)
          usedOutputs.add(fileName)
          const savedPath = await deps.saveOutput(
            fileName,
            result.fullOutput,
          ).catch(() => null)
          if (savedPath) deps.log?.(`fact ${fact.name}: full output at ${savedPath}`)
        }
      }
      if (result?.timedOut) timedOut = true
      const section = result ? renderFact(result) : cached!.section
      const tested = cached?.tested ?? head
      const shown = tested === head
        ? section
        : section.replace(`\n\n`, ` · tested at ${tested} (reused)\n\n`)
      sections.push(shown)
      if (!await deps.scan(shown)) flagged.push(fact.name)
      else if (result?.unproven) empty.push(`${fact.name}: ${result.unproven}`)
      else {
        proofs.push({ key, section, tested })
        savedNames.push(fact.name)
        await save(proofs, retryBody)
      }
    }
    if (deps.signal?.aborted) {
      const msg = savedNames.length
        ? `stopped; saved proofs: ${savedNames.join(`, `)}`
        : `stopped; no saved proofs`
      deps.log?.(msg)
      return { code: 143, text: `facts not written: ${msg}` }
    }
    const now = await viewPull(deps, pr, repo)
    if (now.author !== pull.author || now.head !== head || now.body !== pull.body) {
      await clearRetry()
      return refuse(`${repo}#${pr} changed while the facts ran; run it again`)
    }
    try {
      await checkTree()
    } catch (error) {
      await clearRetry()
      throw error
    }
    if (timedOut) {
      if (!proofs.length) await clearRetry()
    } else if (flagged.length || empty.length) {
      await clearRetry()
    }
    if (flagged.length) return refuse(`the secret scan flagged: ${flagged.join(`, `)}`)
    if (empty.length) {
      return refuse(
        `these facts prove nothing (start the command with "! " when a failure or no output is ` +
          `expected):\n- ${empty.join(`\n- `)}`,
      )
    }

    bodyFile = await deps.writeTemp(
      JSON.stringify({ body: replaceBlock(pull.body, renderBlock(sections, head)) }),
    )
    await step(deps, [
      `gh`,
      `api`,
      `repos/${repo}/pulls/${pr}`,
      `--method`,
      `PATCH`,
      `--input`,
      bodyFile,
    ])
    const checkProofs = proofs.filter((_, i) => CHECK.test(facts[i].command))
    if (checkProofs.length) await save(checkProofs)
    else await clearRetry()
    return { code: 0, text: `facts written: ${facts.length} at ${head} to ${repo}#${pr}` }
  } catch (error) {
    return refuse((error as Error).message)
  } finally {
    if (bodyFile) await deps.remove(bodyFile).catch(() => {})
  }
}
