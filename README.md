# Ringmaster

Ringmaster rebuilt on [Seed](https://github.com/spy4x/seed): a realtime panel over the owner's
agent runs on this machine. Only the owner will sign in (closing sign-up is
[ringmaster-prototype#64](https://github.com/spy4x/ringmaster-prototype/issues/64)). It is private, and it runs next to the old
instance in [spy4x/ringmaster-prototype](https://github.com/spy4x/ringmaster-prototype), which keeps running until the
handover.

## Status

The panel works today over a copy of the old instance's data, refreshed every 5 minutes
([engine-mirror.md](docs/engine-mirror.md)):

- **Now**: today's spend against the group limits, what waits on the owner, and every project.
- **Projects**: the list, a page per project with its lead limit, and adding a project.
- **Runs**: every run with search and filters, and a page per run followed live.
- **Spend** and **Limits**: the cost by month, and changing each group's daily limit and the lead limits.
- **MCP server**: read-only tools over the same data ([mcp.md](docs/mcp.md)).

The old instance still starts the lead runs. A group limit or lead limit changed here applies to this
panel only. Until the handover the new engine starts a run only by hand
([engine-runs.md](docs/engine-runs.md)), and its queue runs in shadow mode, starting nothing
([engine-queue.md](docs/engine-queue.md)).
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

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) says how. Your first pull request asks you to sign the
[contributor licence agreement](CLA.md) once, by a comment.

## Licence

Ringmaster is licensed under the [GNU AGPL-3.0](LICENSE). It is built on Seed, whose code keeps its
MIT notice in [LICENSES/MIT-seed.txt](LICENSES/MIT-seed.txt).

## Security

Found a hole? Report it privately, as [SECURITY.md](SECURITY.md) says, never in a public issue.
