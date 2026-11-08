# Architecture

This page shows how Seed's apps, libraries and services fit together, and what each one owns.

You need:

- Nothing installed. [ADR 001](decisions/001-deno-platform-template.md) and
  [ADR 002](decisions/002-realtime-transport-and-sync.md) hold the decisions; this page sums them
  up.

![Seed's apps, services and libraries](architecture.svg)

## The apps

| App           | What it is                                                                         |
| ------------- | ---------------------------------------------------------------------------------- |
| `apps/spa`    | The product, a Preact and Vite PWA. It keeps an offline copy in IndexedDB          |
| `apps/admin`  | The operator area, on a host of its own ([Admin modules](admin-modules.md))        |
| `apps/mpa`    | The public website. It renders on the server and works without JavaScript          |
| `apps/api`    | Hono: REST, the call route, the WebSocket, auth and CQRS dispatch                  |
| `apps/worker` | Runs the outbox jobs: mail, Telegram notices, data exports and the nightly cleanup |

The MPA has no session. It reads the API for the contact links. [Seed's apps](apps.md) says which
apps a product keeps.

## The data

Postgres 18 is the source of truth; the apps reach it through PgBouncer. A browser's data is a
local copy in IndexedDB, filled by a pull of what changed since its cursor
([offline.md](offline.md)).

A write runs as one command in one transaction. It records the change and any job in
`outbox_events`, so the worker and the other open sockets learn of it from the same row. Every
write is versioned and idempotent ([ADR 002](decisions/002-realtime-transport-and-sync.md)).

| Service  | What it holds                                                                        |
| -------- | ------------------------------------------------------------------------------------ |
| Postgres | Every record, the outbox and the change log                                          |
| Valkey   | Rate limits, passkey and sign-in-provider flows, the operation budget, the API cache |
| Garage   | Uploaded files, an S3 store, with the `files` profile                                |

A migration only adds. One that rewrites rows is idempotent and safe to rerun during a rollout.

## The libraries

| Library       | What it holds                                                          |
| ------------- | ---------------------------------------------------------------------- |
| `libs/domain` | Business rules, commands, events and queries, one package per aggregate |
| `libs/server` | Postgres repositories, jobs, mail and other server adapters           |
| `libs/ui`     | The product's screens: props in, callbacks out                        |
| `libs/platform` | The translation and keyboard shortcut helpers the apps share        |

Generic code comes from the `@spy4x/*` packages on JSR, pinned to an exact version. Generic UI is
`@spy4x/preact-*`.

Every group, including the one made at sign-up, uses one authorization and sync model.

## Operation budget

Every operation spends one unit of its caller's budget before it runs
(`apps/api/middlewares/operation-rate-limits.ts`). That covers `POST /api/call/<name>`, the socket
and every signed-in REST write. Without it, anyone could fill the disk with notes in a loop, since
plan caps are lifted when billing is off.

The REST writes left out are those under `/api/auth`, `/api/admin` and `/api/call`, which is
already counted. REST reads are not budgeted. The budget lives in Valkey, so it holds across API
processes.

| Who                        | Counted by                          | Commands a minute | Queries a minute |
| -------------------------- | ----------------------------------- | ----------------- | ---------------- |
| A signed-in person         | User id, every device together      | 120               | 600              |
| Every guest on an address  | Client address (IPv6: its /48)      | 60                | 300              |

| Setting                               | Default |
| ------------------------------------- | ------- |
| `OPERATION_COMMANDS_PER_MINUTE`       | 120     |
| `OPERATION_QUERIES_PER_MINUTE`        | 600     |
| `GUEST_OPERATION_COMMANDS_PER_MINUTE` | 60      |
| `GUEST_OPERATION_QUERIES_PER_MINUTE`  | 300     |

- **Guests by address.** A guest account costs a click, so more guest accounts give no more
  writes. The address is read as the guest-start limit reads it (`signUpClient`). Behind
  Cloudflare's proxy, every guest through one Cloudflare edge shares one budget.
- **The refusal.** A call past the budget gets `rate_limited` (429), "Too many requests. Wait a
  minute", and its handler does not run. A refused REST write also carries `Retry-After`. The SPA's
  offline queue keeps the write and sends it again later.
- **Store outage.** When Valkey cannot be reached, calls pass and the failure is logged.

## Next

- [Seed's apps](apps.md)
- [Offline](offline.md)
- [ADR 002: realtime transport and sync](decisions/002-realtime-transport-and-sync.md)
