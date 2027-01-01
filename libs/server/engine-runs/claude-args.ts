/**
 * How the supervisor runs Claude Code for a run: the `claude -p` arguments, the hook that carries
 * a graceful stop and the owner's messages to the model, the hooks that hold a read run's
 * `WebFetch` to its allowed hosts and its filing to its allowed repositories, and the texts the
 * stop hook shows.
 *
 * @module
 */
import { dirname } from "@std/path"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { AGE_KEY, claudeCommand, RunMode } from "@domain/engine"
import { GATE_MARKER } from "@server/engine-queue/refs.ts"
import { type Harness, harnessArgs } from "./harness.ts"
import { GRACEFUL_STOP_SEC, HANDOFF_AT_SEC, type Run } from "./run.ts"

/** Tools a read-only run is refused, whatever `--allow` says. */
export const WRITE_TOOLS = [`Edit`, `Write`, `NotebookEdit`] as const

/**
 * Ways a read-only run could get a secret into the public text it files. `.env` files hold
 * secrets and the folder of {@link AGE_KEY} the key that decrypts the committed ones, so the run
 * may not read them, inside its folder (`**`) or anywhere else on the machine (`//**`); Claude Code
 * applies these rules to `Grep` and `Glob` too. And `gh` reads any file on disk with `--body-file`,
 * `-F` or `--recover`, so no command may carry one of those flags.
 */
export const SECRET_READS = [
  `Read(**/.env)`,
  `Read(**/.env.*)`,
  `Read(//**/.env)`,
  `Read(//**/.env.*)`,
  `Read(**/${dirname(AGE_KEY)}/**)`,
  `Read(//**/${dirname(AGE_KEY)}/**)`,
  `Bash(* --body-file*)`,
  `Bash(* -F*)`,
  `Bash(* --recover*)`,
] as const

/** Everything a read-only run is refused: {@link WRITE_TOOLS} and {@link SECRET_READS}. */
export const READ_RUN_REFUSED = [...WRITE_TOOLS, ...SECRET_READS] as const

/**
 * The allow rule that lets a read run edit files inside its own folder, and nowhere else: the
 * nightly docs run works in a copy without git, which code compares before anything is published
 * (`docs/engine-docs.md`). Only this exact rule, alone among the `Edit` rules, lifts the refusal.
 */
export const EDIT_OWN_FOLDER = `Edit(./**)`

/** Dot files and folders stay refused then: `.claude/settings.json` could hold a hook to run. */
const EDIT_DOT_FILES = `Edit(**/.*)`

/** What a read run with these allow rules is refused. */
function refusedTo(allow: readonly string[]): readonly string[] {
  const edits = allow.filter((rule) => /^\s*Edit\b/.test(rule))
  return edits.length > 0 && edits.every((rule) => rule === EDIT_OWN_FOLDER)
    ? READ_RUN_REFUSED.map((rule) => rule === `Edit` ? EDIT_DOT_FILES : rule)
    : READ_RUN_REFUSED
}

/**
 * The tools of a read run whose every allow rule is a file tool held to its own folder, else null.
 * Allow rules only approve a tool: without this list the run would still hold a shell, subagents
 * and the web, and the machine's own settings would approve more.
 */
function ownFolderTools(allow: readonly string[]): string[] | null {
  const tools = allow.map((rule) => /^(Read|Grep|Glob|Edit)\(\.\/\*\*\)$/.exec(rule)?.[1])
  return tools.length > 0 && tools.every((tool) => tool !== undefined) ? tools as string[] : null
}

/**
 * Tools no headless run can use, left out of a write or lead run so their schemas are not read on
 * each call: `Workflow` needs the owner's explicit opt-in, `ScheduleWakeup` serves `/loop`.
 */
export const UNUSABLE_TOOLS = [`Workflow`, `ScheduleWakeup`] as const

/**
 * What every run that may start agents (a write or lead run) is told, harness or not: a headless
 * run's background tasks are stopped 10 minutes after its last reply, so a subagent started in
 * the background dies unseen. Passed with `--append-system-prompt`, beside the harness's rules
 * file.
 */
export const HEADLESS_RULE = [
  `This run is headless (\`claude -p\`) and no one is watching it.`,
  `Call every subagent (the \`Agent\` tool) with \`run_in_background: false\` and wait for it.`,
  `To run lanes in parallel, put their \`Agent\` calls in one message.`,
  `Never \`SendMessage\` a finished subagent: that resumes it in the background.`,
  `The run ends when your last reply does, and background tasks still running 10 minutes after`,
  `it are stopped.`,
].join(`\n`)

