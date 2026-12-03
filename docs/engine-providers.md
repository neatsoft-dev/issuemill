# Engine providers

A run starts one coding agent: Claude Code or OpenAI's Codex CLI. Each account on the host is
signed in to one of them, and a run starts its account's agent. Everything the engine knows of
one agent's CLI lives in one `Agent` (`libs/server/engine-runs/agent.ts`): its command line, its
sign-in, what its stream says, and its limits. The supervisor, the ingest and `finish` reach the
CLI only through it. [engine-runs.md](engine-runs.md) describes a run itself.

| Provider    | `provider` | Sign-in on the host                       | Handed to the child as    |
| ----------- | ---------- | ----------------------------------------- | ------------------------- |
| Claude Code | 1          | `~/.config/claude-<name>/token`           | `CLAUDE_CODE_OAUTH_TOKEN` |
| Codex       | 2          | `~/.config/codex-<name>/auth.json` exists | `CODEX_HOME=<that folder>` |

`engine_accounts.provider` records each account's agent, and `runs.provider` each run's; both
default to Claude Code. The number 3 is kept for a third agent.

## Which accounts are offered

The dispatcher lists every agent's sign-ins on each poll (`offeredAccounts`). A name signed in under
both agents, `claude-work` and `codex-work`, is offered under neither, since a run could not tell
which to start: the dispatcher logs `not offered, signed in under two agents: work` once each time
the set changes. Remove one of the two folders to offer it again.

## Which agent a run starts

- A write or lead run starts its project's account's agent.
- A read or planning run (a chat, a planning pass, the retro) always starts Claude Code: on the
  project's account when that account is Claude's, else on `personal`. Its brief and its tool
  limits (`--allowedTools`, `dontAsk`) are Claude Code's.
- A Codex run cannot continue another run's session: `start` refuses one with `--resume`.

## Codex

Built from Codex's documented output, not from a run on the engine's host. What its docs leave open
is listed under "Unconfirmed".

**Sign-in.** An account is signed in when its folder `~/.config/codex-<name>/` holds an
`auth.json`, as `CODEX_HOME=~/.config/codex-<name> codex login` writes it. The engine lists the
folder and never reads the file: Codex reads and refreshes it itself. The run's environment holds
`CODEX_HOME` and the kept variables only, so a host's `OPENAI_API_KEY`, `CODEX_API_KEY` or
`CODEX_ACCESS_TOKEN` never reaches it, and the run bills the ChatGPT plan, never an API key.

**Command line.**

```sh
codex exec --json -m <model> -c model_reasoning_effort="<effort>" \
  -c features.hooks=true -c 'hooks={PostToolUse = [...]}' --dangerously-bypass-hook-trust \
  --output-schema <run folder>/answer-schema.json \
  --dangerously-bypass-approvals-and-sandbox -
```

The brief comes on standard input. The supervisor writes `answer-schema.json`, the run's answer
schema, into the run's folder first. The hooks are Claude Code's own stop-flag and message hooks.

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
| `opus`, `sonnet`      | `gpt-6.2-sol`   |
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
price) as one call under the run's id. The run's cost is that estimate, as for a Claude run with no
result event. A ChatGPT plan bills none of it: the number compares runs and feeds the cost alerts.

**Budget and turns.** Codex has no budget or turn limit. The supervisor stops a Codex run whose
estimate passes its budget on its next minute, and it ends `budget`. Turns are not enforced.

**Limits.** Codex writes its plan's usage to its session file,
`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<thread id>.jsonl`, not to the stream. Each minute, and
once more in `finish`, the supervisor finds the run's thread id in `events.jsonl`, searches the three
newest day folders for that file, reads its last 256 KiB and stores the newest `token_count`'s
windows as the account's usage: the 300-minute window as the session, the 10,080-minute one as the
week, each capped at 100 percent. A run refused at the plan's limit (a failure in the words "usage
limit" or "hit your … limit") ends `limited` and holds its account until the reset that reading
shows.

### Unconfirmed

- Whether `-c hooks=…` with an inline table reaches `codex exec`, and whether its hooks run under
  `exec` at all. Without them a Codex run never sees the stop flag or the owner's messages: a
  graceful stop then waits out its grace period and becomes a stop at once.
- Whether `--output-schema` is strict. A strict schema needs every property required; the answer
  schema has optional ones.
- Whether `turn.completed`'s usage is the thread's total or the turn's, and whether it counts a
  subagent's tokens. The estimate assumes the total, as Codex's source has it.
- Whether `cached_input_tokens` is part of `input_tokens` and reasoning part of `output_tokens`, as
  in OpenAI's API usage; and how `cache_write_input_tokens` is billed (the estimate ignores it).
- The exact words of the usage-limit error.
- Whether `token_count`'s `primary` and `secondary` keep their order; the engine places each by its
  `window_minutes`.
