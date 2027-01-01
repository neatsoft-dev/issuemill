# Contributing

Thank you for helping. Issuemill is free software under the [GNU AGPL-3.0](LICENSE).

Issues and pull requests are not open to others yet: [the README](README.md#status) says why.

## Before your first pull request

Your first pull request asks you to sign the [contributor licence agreement](CLA.md), once, by a
comment. It lets the maintainer publish your code under AGPL-3.0 and also under other terms, such
as a commercial licence, which keeps the project funded. You keep the copyright in your work.

## How to contribute

1. Open an issue first for anything larger than a small fix, so we agree on the change before
   you build it. A hole in security goes through [SECURITY.md](SECURITY.md), never an issue.
2. Read [AGENTS.md](AGENTS.md): it holds the rules for working in this repository, for people
   and AI agents alike.
3. Keep a pull request to one change, with tests for what it changes.
4. Run `deno task check` before you push. [docs/development.md](docs/development.md) lists the
   other tasks.

## The rules in short

- Keep changes small and prefer the platform and `@std/*` before a new dependency.
- Money is an integer in the smallest unit; enums start at 1; ids are UUID version 7.
- No secrets in the repository.
