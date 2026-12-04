# Issuemill

Issuemill rebuilt on [Seed](https://github.com/spy4x/seed): a realtime panel over the owner's
agent runs on this machine. Only the owner will sign in (closing sign-up is
[ringmaster-prototype#64](https://github.com/spy4x/ringmaster-prototype/issues/64)). It is private, and it runs next to the old
instance in [spy4x/ringmaster-prototype](https://github.com/spy4x/ringmaster-prototype), which keeps running until the
handover.

## Status

This instance's engine starts the runs; the old instance's engine is off. Each project is live or
in shadow mode, set by its "Live" switch on Limits
([engine-projects.md](docs/engine-projects.md#set-a-project-live)). For a live project, the
engine's queue picks the next issue and starts its lead run, under the group limits and lead limits
set here ([engine-queue.md](docs/engine-queue.md)). For a project in shadow mode, it only records
what it would start. The old instance's data stays as a copy that no longer changes
([engine-mirror.md](docs/engine-mirror.md)), so its earlier runs still show.

- **Now**: today's spend against the group limits, what waits on the owner, and every project.
- **Projects**: the list, a page per project with its lead limit, and adding a project.
- **Runs**: the old engine's runs with search and filters, and a page per run followed live. The
  new engine's runs show on Now while they run.
- **Spend** and **Limits**: the cost by month, and changing each group's daily limit, the lead
  limits and each project's live switch.
- **MCP server**: read-only tools over the same data ([mcp.md](docs/mcp.md)).

The plan and its steps: [spy4x/ringmaster-prototype#21](https://github.com/spy4x/ringmaster-prototype/issues/21).

## Commands

```sh
deno task check                       # lint, fmt, types and every unit test
deno task fix                         # lint and fmt fixes
deno task dev                         # the development stack in compose
deno task e2e:local e2e/notes.e2e.ts  # one browser spec, on a stack of its own
deno task test libs/ui/notes.test.tsx # one test file, with its group's grants
```

[docs/development.md](docs/development.md) lists every task. [AGENTS.md](AGENTS.md) holds the rules
for working here, and [docs/products.md](docs/products.md) how Seed's later changes arrive.

## Pushes

The engine tells you about real trouble with an [ntfy](https://ntfy.sh) push. Set three values in
`infra/envs/.env`: `ENGINE_NTFY_URL`, your ntfy server (such as `https://ntfy.sh`);
`ENGINE_NTFY_TOPIC`, a topic only you know, which you subscribe to in the ntfy app; and
`ENGINE_NTFY_TOKEN`, only when your server asks for one. Then send a test push:

```sh
deno task engine:push --title "Test" "Pushes work"
```

Without them no push goes out, and this command says why. The rest:
[docs/engine-pushes.md](docs/engine-pushes.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how. Your first pull request asks you to sign the
[contributor licence agreement](CLA.md) once, by a comment.

## Licence

Issuemill is licensed under the [GNU AGPL-3.0](LICENSE). It is built on Seed, whose code keeps its
MIT notice in [LICENSES/MIT-seed.txt](LICENSES/MIT-seed.txt).

## Security

Found a hole? Report it privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.
