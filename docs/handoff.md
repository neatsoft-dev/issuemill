# Handoff for Issuemill

Issuemill runs coding agents on GitHub issues on the owner's Linux machine. The panel shows
what is running, what needs the owner's attention and what each run costs. Pick work from
[Issuemill's issues](https://github.com/spy4x/issuemill/issues).
This repository's engine starts the runs. The old engine is off
([cutover history](https://github.com/spy4x/issuemill/issues/206)).

## Map of the repository

Start with the [queue](engine-queue.md) for how an issue becomes a run, the
[engine jobs](homelab-engine-jobs.md) for what runs when, and the
[task list](development.md#tasks) for the commands. The jobs run as systemd user units on
the host, separately from the Compose worker.

| Where to look | What it does |
| --- | --- |
| `infra/systemd`, `infra/scripts/engine-*.ts` | Unit definitions and command entry points for the dispatcher, chat, reports, reviews and updates |
| `libs/server/engine-queue`, `engine-settings` | Decide what can start and apply project settings and limits |
| `libs/server/engine-runs` | Start and supervise [agent runs](engine-runs.md) |
| `libs/server/engine-waiting`, `engine-asks`, `engine-pushes` | Find work waiting on the owner, record decisions and send notifications |
| `libs/server/engine-lessons`, `engine-review`, `engine-report` | Track lessons, review projects and prepare daily reports |
| `libs/server/engine-docs` | Correct the documentation of merged pull requests [each night](engine-docs.md) |
| `libs/server/engine-import`, `engine-mirror` | Import transcripts, copy old engine data and compare results |
| `libs/server/engine-overview`, `engine-run` | Read panel data and individual run details from Postgres |
| `libs/server/engine-events`, `engine-projects` | Announce the engine's changes to the panel, record the checkouts on the host |
| `libs/domain/engine` | Define the engine's shared commands, queries and data types |
| `apps/api/features/engine`, `apps/api/routes/engine.ts` | Expose the engine to the panel |
| `apps/spa/src/views`, `libs/ui` | Connect views such as `NowView.tsx` to the API and render screens |

### What comes from Seed

Issuemill takes [updates from Seed](products.md). The root `deno.jsonc` lists workspace members.

| Folder | Role |
| --- | --- |
| `apps/api` | REST, the `/api/ws` socket, the call route, authentication, command and query dispatch, and the operator API |
| `apps/spa` | The Preact and Vite product app. An IndexedDB copy and a queue of writes support offline work |
| `apps/mpa` | Public website rendered by `@spy4x/preact-server`, usable without JavaScript or a session. Compose profile `mpa` |
| `apps/admin` | Seed's operator area on `ADMIN_DOMAIN`, one module per area in `apps/admin/src/modules`. Compose profile `admin` |
| `apps/worker` | Drains `outbox_events`, announces group changes, sweeps expired idempotency keys and runs delayed and repeating jobs. Compose runs it from the API image |
| `libs/platform` | Interface languages and catalogs in `i18n.ts`, keyboard shortcuts in `shortcuts.ts` |
| `libs/domain` | Aggregate policies, commands and queries, plus the API error body in `errors` |
| `libs/server` | Postgres repositories, authentication, files, jobs and mail. Migrations and `schema.sql` live in `libs/server/db` |
| `libs/ui` | Screens imported as `@ui/` by the SPA and admin app. The website shares the newsletter screens |

Shared primitives come from `spy4x/ts-libs` and `spy4x/preact-components`.
See [AGENTS.md](../AGENTS.md) for the UI boundaries.

## Seed ground rules

- **Deno, Node and Bun.** Seed's servers run on all three (#623). New code
  uses web standards, with runtime-specific calls behind `@spy4x/platform`
  adapters; Deno stays the toolchain (`deno task`). See the
  [runtime policy](runtime-policy.md).
- Enums start at 1, never 0.
- Money is integers.
- `BIGINT` crosses JSON as a decimal string (`::text` in SQL), because
  `Number.MAX_SAFE_INTEGER` is smaller than a Postgres bigint.
- Tenancy has exactly one boundary: the **group** (there is no
  "personal" kind: sign-up makes an ordinary group named "Personal", in the person's language).
  Roles are `VIEWER = 1`, `EDITOR = 2`, `ADMIN = 3`, `OWNER = 4`.
- Postgres is authoritative. The browser's local store is a disposable projection
  and never resolves a conflict.

## Seed architecture decisions

[ADR 001](decisions/001-deno-platform-template.md) covers the platform.
[ADR 002](decisions/002-realtime-transport-and-sync.md) supersedes its transport and sync rules.
[ADR 003](decisions/003-swappable-transport-and-local-data.md) amends the transport per app.

- The SPA can use WebSocket or HTTP for calls. See [how calls travel](how-calls-travel.md).
- The public website has no session. Its sign-in link opens the SPA.
- **`apps/mpa` no longer runs on Fresh** (spy4x/seed#623, 2026-11-04). It runs on
  `@spy4x/preact-server` (spy4x/preact-components), a small layer with Fresh 2's API shape on web
  standards, built by Vite into `apps/mpa/dist/` ([website-server.md](website-server.md)). The
  goals: run on Node and Bun as well as Deno, own which scripts load and what is preloaded, and
  stop reaching into Fresh's private symbols. The layer is new and may not be final: when it
  falls short, fix and improve it in the library instead of working around it here.
- Every transport is a thin adapter over **one set of CQRS handlers**. A transport parses,
  authenticates and dispatches; it holds no business rule.
- **Session strength is checked on the buses, not in a transport.** Every
  command and query carries an `Actor` (`libs/domain/identity`), which a
  transport builds from its session (`apps/api/cqrs/actor.ts`). The session gate
  (`apps/api/cqrs/session-gate.ts`) is attached to both bus singletons where they
  are built (`apps/api/services/commandBus.ts` and `queryBus.ts`), and refuses a
  message whose session still owes a second factor. It denies by default: a
  message without an actor is refused unless it is listed as anonymous in
  `apps/api/services/session-gate.ts`, the gate the buses use. A new transport gets the check by
  dispatching through the buses; it must not add its own. An `Actor` is a snapshot of the
  session: a long-lived transport such as the WebSocket must re-validate the
  session instead of trusting an actor it built at upgrade.
- **Push with sequence, pull as the authority.** A pushed change carries the
  sequence it was committed at. The client applies it only if that sequence is
  contiguous with its cursor; on any gap it discards the payload and pulls.
- The governing test: **delete every line of WebSocket code and the app must
  still converge to correct state.**
- Bootstrap is REST.
- Idempotency key on every command, expected version on updates, keys kept 7 days.
- `Origin` is validated at the WebSocket upgrade. Handshakes are not governed by
  CORS, and `SameSite=Lax` still admits a same-site subdomain.
- Live sockets are re-evaluated on sign-out, session expiry and
  `authorization_revision` change. A session that may no longer act loses its sockets; a person
  who loses a group keeps the socket and stops getting that group's hints
  ([how-calls-travel.md](how-calls-travel.md#access-changes-on-open-sockets)).

## Which documents to trust

Documentation drifts here, so check status before believing anything.

| Document                                            | Status                                                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `docs/decisions/001-deno-platform-template.md`      | Authoritative, except transport and sync rules, which ADR 002 replaced                                                               |
| `docs/decisions/002-realtime-transport-and-sync.md` | Authoritative, except "Transport per app", which ADR 003 amended |
| `docs/decisions/003-swappable-transport-and-local-data.md` | Authoritative. Most recent decision |
| `docs/archive/`                                     | Superseded designs. Each says on its first line what replaced it and what still stands                                               |
| `docs/stack.md`                                     | Current. What is actually running and deployed                                                                                       |
| `docs/principles.md`                                | Current, general                                                                                                                     |
| `docs/woodpecker-ci-setup.md`                       | Current. The one list of CI's steps                                                                                                  |
| `docs/financy-extraction-inventory.md`              | Working list. Delete rows as they land, delete the file when drained                                                                 |

A new ADR supersedes rather than rewrites: ADR 001 keeps its text and carries a
pointer. Do not edit accepted decisions in place.

## Traps in this codebase

### Engine decisions and live runs

- `deno task engine:tick` records decisions. To inspect the queue without saving a pass, use
  `deno task engine:tick --dry-run`. Only the
  [dispatcher](homelab-engine-jobs.md#the-engine-dispatcher)
  starts the leads the tick selects, after the transaction commits.
- A project defaults to shadow mode unless its `queue_projects` row sets `shadow = false`.
  A `would_start` decision therefore produces no run. Check the
  [project settings](engine-projects.md#set-a-project-live) before debugging the runner.
- A merge can precede its migration. The [engine update](homelab-engine-jobs.md#the-engine-update)
  deploys green commits from its own clone. Check
  [all pending migrations](homelab.md#after-a-merge-that-adds-a-migration)
  before assuming the live database matches `main`.

**Traps inherited from Seed**

### 1. Deno workspace test discovery

`deno test <dir>` only collects from
workspace _members_ once the directory contains any. Moving tests under
`libs/platform` silently dropped 10 of 20 tests, with the step count unchanged
so it looked fine. The same hid `libs/server/jobs`'s tests from `deno task check`
until it, `libs/server/auth` and `libs/server/mail` were made workspace members. Every lib
holding tests is registered in the `workspace` array in `deno.jsonc`; add new ones there or their
tests will not run.

### 2. `deno fmt` from the repo root, always

Running it inside a member
directory picks up that member's `deno.json`, which has no `fmt` block, so it
formats with defaults and adds semicolons that root `fmt --check` then rejects.

### 3. Postgres readiness must be checked over TCP

The postgres image runs a
temporary unix-socket-only server during initdb. `pg_isready` without `-h`
reports ready against that one, tests connect, the temporary server shuts
down, and everything fails with `ConnectionReset` at random. See the recipe
below.

### 4. A checkout in a folder synced between machines

A folder synced by Syncthing or a similar tool carries `.git` with it. Absolute
paths in worktree pointers do not survive the hop between machines, so a
worktree can look missing or `prunable` when nothing is wrong - run
`git worktree repair` rather than assuming lost work. Concurrent git operations
on two machines can corrupt objects; prefer the remote as the sync channel.

### 5. `DbService.group` is constructed per access on purpose

`begin()` derives
the transactional service with `Object.create(this)` and rebinds `sql`, so
caching the repository would silently escape the transaction.

### 8. Accounts sign in with an e-mail address; older accounts keep their username

An account made before sign-in moved to e-mail addresses signs in with its username: its password
key's `subject` is the username and its `email` is `NULL`. Code must not assume every account has an
address; such an account cannot ask for a reset code until it adds one. The rest of sign-in
(password reset, sign-in codes, proving and changing an address, Google and GitHub, passkeys,
wrong-password counts) is described at the top of each sign-in service in `apps/api/services/` and
in the auth routes (`apps/api/routes/auth*.ts`). After a reset, the account keeps its other ways in
and the SPA asks the person to keep or remove them all: `libs/server/auth/sign-in-review.ts` says
which count. How mail is sent, or not, without SMTP:
`libs/server/mail/mail.ts`.

### 9. A full-stack e2e spec loads pages through the stack fixture

A full-stack e2e spec imports `test` from `e2e/fixtures/stack.ts` and loads pages through `gotoApp`
or `signIn`. That fixture warms Vite's page bundles once per
worker, and `gotoApp` loads the page again when a network change
leaves it blank. A spec on Playwright's own `test`, or one calling `page.goto` or
`page.reload` while online, gets none of this and brings the cold-start flakes back. Older specs
still call `page.reload()` directly; `grep -n "page.reload" e2e/*.e2e.ts` lists them.

### 10. A rollback past the `api_tokens.revoked_at` migration revives revoked tokens

A revoked token keeps its row and hash for 30 days, and only code from that
change on reads `revoked_at`: older code finds the row and lets the token act. So every token
revoked in the last 30 days works again after such a rollback, among them the ones a password
change ended after a break-in. Before rolling back, delete those rows:
`DELETE FROM api_tokens WHERE revoked_at IS NOT NULL;`. Their audit rows stay and still name
them. Going forward is safe: old code runs against the new column, and compose runs the
migration before the new API starts.

### 11. A rollback past the cache's key prefix needs Valkey flushed first

Since the prefix was added every key the API writes to Valkey starts with `api:`
(`apps/api/services/cache.ts`); older code reads and writes the same values without it. Rolled back
past that change, the old code finds the unprefixed keys it left behind, up to a month old, and
serves them as current. Before such a rollback, delete every key without the prefix:

```sh
deno task compose exec -T kv sh -c "valkey-cli --scan | grep -v '^api:' | xargs -r valkey-cli del"
```

Going forward is safe: the new code ignores the old keys.

### 12. The operator area answers on the admin host only

`/api/admin/*` is 404 on every host but
`ADMIN_DOMAIN`, and everywhere when it is unset. On the admin host only `/api/admin/*` and six auth
calls (`/api/auth/me`, `/api/auth/email`, `/api/auth/password/check`, `/api/auth/totp/check`,
`/api/auth/sign-out`, and `/api/auth/demo`, which gives the public demo's sign-in page its admin
account) answer (`apps/api/middlewares/admin-host.ts`). The gate reads the decoded path
the router matches (`c.req.path`), never the raw URL: `/api/%61dmin` is the operator area too. The
host is compared with its port, so a test against `admin.localhost:<port>` sets `ADMIN_DOMAIN` with
that port, as `e2e:local` does.

### 13. The database must know the old zone names browsers report

Some browsers still report a zone by its old name: `Asia/Saigon`, `Asia/Calcutta`, `Europe/Kiev`.
The stock Debian `postgres` image refuses those in `AT TIME ZONE`, because Debian 13 moved them to
`tzdata-legacy`, so every per-day count failed for those people. The `db` service is built from
`infra/postgres/Dockerfile`, which copies the names Debian lacks from the Alpine image of the same
release, so no build needs a Debian mirror. CI and `e2e:local` run the Alpine image, which has the
old names, so they never showed the failure.

### 14. A rollback past the two-step image jobs strands `files.image-widths` originals

Since PR spy4x/seed#515, image processing runs in two jobs: `files.image-process` makes the
narrowest width and queues `files.image-widths`, which makes the wider ones and deletes the
original (which may carry location metadata). Older code registers no handler for
`files.image-widths`, so any pending run left in `outbox_events` fails and its original stays in
the file store. Before rolling back past #515, wait until
this query returns `0`:

```sql
SELECT count(*) FROM outbox_events
WHERE event_kind = 'files.image-widths' AND processed_at IS NULL;
```

Or rename those rows back to the single-step job:

```sql
UPDATE outbox_events SET event_kind = 'files.image-process'
WHERE event_kind = 'files.image-widths' AND processed_at IS NULL;
```

The older worker then finishes them and deletes their originals. Going forward is safe.

## Running it

```sh
deno task check            # fmt, lint, types, unit tests
deno task spa:build
deno task mpa:check
deno task dev              # compose up
deno task e2e:local        # browser tests on a stack of its own (docs/browser-tests.md)
```

Integration tests need a throwaway Postgres and Valkey (Valkey requires a password, as in
production). Their data stays in memory (up to 2 GB for Postgres), never on the disk:

```bash
deno task test:integration:throwaway                                          # every file
deno task test:integration:throwaway tests/integration/notes.integration.test.ts  # one file
```

It needs Docker, or Podman with `CONTAINER_PROVIDER=podman` (`tests/integration/run-throwaway.sh`).
Against a Postgres and Valkey of your own, set `DB_*` and `KV_*`, then run
`deno task test:integration`.

Before switching files or stopping the old release, `deno task deploy` checks staged migrations
against the live database without applying pending SQL. Only a first install skips this check.
Missing recorded files stop the deploy by name. To target an older revision, restore its app
and migration files on a branch with the current deployment tools. Review traps 10, 11 and 14
and each schema change before using `--allow-missing-migrations` for that deploy
([Roll back](deploy-updates.md#roll-back)). Edits and renames still fail.

Compose applies migrations itself: the one-shot `migrate` service runs `deno task db:migrate` on
every `up`, checking the history again under the migration lock, and the new API and worker start
only after it exits with 0. A failed migration fails
`compose up` and leaves the new API and worker created but not started (`deno task compose up -d`
still starts the SPA, website and admin app). There is no manual migration step in production:
`deno task deploy` applies pending migrations before its files go live
(`infra/scripts/deploy-migrate.ts`, run in the staging folder), so its own `up` finds nothing
pending. It stops the old API and worker first, so the API is down for as long as the migration
runs. When a migration fails, they start again on the old code and the live folder stays as it was;
fix the migration and deploy again. When several migrations were pending, the ones before the failed
one stay applied, so that old code then runs on a partly newer schema; on the engine's host the
engine then stays held until a deploy succeeds
([homelab-engine-jobs.md](homelab-engine-jobs.md#the-engine-update)). A server that still
holds an older Postgres major version's data refuses to start until `deno task db:upgrade` has
moved it: [postgres-upgrade.md](postgres-upgrade.md).

To run the API for real outside compose you also need Valkey (`valkey-server --requirepass
<KV_PASSWORD>`; the API refuses to start without `KV_PASSWORD` and sends it with `AUTH`),
migrations applied (`deno task db:migrate`), and `infra/configs/vapid.json` present
(`deno task vapid-key:create`) copied to `./vapid.json`, since the API and the worker read it
from the working directory while compose bind-mounts it, or named by `VAPID_KEYS_PATH`. Compose
fails the start when the file is missing; `deno task deploy` generates it on the server.

Live updates between tabs need the worker too: without it a group created in one tab shows in
another only after a reconnect or a reload, and the e2e test "a group created in one tab appears in
the other tab without a reload or reconnect" fails. Compose runs it as `worker`; outside compose,
start it with `deno run --allow-sys -E -N apps/worker/+main.ts` and the API's `DB_*`, `ENV` and
`DOMAIN` values. It also sends the password reset mails.

## Where to find a pattern

- **Add an aggregate:** [aggregates.md](aggregates.md).
- **Add a field to an aggregate:**
  [aggregates.md](aggregates.md#add-a-field-to-an-existing-aggregate).
- **Follow a write from the SPA to Postgres and back:** [how-calls-travel.md](how-calls-travel.md).
- **Confirm before a delete:** `ConfirmDialog` from `@spy4x/preact-ui/confirm-dialog` with
  `tone="danger"`; example: the delete in `libs/ui/notes/note-editor-screen.tsx`.
- **Rate-limit an endpoint:** every socket or call operation already spends the caller's budget
  (`apps/api/middlewares/operation-rate-limits.ts`). An operation with a tighter limit of its own:
  `apps/api/features/notes/search-rate-limit.ts`. A REST route: the middlewares in
  `apps/api/middlewares/*rate-limit*.ts`, wired in `apps/api/index.ts`.
- **Add an i18n key:** [i18n/TRANSLATING.md](../i18n/TRANSLATING.md), "The loop".
- **Add a background job:** [jobs.md](jobs.md).
- **Add an admin module:** [admin-modules.md](admin-modules.md).

## Working agreements

- Small, focused PRs.
- Verify before claiming. Run the gates, and run the app when the change touches
  runtime behaviour.
- State facts from the code, not from memory.
