# Issuemill

Issuemill runs AI coding agents (Claude Code) on your GitHub issues, on your own Linux machine.
It picks the next issue by priority, starts a lead run that opens a PR for it, has a second agent
review every change against written rules, and caps the spend with a daily limit per group of
accounts. A realtime panel shows what runs, what waits on you and what it cost.

It is for a developer who owns their repositories and wants agents working through the backlog
while they watch, steer and merge. One person signs in: sign-up is closed.

## Status

In daily use on the owner's machine, and installable by others from [docs/install.md](docs/install.md).
The source is public under AGPL-3.0. For now the work happens in a private repository, and this copy
is updated from it. Issues and pull requests are not open to others here yet, and links to the
private repository's issues do not open.

## Install

[docs/install.md](docs/install.md): from a clean Linux machine to the first run, one command or
click per step. You need Docker with Compose, Deno, Claude Code and `gh`. The owner's own
installation, with a domain and backups, is an example of a finished one:
[docs/homelab.md](docs/homelab.md).

What the app shows:

- **Now**: today's spend against the group limits, what waits on you, and every project.
- **Projects**: the list, a page per project with its lead limit, and adding a project.
- **Runs**: the recorded runs with search and filters, and a page per run followed live. The runs
  going now show on Now.
- **Spend** and **Limits**: the cost by month, each group's daily limit, the lead limits and each
  project's live switch. A project starts in shadow mode, where the engine only records what it
  would start ([engine-projects.md](docs/engine-projects.md#set-a-project-live)).
- **MCP server**: read-only tools over the same data ([mcp.md](docs/mcp.md)).

## Commands

```sh
deno task check                       # lint, fmt, types and every unit test
deno task fix                         # lint and fmt fixes
deno task dev                         # the development stack in compose
deno task e2e:local e2e/notes.e2e.ts  # one browser spec, on a stack of its own
deno task test libs/ui/notes/notes.test.tsx # one test file, with its group's grants
```

[docs/development.md](docs/development.md) lists every task. [AGENTS.md](AGENTS.md) holds the rules
for working here, and [docs/products.md](docs/products.md) how Seed's later changes arrive.
Issuemill is built on [Seed](https://github.com/spy4x/seed).

## Pushes

The engine tells you about real trouble with an [ntfy](https://ntfy.sh) push. Set three values in
`infra/envs/.env`: `ENGINE_NTFY_URL`, your ntfy server (such as `https://ntfy.sh`);
`ENGINE_NTFY_TOPIC`, a topic only you know, which you subscribe to in the ntfy app; and
`ENGINE_NTFY_TOKEN`, only when your server asks for one. Then send a test push:

```sh
deno task engine:push --good --title "Test" "Pushes work"
```

Without them no push goes out, and this command says why. An administrator can also open the
Limits page: its Pushes group says whether pushes are on and why not, and its "Send a test push"
button asks the engine for one. The rest:
[docs/engine-pushes.md](docs/engine-pushes.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how. Your first pull request asks you to sign the
[contributor licence agreement](CLA.md) once, by a comment.

## Licence

Issuemill is licensed under the [GNU AGPL-3.0](LICENSE). It is built on Seed, whose code keeps its
MIT notice in [LICENSES/MIT-seed.txt](LICENSES/MIT-seed.txt).

## Security

Found a hole? Report it privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.