/** `path` quoted for `sh`, so no character in it is read as shell syntax. */
export const quoted = (path: string) => `'${path.replaceAll(`'`, `'\\''`)}'`

/**
 * The hook of the owner's messages: prints each `*.msg` file of `messagesDir` on stderr in name
 * order (event ids are UUID v7, so oldest first) and renames it to `.read`, which is how the
 * supervisor learns it was shown. Exit code 2 hands the text to the model, once; with no file it
 * exits 0 without reading standard input.
 *
 * A subagent's call leaves every file for the lead: Claude Code (and Codex, by its input schema)
 * names it in a top-level `agent_id` of the input, before `tool_input`. Only that prefix is
 * matched, since the lead's own tool input or response may hold such a key.
 *
 * The supervisor writes each message to a `.tmp` name and renames it, so the hook sees only whole
 * files and never shares one with a writer. The text is only ever read by `cat`.
 */
export function messageHookCommand(messagesDir: string): string {
  return `d=${quoted(messagesDir)}; set -- "$d"/*.msg; [ -e "$1" ] || exit 0; ` +
    `sed 's/"tool_input":.*//' | grep -q '"agent_id":"' && exit 0; ` +
    `n=0; for m; do [ -e "$m" ] || continue; cat "$m" >&2; ` +
    `mv -f "$m" "\${m%.msg}.read" 2>/dev/null; n=1; done; ` +
    `[ $n = 0 ] || exit 2`
}

/**
 * Claude Code settings with two `PostToolUse` hooks, each plain `sh`, so a tool call costs no
 * extra process start: the stop flag, shown after every tool call while it exists, and the owner's
 * messages ({@link messageHookCommand}), each shown once. Exit code 2 hands the text, on stderr,
 * to the model.
 */
export function hookSettings(stopFlag: string, messagesDir: string) {
  const command = `f=${quoted(stopFlag)}; [ -e "$f" ] || exit 0; cat "$f" >&2; exit 2`
  const hooks = [
    { type: `command`, command },
    { type: `command`, command: messageHookCommand(messagesDir) },
  ]
  return { hooks: { PostToolUse: [{ matcher: `*`, hooks }] } }
}

/** An allow rule for `WebFetch` on one exact host, which it captures. */
const FETCH_RULE = /^WebFetch\(domain:([a-z0-9.-]+)\)$/

/**
 * The hook before a `WebFetch`: refuses, with exit 2 and a line on stderr, every url that does not
 * start `https://<host>/` or equal `https://<host>`. The rule alone is not enough, because Claude
 * Code also opens a built-in list of documentation hosts unasked. It matches the raw bytes of the
 * compact JSON on standard input, where a quote inside a string is `\"`, so no prompt or query can
 * forge the `url` key; anything else than these bytes is refused. Plain `sh`, as the other hooks.
 */
export function fetchHookCommand(hosts: readonly string[]): string {
  const patterns = hosts
    .flatMap((host) => [`"url":"https://${host}/`, `"url":"https://${host}"`])
    .map((pattern) => `-e ${quoted(pattern)}`)
  const urls = hosts.map((host) => `https://${host}`).join(`, `)
  const refusal = quoted(`WebFetch is refused: only ${urls} pages may be opened.`)
  return `grep -qF ${patterns.join(` `)} || { echo ${refusal} >&2; exit 2; }`
}

/** The `hooks` entry that holds `WebFetch` to `hosts` ({@link fetchHookCommand}). */
export function fetchHooks(hosts: readonly string[]) {
  const hooks = [{ type: `command`, command: fetchHookCommand(hosts) }]
  return { PreToolUse: [{ matcher: `WebFetch`, hooks }] }
}

/**
 * A daily or direction review's rule for filing in one `owner/repo` or `owner/*`, which it
 * captures. A rule that ends in `:*` instead does not match, so its run would file without
 * {@link filingHookCommand}.
 */
const FILING_RULE = /^Bash\(gh issue create --repo (\S+) \*\)$/

/**
 * The hook before a `Bash` call of a run that may file only in `repos`. The allow rules see only
 * how a command starts, while `gh` also honours a later `--repo` or `-R` and posts to whatever
 * repository an issue URL names. So a call passes when its command is, as a whole, one
 * `gh issue create` or `gh issue comment` in the form `refusal` below gives, with no text the shell
 * would expand, and no text holds {@link GATE_MARKER}, which merge on green would take for a passed
 * review; any other call whose letters spell one of the two is refused with exit 2; the rest is
 * left to the allow rules. It reads the raw bytes of the compact JSON on standard input, where a
 * quote inside a string is `\"`, so no description can forge the `command` key.
 */
