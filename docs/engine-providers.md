# Engine providers

A run starts one coding agent: Claude Code, OpenAI's Codex CLI or Google's Antigravity CLI. Each
account on the host is signed in to one of them, and a run starts its account's agent. Everything the engine knows of
one agent's CLI lives in one `Agent` (`libs/server/engine-runs/agent.ts`): its command line, its
sign-in, what its stream says (the tool calls the run made included), and its limits. The supervisor, the ingest and `finish` reach the
CLI only through it. [engine-runs.md](engine-runs.md) describes a run itself.

| Provider    | `provider` | Sign-in on the host                              | Handed to the child as                           |
| ----------- | ---------- | ------------------------------------------------ | ------------------------------------------------ |
| Claude Code | 1          | `~/.config/claude-<name>/token` or `.../api-key` | `claude-as <name>` or `ANTHROPIC_API_KEY` |
| Codex       | 2          | `~/.config/codex-<name>/auth.json` exists        | `CODEX_HOME=<that folder>`                       |
| Antigravity | 3          | `agy` on PATH or one `~/.config/agy-<name>/` folder| nothing: the OS keyring                          |

`engine_accounts.provider` records each account's agent, and `runs.provider` each run's; both
default to Claude Code.

Runs, usage pings and both review dry runs use `claude-as <name>` for subscriptions. Only
an explicit API key starts `claude` directly. Existing [usage commands](engine-queue.md#accounts)
must name that same account.

## Which accounts are offered

The dispatcher lists every agent's sign-ins on each poll (`offeredAccounts`). A name signed in under
both agents, `claude-work` and `codex-work`, is offered under neither, since a run could not tell
which to start: the dispatcher logs `not offered, signed in under two agents: work` once each time
the set changes. Remove one of the two folders to offer it again.

## Which agent a run starts

- A write or lead run prefers the project's assigned account. An opted-in group can provide alternatives.
- Ordinary reads and planning runs (a chat, a planning pass, the retro) start Claude Code on the
  project's Claude account or the group's fallback. Without a pool, a non-Claude project needs a
  single available Claude account in its own group. Its brief and its tool
  limits (`--allowedTools`, `dontAsk`; no tools at all for a planning run) are Claude Code's.
  `start` refuses it, with the hold's message and no run, while its account has a hold that has
  not ended (`engine_account_holds`); a write or lead run is not refused by it, except in a
  [group pool](#group-pools), where holds can leave it no account. The owner's pause of the
  account refuses every run
  ([engine-pause.md](engine-pause.md#pause-one-account)). A usage-limit hold, unlike the other
  holds, also refuses the account's command line inside runs of other accounts
  ([engine-runs.md](engine-runs.md#inside-a-run)).
- Only a Claude Code run can continue another run's session: `start` refuses a Codex or
  Antigravity run with `--resume`.

### Group pools

Assign accounts to their group first. Use the group's ID from `engine:settings` and set
`ENGINE_GROUP_POOLS` in the host's engine environment to a JSON array like this one.

```json
[{"group":"01990000-0000-7000-8000-000000000001","accounts":["agy","codex","work"],"claude":"work"}]
```

Include the project's assigned account and the chosen Claude fallback in the list. On a quota
hold or a pause, new writes and leads take the first available account in list order. A missing or
refused sign-in, or repeated failures, on the primary still stop the project. The dispatcher and launcher ignore
accounts outside the group, offline accounts, held accounts and paused accounts. Ordinary reads and plans need
the assigned Claude account or the named Claude fallback. No eligible account means no launch. A group budget
stop still applies. Existing runs keep their account and a resume cannot switch accounts.

Only the dispatcher's independent code and design reviews of a pinned combined patch may use
Codex for a read. They prefer Claude. When the group's named Claude reviewer has a quota hold or is paused,
the first eligible Codex account in that pool can read the same patch. A missing pool, a
sign-in problem or a failure hold cannot authorize this switch. Each review still needs its
own exact verdict for the pinned base and head.

## What each agent takes from the harness

The harness is the agents and rules `ENGINE_HARNESS` picks
([engine-runs.md](engine-runs.md#the-harness)). A lead or write run gets it; a read or planning
run and `ENGINE_HARNESS=machine` get none of it, whatever the agent.

- **Claude Code** takes both on its command line: the agents as `--agents`, `rules.md` as
  `--append-system-prompt-file`. Its brief comes alone on standard input.
- **Codex** and **Antigravity** take no agent definitions on the command line, so they get no
  agents. They read `rules.md`'s text, a line that ends it, then the brief, on standard input.

## Codex

The answer schema was tested against `codex exec` (codex-cli 0.174.0, 2026-12-06).
What the documentation leaves open is listed under "Unconfirmed".

**Install.** `codex` must be in a folder on a run's `PATH`, such as `~/.local/bin`: a run cannot
find one in `~/.npm-global/bin` and ends with "codex exited with 127".

**Sign-in.** An account is signed in when its folder `~/.config/codex-<name>/` holds an
`auth.json`, as `CODEX_HOME=~/.config/codex-<name> codex login` writes it. The engine lists the
folder and never reads the file: Codex reads and refreshes it itself. The run's environment holds
`CODEX_HOME` and the kept variables only, so a host's `OPENAI_API_KEY`, `CODEX_API_KEY` or
`CODEX_ACCESS_TOKEN` never reaches it. The file itself may hold an API key.

**Batch reviews.** The supervisor requires `--no-tools` and codex-cli 0.179.0. It prepares a
private copy of the bundled Astra model catalog without code mode, search, patch or experimental
tools. It starts an ephemeral, read-only session in an empty private directory, ignoring user
configuration and rules, with hooks, MCP servers, skills, subagents and built-in tools disabled.
Only the path, locale and the selected account's `CODEX_HOME` reach Codex. Just before launch,
the supervisor checks `codex login status` using the same file credential store as `exec`.
It requires an unambiguous ChatGPT login and discards the output, which can contain key
fragments. It avoids `forced_login_method` because that can delete a different login. That check,
and the version and model catalog checks before it, each end after 30 seconds.
The patch comes on standard input. An unknown catalog, a tool call, a malformed stream or an
unsuccessful exit cannot pass. The completed turn still contributes its token cost. An
ephemeral run leaves no rollout for the plan usage reader.

**Write and lead command line.**

```sh
codex exec --json -m <model> -c model_reasoning_effort="<effort>" \
  -c features.hooks=true -c 'hooks={PostToolUse = [...]}' --dangerously-bypass-hook-trust \
  --output-schema <run folder>/answer-schema.json \
  --dangerously-bypass-approvals-and-sandbox -
```

The brief comes on standard input. The supervisor writes `answer-schema.json`, the run's answer
schema, into the run's folder first. OpenAI checks it in strict mode and refuses it otherwise, so
Codex gets a strict copy of Claude Code's schema (`CODEX_ANSWER_SCHEMA`): every object lists all
its properties as required with `additionalProperties: false`, an optional field becomes "or null",
and the engine drops those nulls before it checks the answer. The hooks are Claude Code's own
stop-flag and message hooks, so a call whose input names an `agent_id` (a subagent's, in Codex's
input schema) is not shown the owner's messages.

**Guards.** A Claude write run loads the owner's Claude Code settings and `harness-rules` mod, so
some guards hold even with permissions bypassed. Codex loads neither. The engine puts the mod's
gh shim first on a Codex run's `PATH`, so a `gh issue` or `gh pr` post still gets its secrets
scan. Two guards stay missing until
[spy4x/ringmaster#700](https://github.com/spy4x/ringmaster/issues/700) is done:

- the rule that refuses reading `.age` key files;
- the mod's checks on Bash commands: `gh pr merge` flags, `rm` with a variable, and version 4
  UUIDs.

So, for now, a Codex account suits a trial write run, not regular work.

| Run's model           | Codex model     |
| --------------------- | --------------- |
| `opus`, `sonnet`      | `gpt-6.3-astra` |
| `haiku`               | `gpt-6.1-terra` |
| a name starting `gpt-` | itself          |

The effort passes as it is, except `max`, which Codex calls `xhigh`.

**Stream.** A completed `agent_message` is the activity; one whose text is a JSON object is the
answer. A completed command is the tool line `Shell`, a file change `Edit: <path>`, an MCP call
`MCP: <server>/<tool>`, a subagent's start `Agent`, a web search `Web search`. No line holds a
command or an argument. `turn.failed` or a top-level `error` ends the run failed; a turn that ends
on prose ends it failed with "the last message is no JSON answer".

**Cost.** Codex reports no cost. Each `turn.completed` carries the thread's token use so far, which
the engine prices at OpenAI's API list prices (`PRICES` in `cost.ts`; cached input at the cached
price) as one call under the run's id. That covers the run's own thread only: a subagent Codex
spawns itself writes its own rollout, `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-….jsonl`, whose
first line (`session_meta`) names the thread that spawned it in
`source.subagent.thread_spawn.parent_thread_id`. When the run ends, `finish` searches the three
newest day folders for the run thread's children and theirs, reads each child's file in 1 MiB
chunks, skipping any line over 1 MiB, and prices each `token_count` whose thread total changed from
its last call's usage, at the model of the child's latest `turn_context`, one call at a time. The
run's cost is the estimate plus its children's, as for a Claude run with no result event. A child
file that cannot be read adds nothing. The supervisor's budget check each minute sees the parent's
estimate only. A ChatGPT plan bills none of it: the number compares runs and feeds the cost alerts.

**Budget and turns.** Codex has no budget or turn limit. The supervisor stops a Codex run whose
estimate passes its budget on its next minute, and it ends `budget`, unless it wrote its answer
before the stop: then the answer stands, with its status. Turns are not enforced.

**Limits.** Codex writes its plan's usage to its session file,
`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl`, not to the stream. Each minute, and
once more in `finish`, the supervisor finds the run's thread id in `events.jsonl`, searches the three
newest day folders for that file, reads its last 256 KiB and stores the newest `token_count`'s
windows as the account's usage: the 300-minute window as the session, the 10,080-minute one as the
week, each capped at 100 percent. A run refused at the plan's limit (a failure in the words "usage
limit" or "hit your … limit") ends `limited` and holds its account until the reset that reading
shows. While such a hold lasts, the dispatcher reads the plan limits again through
`codex app-server`'s `account/rateLimits/read` and lifts the hold when they show a refill
([engine queue](engine-queue.md#a-refusal-at-the-usage-limit)).

### Unconfirmed

- Whether `-c hooks=…` with an inline table reaches `codex exec`, and whether its hooks run under
  `exec` at all. Without them a Codex run never sees the stop flag or the owner's messages: a
  graceful stop then waits out its grace period and becomes a stop at once.
- Whether Codex fills the hook input's `agent_id` for a subagent's call, and puts it before
  `tool_input`. If not, a subagent can take a message meant for the lead.
- Whether `turn.completed`'s usage is the thread's total or the turn's. The estimate assumes the
  total, as Codex's source has it. Whether it leaves out a subagent's tokens: the engine assumes it
  does, as the agy-vs-claude benchmark found, and adds the children's rollouts in `finish`; a
  child's rollout counts its own calls from 0.
- Whether `cached_input_tokens` is part of `input_tokens` and reasoning part of `output_tokens`, as
  in OpenAI's API usage; and how `cache_write_input_tokens` is billed (the estimate ignores it).
- The exact words of the usage-limit error.
- What `account/rateLimits/read` of `codex app-server` answers on a live account: its shape is taken
  from Codex's source (rust-v0.179.0) and is unchecked, since runs may not call Codex. If it leaves
  out `ordinaryUsageAllowed`, no hold is lifted early.
- Whether `token_count`'s `primary` and `secondary` keep their order; the engine places each by its
  `window_minutes`.

## Antigravity

Google's Antigravity CLI (`agy`) runs on a Google AI Pro or Ultra plan. Gemini CLI no longer takes
those plans, so it is not an option. Like Codex, this is built from the documentation, not from a
real run.

**Sign-in.** Antigravity keeps its sign-in in the OS keyring, one per OS user, and no variable
moves it. Sign in once with `agy`. An executable on an absolute PATH entry (checked with `/usr/bin/which`,
leaving out this checkout's `infra/bin`) offers the account `agy`. An existing `~/.config/agy-<name>/` selects that name instead.
With two or more `agy-` folders there, no Antigravity account or alias is offered.
The engine never reads the keyring: Google's terms forbid using the
token outside Antigravity. It checks `~/.gemini/antigravity-cli/settings.json`, and refuses the
account while that file sets `modelProvider` (which would bill an API key) or is not a JSON object.

**Sharing the subscription across groups.** Only the account named `agy` supports aliases.
Leave it in its current group. For each additional group approved to use that same login and
quota, create an empty marker on the engine host. Never copy credentials.

```sh
mkdir -p ~/.config/issuemill/agy-aliases/agy-personal ~/.config/issuemill/agy-aliases/agy-work
```

Each entry named `agy-<suffix>` offers that full account name. Use lowercase letters, digits
and hyphens, starting the suffix with a letter or digit, up to 40 characters including `agy-`.
After the dispatcher discovers the names, assign each unused alias to its own group in Limits.
Add it to that group's [pool](#group-pools) and reload the engine environment. Keep the group's
own Claude account for Read and Plan. A name shared with another provider is unavailable.

To undo this, restore the previous pools and reload the engine environment. Move any projects
on an alias back to a primary in their group before removing its empty marker with `rmdir`.
Launch checks the marker and subscription settings again.

**Command line.**

```sh
agy --input-format stream-json --output-format stream-json --json-schema '<answer schema>' \
  --model <model> [--effort <effort>] --dangerously-skip-permissions
```

`--effort` passes the run's effort only when the model's slug names none: `agy` refuses it beside
a slug such as `gemini-4-carbon-high`, which carries its own.

The brief comes on standard input as one stream-json `user` message, a single line
`{"event":"user","message":{"role":"user","content":"<brief>"}}` (`agyStdin` in `agy.ts`). Since
`agy` 1.5.27, `-p` takes the prompt as its value, and an argument holds at most 128 KiB; the
stream-json input keeps longer briefs working. `opus` runs on `gemini-4-neon-medium`, `sonnet` and
`haiku` on `gemini-helium-medium`, and a name starting `gemini-` runs as it is. `sonnet` and
`haiku` moved from Hydrogen to Helium after a 10-task blind benchmark found Helium ahead 15–5 on
cross-vendor votes, 15% cheaper, and 37% faster at the same list price. `opus` gets Neon, not the
pro tier Carbon, because a blind benchmark found Neon 4.2x cheaper with better quality
([#1287](https://github.com/spy4x/issuemill/issues/1287)); a run that names `gemini-4-carbon-high`
still gets Carbon. The run's environment adds `ENGINE_AGY_HOOK` (its hook script) and
`AGY_CLI_DISABLE_AUTO_UPDATE=true`.

**Guards.** The same as for Codex: the gh shim comes first on the run's `PATH`, and the two guards
that Codex lacks are missing here too, until
[spy4x/ringmaster#700](https://github.com/spy4x/ringmaster/issues/700) is done. So an Antigravity
account suits a trial write run, not regular work.

**The hook.** Antigravity reads hooks only from its own files, not from a flag. Without the
ringmaster PreInvocation hook the engine warns and continues, but messages and stop requests
may not reach the model. To enable delivery, add this entry to `~/.gemini/config/hooks.json`:

```json
{
  "ringmaster": {
    "PreInvocation": [
      {
        "type": "command",
        "command": "if [ -n \"$ENGINE_AGY_HOOK\" ]; then sh \"$ENGINE_AGY_HOOK\"; else echo '{}'; fi",
        "timeout": 10
      }
    ]
  }
}
```

Before each model call it runs the run's own `agy-hook.sh`, which the supervisor writes into the run's
folder. That script hands the model the owner's messages, each once, and the stop flag's text while
the flag exists. A subagent's call, whose input's `rootConversationId` differs from its
`conversationId`, leaves the messages for the lead and still gets the stop flag's text. For an `agy` the engine did not start, such as the owner's own, it does nothing.

**Stream.** An `agent_response` step's text is the activity. A finished `tool` step is a tool line
with the tool's name only. Each step's token use is one call, priced at Google's Gemini API list
prices (`PRICES` in `cost.ts`) for the model the stream's `init` line names, or the run's model
before one is seen. The `result` line holds the answer (`structured_output`). The
plan bills none of the estimate.

**Cost.** The stream counts the run's own steps only: a subagent the run invokes appears as a
`subagent` step, whose `DONE` update names each child's `conversation_id`, and the child's calls
are written to its own transcript, `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`.
When the run ends, `finish` reads the run's stream for those ids (only a UUID is taken; the step's
`log_uri` is never read), then reads each child's transcript in 1 MiB chunks, skipping any line
over 1 MiB, and prices each `PLANNER_RESPONSE` line as one call at the model it names, or the run's
model. Each child counts once. A child's own subagents are not counted: the run's stream never
names them, and none of the 281 subagents seen on the engine's host had started one. The run's cost
is the estimate plus its children's. A transcript that cannot be read adds nothing. The
supervisor's budget check each minute sees the parent's steps alone.

**Budget, turns and limits.** As for Codex, the supervisor stops a run whose estimate passes its
budget, and turns are not enforced. Antigravity never reports its limits. A run refused at the
quota (an `AGY_ERROR` line on stderr, or a failed `result`, that names a quota, a usage or rate
limit, or `RESOURCE_EXHAUSTED`) ends `limited` and holds its account for the engine's default hold.

### Unconfirmed for Antigravity

- Whether `agy` passes its environment to a hook, so the hook finds `ENGINE_AGY_HOOK`. Without it,
  the run never sees the stop flag or the owner's messages.
- The exact shape of `hooks.json` and of `injectSteps`.
- Whether a subagent's hook input has `rootConversationId` and `conversationId` as
  [Antigravity's hook documentation](https://antigravity.google/docs/hooks) says; no live run
  checked it. With either missing, the messages are shown.
- The exact words of a refusal at the quota.
- Whether a headless run in a folder Antigravity has not trusted skips the hooks.
- Whether `agy` also takes an API key or a provider from another file, such as `~/.gemini/.env`, a
  project's `.env` or a workspace settings file, as Gemini CLI does. The engine checks only
  `~/.gemini/antigravity-cli/settings.json`.
- Whether a `text_delta` event holds the whole reply or only one piece of it. The run's activity
  line is set from it.
