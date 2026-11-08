# Ringmaster

Ringmaster rebuilt on [Seed](https://github.com/spy4x/seed): a realtime panel over the owner's
agent runs on this machine. Only the owner will sign in (closing sign-up is
[ringmaster#64](https://github.com/spy4x/ringmaster/issues/64)). It is private, and it runs next to the old
instance in [spy4x/ringmaster](https://github.com/spy4x/ringmaster), which keeps running until the
handover.

## Status

This is the first step of the rebuild: the repository holds Seed's shell under Ringmaster's name,
and no Ringmaster feature yet. The plan and its steps:
[spy4x/ringmaster#21](https://github.com/spy4x/ringmaster/issues/21).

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

## Licence

Ringmaster is licensed under the [GNU AGPL-3.0](LICENSE). It is built on Seed, whose code keeps its
MIT notice in [LICENSES/MIT-seed.txt](LICENSES/MIT-seed.txt).