export function filingHookCommand(repos: readonly string[]): string {
  const repo = repos
    .map((entry) => entry.replaceAll(`.`, `\\.`).replace(/\/\*$/, `/[A-Za-z0-9._-]+`)).join(`|`)
  // Both kinds of shell string, as JSON writes them: a newline is `\n`, a backslash `\\`.
  const single = String.raw`'([^'"\\]|\\[nrt"\\]|'\\\\'')*'`
  const double = String.raw`\\"([^"$\`\\]|\\[nrt]|\\\\\\")*\\"`
  const text = `(${single}|${double})`
  const label = `(${text}|[A-Za-z0-9][A-Za-z0-9._:/-]*)`
  const create = `create --repo (${repo})( --(title|body) ${text}| --label ${label})+`
  const comment = `comment --repo (${repo}) [0-9]+ --body ${text}`
  const refusal = `Filing is refused: run one command alone, ` +
    `gh issue create --repo R --title '…' --body '…' --label L or ` +
    `gh issue comment --repo R <number> --body '…', with R one of: ${repos.join(`, `)}. ` +
    `Quote the text inline: no $(…), heredoc or pipe, and no other flag or issue URL. ` +
    `The text may never hold ${GATE_MARKER}.`
  const accepted = quoted(`"command":"gh issue (${create}|${comment})"`)
  // Ignore category C as engine:issue does, including the controls allowed as JSON escapes.
  // A literal backslash is doubled in JSON, so it cannot match the gap before the next letter.
  const marker = [...GATE_MARKER].join(String.raw`(?:\p{C}|\\[nrt])*+`)
  return `export LC_ALL=C; i=$(cat); if printf %s "$i" | grep -qE ${accepted}; then ` +
    `printf %s "$i" | LC_ALL=C.UTF-8 grep -qP ${quoted(marker)}; [ "$?" = 1 ] && exit 0; fi; ` +
    // An escaped backslash goes first, so the `n` of a shell `\n` stays a letter.
    `printf %s "$i" | sed 's/\\\\[nrt\\]//g' | tr -cd a-z | ` +
    `grep -qE 'ghissue(create|comment)' || exit 0; echo ${quoted(refusal)} >&2; exit 2`
}

/**
 * {@link hookSettings}, plus, for a read run, {@link fetchHooks} when its `allow` names fetch hosts
 * and {@link filingHookCommand} when it holds a review's filing rules.
 */
function runSettings(run: Run, stopFlag: string, messagesDir: string) {
  const { hooks } = hookSettings(stopFlag, messagesDir)
  const captured = (rule: RegExp) =>
    run.mode === RunMode.Read ? run.allow.flatMap((entry) => rule.exec(entry)?.[1] ?? []) : []
  const hosts = captured(FETCH_RULE)
  const repos = captured(FILING_RULE)
  const PreToolUse = [
    ...(hosts.length ? fetchHooks(hosts).PreToolUse : []),
    ...(repos.length
      ? [{ matcher: `Bash`, hooks: [{ type: `command`, command: filingHookCommand(repos) }] }]
      : []),
  ]
  return { hooks: PreToolUse.length ? { ...hooks, PreToolUse } : hooks }
}

/**
 * The `claude` command line of a run; the brief comes on standard input. The run id is the
 * session id, so the transcript is found by the run's id. A run that resumes another
 * (`resumeId`) continues that run's session forked under its own id, so the rule holds for it too.
 * `harness` adds the installation's agents and rules ({@link harnessArgs}); `null` adds nothing.
 * A write or lead run gets {@link HEADLESS_RULE}, harness or not, and refuses
 * {@link UNUSABLE_TOOLS}. A planning run gets no built-in tool, whatever its other fields say: its
 * brief holds all it reads. A read run keeps the read
 * tools, which `dontAsk` allows by default, and what the machine's settings allow, except what
 * {@link refusedTo} refuses. With `noTools`, `--tools ""` gives it no built-in tool at all. When
 * all it may use are file tools in its own folder ({@link ownFolderTools}), it gets those tools
 * and none of the machine's settings, rules or MCP servers. A read run with
 * `imageDir` may also read that folder; one with `noTools` too gets `Read` alone, and its own
 * checkout (`cwd`) and Claude Code's saved sessions are refused.
 */
