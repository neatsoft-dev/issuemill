# Security

Ringmaster starts AI agents that write code, open pull requests and merge them on your
repositories, with your GitHub token and your Claude Code sign-in. A hole in it can reach your
code, your tokens and your spend, so please report one privately.

## Report a hole

Use GitHub's private reporting: the repository's **Security** tab, then **Report a
vulnerability**. Please do not open a public issue, pull request or discussion for it.

Say what an attacker can do, what they need first, and how to reproduce it. A proof of concept
helps; keep it against your own installation.

You get an answer within 7 days. A confirmed hole is fixed in a release, and the advisory names
you unless you ask otherwise.

## In scope

- The engine: the queue, the run starter, merge on green, the limits and the pushes.
- The panel and its API: sign-in, sessions, roles, the MCP server.
- The shipped harness: the lead's brief, the reviewer and the rules it gives the agents.
- The compose files, the Dockerfiles and the install steps in the README.

## Out of scope

- What an agent writes into your own repository: your reviewer settings and branch protection
  decide what merges.
- Claude Code, GitHub, your CI and the other tools Ringmaster starts: report those to their
  makers.
- A setting you changed from its documented default to something less safe.

## Supported versions

Only the latest release gets fixes.
