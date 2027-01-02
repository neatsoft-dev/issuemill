# AGENTS.md — Issuemill

The global agent instructions own Git Flow, review and cleanup; this file adds what is specific
to this repo. Every doc is listed in [docs/README.md](docs/README.md).

## This repository

Issuemill rebuilt on Seed: it runs AI coding agents (Claude Code) on your GitHub issues, on your
own Linux machine, and a realtime panel shows what runs, what waits on you and what it cost. One
person signs in: sign-up is closed by `SIGN_UP=invite` ([docs/homelab.md](docs/homelab.md#the-operator)). The old instance in [spy4x/ringmaster-prototype](https://github.com/spy4x/ringmaster-prototype) is
off: this instance's engine starts the runs.

The SPA shows Issuemill's pages only (Now, Needs you, Projects, Runs, Spend, Limits, Chat, All groups, Priorities, the daily digests and the weekly messages). Seed's groups pages open from the
group picker's links only, so the owner can list, create and edit groups. Seed's notes, tags,
invitations, guest accounts, newsletter, billing and benchmark keep their code, routes, API and
tests, without a rail entry, palette command or link ([docs/design/ui-layout.md](docs/design/ui-layout.md)).
The admin panel (`apps/admin`) stays as Seed ships it: no change builds an Issuemill counterpart
there until the owner says how it should work. Until then this overrides "The admin panel stays in
sync" below.

It is a product built on Seed. `.seed/commit` records the last Seed commit it took, and
`.seed/skip` the Seed paths it never takes. Seed's later changes arrive as a patch, by
hand: [docs/products.md](docs/products.md#manual-sync) says how. The nightly sync it describes is
off here, because its workflow needs a token only the owner can create.

The rebuild plan, its steps and its safety rules:
[the "Rebuild plan" comment on spy4x/ringmaster-prototype#21](https://github.com/spy4x/ringmaster-prototype/issues/21#issuecomment-6712891615).
Each step has its own issue in spy4x/ringmaster-prototype, titled "Rebuild <n>: …":
[the step issues](https://github.com/spy4x/ringmaster-prototype/issues?q=is%3Aissue%20in%3Atitle%20%22Rebuild%22).

## Commands

```sh
deno task check                       # lint, fmt, types and every unit test
deno task guards                      # fast repo-wide guards (private names, clock bounds, translations, page and brief limits), 1-2 min; run after merging main, before review
deno task fix                         # lint and fmt fixes
deno task dev                         # the development stack in compose
deno task e2e:local e2e/notes.e2e.ts  # one browser spec, on a stack of its own
deno task e2e:local e2e/mpa/site.mpa.ts # one website spec, on a stack of its own
deno task test libs/ui/notes/notes.test.tsx # one test file, with its group's grants
deno task test:affected libs/server/engine-queue/rank.ts # local preview by changed source file
deno task test infra/scripts/test.test.ts --filter "filter" # its top-level tests named so; an it() inside a describe() never matches, so use it.only
deno task db:schema runs              # one table, view or function as it is now, without a database
deno task test:integration tests/integration/db.integration.test.ts  # one, needs Postgres
```

Between edits, start with `deno task test:affected <changed app or library files>` when available.
Static imports can miss runtime reads. In `neatsoft-dev/issuemill`, CI runs the full check: nobody
runs `deno task check` or a `FULL_CHECK=1` push on a workstation here, a lead's check before review
included, because GitHub's `ci` workflow runs every unit test a pull request can affect and a red
one blocks the merge. Keep scoped tests (`deno task test` / `deno task test:affected`),
`deno task guards`, format, lint and types local before review.

[docs/development.md](docs/development.md) lists every task.

## Merging

Merge only a pull request without `[WIP]` and with the GitHub Actions job `ci`
(`.github/workflows/ci.yml`) green on its head. Check the name explicitly. Keep the project's
[required checks](docs/queue-checks.md#required-checks) in sync.
For the [hourly trial](docs/woodpecker-ci-setup.md#how-a-merge-reaches-the-live-instance),
review the results seven days after activation (4 January 2027 for a 28 December start).

## Three layers of UI

Every piece of UI has one home:

| Layer               | Home                                                                | Examples                                                       |
| ------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------- |
| Generic primitives  | `spy4x/preact-components` (JSR)                                     | `Button`, `Field`, `Card`, `EnhancedForm`, `AuthForm`, `Shell` |
| Product screens     | `libs/ui` (workspace member, alias `@ui/`)                          | `AuthScreen`, `ProfileScreen`, `AppFrame`, `PublicFrame`       |
| State and transport | the SPA (`apps/spa/src/views`) and the admin app (`apps/admin/src`) | stores, `fetch`, WebSocket, the router                         |

Anything a future product could use goes to preact-components first. `libs/ui` keeps only what
names this template's features. An app's view is wiring: it holds state, calls the API and passes
both to a screen.

The three apps have different jobs. The SPA (`apps/spa`) is the product: everything a signed-in
person does happens there. The admin app (`apps/admin`) is the operator area, on a host of its own.
The MPA (`apps/mpa`, Preact on a small Fresh-compatible layer built with Vite) is the product's
public website: the home page, pricing, the docs and the API reference, the changelog, the legal
pages, the blog and the newsletter. It has no session, links to the SPA for sign-in, and renders
no `libs/ui` screen except the newsletter's (`newsletter/subscribe-screen.tsx`).

**The MPA's pages work without JavaScript.** Every page is rendered on the server, and every action
is a real `<form method="post" action="…">` or `<a href="…">`. The newsletter screens keep that
rule because the MPA renders them; their form actions are listed in `FORM_ACTIONS`
(`libs/ui/shell/progressive.tsx`).

Every `libs/ui` component follows this contract. A part marked **open** is not met yet; its issue
says what is missing. Do not copy the gap into a new screen.

- **For the SPA, and allowed to rely on JavaScript.** Menus, dialogs and disclosures are fine; a
  screen need not render every form open. The exception is the newsletter screens above.
- **Pure.** Props in, callbacks out. No store, no `fetch`, no router, no `window`, `document` or
  `location` at render, no import from an app. Links take an optional `navigate` port instead of a
  router. `tests/ui-boundary.test.ts` walks `libs/ui` and runs preact-components' rule
  (`@spy4x/preact-system/boundary`) over every module, with this repository's app aliases.
- **Built on preact-components' forms.** A form here is `ScreenForm` (`libs/ui/shell/progressive.tsx`):
  `EnhancedForm` with its status taken from the screen's `pending` prop, so a pending form is
  disabled and refuses a second submit. A form takes its submit over with `onSubmit`; only the
  newsletter's pass `action` too. A screen whose whole form the library already has draws that
  instead: the sign-in screens (`AuthScreen`, `AdminSignInScreen`) use preact-system's `AuthForm`,
  and the billing screens use `PlanCard`'s and `PricingTable`'s forms and a `<form>`, each inside a
  `<fieldset>` that `pending` disables, whose submits the app takes over with `onChoose` and
  `onManage`. Any other form is `ScreenForm`.
- **One page header.** Every signed-in page starts with `PageHeader` (from `@spy4x/preact-ui/page-header`):
  the title, the primary action and one "More actions" menu. Do not draw a second one.
- **Laid out by the rules in [docs/design/ui-layout.md](docs/design/ui-layout.md):** one primary
  action per screen, rare actions in a menu or dialog, destructive ones confirmed, mobile first.
- **State comes in as props:** `value`, `errors`, `pending`, `items`, `cursor`. Error and pending
  display is part of the component, so every screen shows the same messages.
- **Accessible by construction.** Every control has a label. Error text is tied to its field with
  `aria-describedby`. Focus moves to the first error, and to the next control after a step change.
  A message the API ties to no field stays under its form.
- **`data-e2e` hooks stay**, so the e2e page objects keep working.
- **Tested.** Each screen has an interaction test that types, submits through its callback and
  checks where focus goes, in a happy-dom page (`libs/ui/*/*.test.tsx`, such as
  `auth/interactions.test.tsx` and `notes/notes.test.tsx`). The auth screens also have a server-render test
  that finds a plain link for every step between them, and the newsletter screens one that finds a
  working form or link for every action (`libs/ui/shell/screens.test.tsx`).

## Adding a feature

A new product aggregate copies the notes aggregate, file by file:
[docs/aggregates.md](docs/aggregates.md) lists every file in order. Do not invent a second shape.
Every id is a UUID version 7; a secret is the owner's decision: [docs/ids.md](docs/ids.md).

## The admin panel stays in sync

Every feature of the product's apps (the SPA, the mobile and desktop apps, and any app added later)
has a counterpart in the admin panel, the operator area: the admin app (`apps/admin`) on its own
host (`ADMIN_DOMAIN`). A change that adds or modifies a feature in one of those apps adds or
modifies its admin counterpart in the same PR, so the two never drift apart.

**Open:** the Android app ([#202](https://github.com/spy4x/seed/issues/202)) and the desktop
app ([#203](https://github.com/spy4x/seed/issues/203)) are not built yet.

## The public website

`deno task lighthouse` (CI step `lighthouse`) measures the website against the Lighthouse budget
in the global `design` skill. The pages it measures are listed in
`apps/mpa/lighthouse/lighthouserc.json`; the hourly deployment check measures only those in
`apps/mpa/lighthouse/quick.ts`.

## The public demo

The template's server runs a public demo of the product (the admin panel included) with fake data,
sample data for every new account and a nightly wipe, turned on by `DEMO_MODE=true`:
[docs/demo.md](docs/demo.md).
A change that adds, edits or removes a table, a column or anything else in the database structure
updates the demo's wipe and seed in the same PR, as that doc's "When the database changes" says,
so the demo keeps working and shows the new feature.

## Blog

A product writes its posts in the admin app, or keeps them as Markdown files in its repository
([docs/blog.md](docs/blog.md#posts-kept-as-files)). How to write a post: the shared `blog-post`
skill.

## Handoff

[docs/handoff.md](docs/handoff.md) holds the map of the repository, the decisions already made and
the traps in this codebase. Read its "Traps in this codebase" before changing the API or the tests.

## Products built on Seed

A product starts as a copy of Seed and keeps taking Seed's later changes as a patch:
[docs/products.md](docs/products.md) says how. Keep that recipe working: a change to it, or to
what a product must record, updates that doc in the same PR.