export function claudeArgs(
  run: Run,
  stopFlag: string,
  messagesDir: string,
  harness: Harness | null,
  apiKey = false,
): string[] {
  const args = [
    ...claudeCommand(run.account, apiKey),
    `-p`,
    `--output-format`,
    `stream-json`,
    `--verbose`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    run.model,
    `--effort`,
    run.effort,
    `--max-turns`,
    String(run.maxTurns),
    `--max-budget-usd`,
    String(run.budgetMicros / 1_000_000),
    `--name`,
    run.name,
    `--session-id`,
    run.id,
    `--settings`,
    JSON.stringify(runSettings(run, stopFlag, messagesDir)),
  ]
  if (run.resumeId) args.push(`--resume`, run.resumeId, `--fork-session`)
  if (run.mode === RunMode.Plan) {
    args.push(`--permission-mode`, `dontAsk`, `--permission-prompts`, `none`, `--tools`, ``)
    args.push(`--setting-sources`, ``, `--strict-mcp-config`)
    args.push(`--disallowedTools`, ...READ_RUN_REFUSED)
  } else if (run.mode === RunMode.Read) {
    args.push(`--permission-mode`, `dontAsk`, `--permission-prompts`, `none`)
    if (run.allow.length > 0) args.push(`--allowedTools`, ...run.allow)
    if (run.noTools) {
      // Drop user/project settings and MCP servers too; keep `--settings` stop/message hooks.
      args.push(
        `--tools`,
        run.imageDir ? `Read` : ``,
        `--setting-sources`,
        ``,
        `--strict-mcp-config`,
      )
    }
    const tools = run.noTools ? null : ownFolderTools(run.allow)
    if (tools) {
      // Not `--safe-mode`: it also drops the hooks of `--settings`, and with them the stop flag.
      args.push(`--tools`, tools.join(`,`), `--setting-sources`, ``, `--strict-mcp-config`)
    }
    if (run.imageDir) args.push(`--add-dir`, run.imageDir)
    args.push(`--disallowedTools`, ...refusedTo(run.allow))
    // `cwd` is absolute, so the rule starts `//`: Claude Code's form for a path from the root.
    // Claude Code lets `Read` open its saved sessions of the same `cwd` unasked: other chats' too.
    if (run.noTools && run.imageDir) {
      args.push(`Read(/${run.cwd}/**)`, `Read(~/.claude/projects/**)`)
    }
  } else {
    args.push(
      `--permission-mode`,
      `bypassPermissions`,
      `--disallowedTools`,
      ...UNUSABLE_TOOLS,
      `--append-system-prompt`,
      HEADLESS_RULE,
    )
  }
  args.push(...harnessArgs(run.mode, harness))
  return args
}

/** What a graceful stop's flag file tells the run, shown after each of its tool calls. */
export function wrapUpText(at: Date): string {
  return [
    `A graceful stop of this run was asked at ${at.toISOString()}. Start no new work.`,
    `Commit and push the work in progress, if any, then end with status parked and a full handoff.`,
    `After ${GRACEFUL_STOP_SEC / 60} minutes the run is stopped at once.`,
  ].join(`\n`)
}

/**
 * What the wrap-up request's flag file tells the run, shown after each of its tool calls: it was
 * sent at `at`, and the run is cut at `deadline`, frozen time added.
 */
export function deadlineWrapText(at: Date, deadline: Date): string {
  return [
    `This run's deadline is near: it was asked to wrap up at ${at.toISOString()}.`,
    `Start no new work.`,
    `Commit and push the work in progress, if any, comment on the issue (starting <!-- agent -->)`,
    `with what is done and left, and end with status parked and a full handoff.`,
    `The run is cut at ${deadline.toISOString()}.`,
  ].join(`\n`)
}

/** What the handoff nudge's flag file tells the run, shown after each of its tool calls. */
export function handoffText(at: Date): string {
  return [
    `This run passed ${HANDOFF_AT_SEC / 60} minutes at ${at.toISOString()}.`,
    `A subagent: ignore this and finish your task.`,
    `A lead: let the step in hand finish (a running subagent, a merge whose gate passed with green`,
    `checks), but start no new subagent or review round. Then commit and push the work in`,
    `progress, comment on the issue (starting <!-- agent -->) with what is done and left, and end`,
    `with status parked and a full handoff. If the issue needs more than one run, the handoff`,
    `names its split into steps.`,
  ].join(`\n`)
}
