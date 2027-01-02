# Documentation

Pick the guide that fits. New here? Start with [Get started](get-started.md). The
[README](../README.md) has the pitch.

## Get started

- [Install Issuemill](install.md): from a clean Linux machine to the first run.
- [Start with Issuemill](start-with-issuemill.md): what a visitor can do today, while sign-ups
  are closed; the website's first guide.
- [Get started](get-started.md): run Seed on your machine in four commands.
- [Building a product on Seed](products.md): start a product, take Seed's later changes, give
  back to Seed.
- [Start a product: what belongs to Seed's own
  website](https://github.com/spy4x/seed/blob/main/docs/start-a-product.md), on Seed: what a new
  product
  deletes, replaces or sets.
- [Run the local stack](local-stack.md): run Seed on your machine with demo data, and reset it.
- [Add your first feature](first-feature.md): a new kind of record, from the database to the screen.
- [Work with an AI agent](ai-agents.md): have an AI agent create a product from Seed, add features
  and check its work.

## Guides

- [Deploy to a server](deploy.md): from a fresh server to a healthy deployment with HTTPS.
- [Issuemill on the host](homelab.md): where this instance runs, how a person reaches it, and
  deploying it again.
- [Fill the engine's data on the host](homelab-engine-data.md): install and check the engine
  mirror and transcript import timers.
- [Run the engine's jobs on the host](homelab-engine-jobs.md): install and check the
  dispatcher, the daily report, the daily retro, the daily product review, the weekly numbers issue,
  the weekly message, the chat starter and the engine update.
- [Mirror the old engine's data](engine-mirror.md): what the mirror copies from the old SQLite
  file, running it once and checking parity.
- [Compare the mirror's views with the old engine](engine-mirror-views.md): how types map, the
  dashboard views rebuilt in Postgres, and `engine:compare`.
- [Import Claude Code transcripts](engine-import.md): how the transcript tables are read from
  `~/.claude/projects`, what bad input is skipped, and checking parity with the old importer.
- [Engine runs](engine-runs.md): starting, stopping and watching the new engine's runs in their
  own systemd units, recorded in Postgres.
- [Choose the agents' CPU settings](mixed-load.md): work finished and desktop latency under six CPU
  settings, the one to use, rolling it back and measuring again.
- [Engine providers](engine-providers.md): the coding agents a run starts (Claude Code, Codex and
  Antigravity), their sign-ins, command lines, streams and limits, and what is still unconfirmed.
- [Engine queue](engine-queue.md): how the engine picks the next issue for each live project
  and starts its lead run, and what a project in shadow mode records instead.
  - [Getting started](queue-inputs.md)
  - [One pass](queue-pass.md)
  - [What a pass writes](queue-waits.md)
  - [When a pass runs](queue-dispatch.md)
  - [Merge on green](queue-merge.md)
  - [Required checks](queue-checks.md)
  - [A red pipeline](queue-red.md)
  - [One decision per pull request](queue-pulls.md)
  - [Merges that landed](queue-releases.md)
  - [A red main of a live project](queue-main.md)
  - [Trouble pushes](queue-pushes.md)
  - [Claims](queue-claims.md)
  - [Answers posted on GitHub](queue-answers.md)
  - [A conflicting PR](queue-conflicts.md)
  - [Answered review questions](queue-review.md)
  - [Limit full CI per repository](queue-limits.md)
  - [Trunk-based landings](queue-trunk.md)
  - [Tables and code](queue-tables.md)
- [The lead brief](engine-lead-brief.md): the rules a one-issue lead reads only for some kinds of
  change, and the reasons behind its brief's rules.
- [Engine pushes](engine-pushes.md): the new engine's ntfy pushes, the guard that keeps every
  instance but the live one off the owner's real topic, `engine:push`, and the push state and test
  pushes the API reads and asks for.
- [The website's numbers](website-numbers.md): the real counts the public website shows, where
  each comes from, the weekly issue that refreshes them and how a page shows one.
- [Engine report](engine-report.md): the daily report from the mirror's tables, printed, stored and
  pushed each morning, and `engine:report`.
- [Weekly message](weekly-message.md): the Monday notice of what shipped and up to ten ideas to
  approve, how the ideas are picked, its pages and answers, and `engine:weekly`.
- [Engine asks](engine-asks.md): what waits on the owner, from an ended run's answer and
  `engine:ask`, and the push a new decision sends.
- [Engine lessons](engine-lessons.md): lessons from `engine:lesson` and a run's denied commands,
  the briefs that show them, and the daily retro run.
- [The daily product review](engine-review.md): the per-project switch and the morning job that
  runs each product's own self-improving review (Seed's signals and brief).
- [The nightly docs check](engine-docs.md): the job that corrects the documentation and comments of
  the day's merged pull requests, what it may change and its limits.
- [The weekly direction review](engine-direction-review.md): the Monday job that checks each
  product and client against the owner's private direction file and files the gaps as issues.
- [Engine waiting](engine-waiting.md): what waits on the owner on GitHub, read by the tick every
  10 minutes and mirrored into the asks.
- [Deploy an update](deploy-updates.md): every deploy after the first, and rolling back.
- [HTTPS certificates](certificates.md): how each host gets its certificate, and retrying one.
- [Give operators access](operator-access.md): the first administrator, roles, and opening
  Grafana.
- [Operate the product with an agent](operator-mcp.md): an operator token, the MCP tools, and what
  to check when something breaks.
- [Run several projects on one server](several-projects.md): products that share one server and
  one Traefik, which services they share and which each keeps.
- [Publish a release](releases.md): a version tag publishes the images to Docker Hub.
- [Backups](backups.md): turn on the daily backup, and fix it when it is unhealthy.
- [Restore from a backup](restore.md): bring back the database, the files and the push keys, and
  rehearse it.
- [Sign in with Google and GitHub](sign-in-providers.md): registering the providers and what a
  person gets.
- [Bot check](bot-check.md): Cloudflare Turnstile on the forms that mail a typed address, off
  until its two keys are set.
- [Guest accounts](guests.md): "Try it now" without signing up, keeping the account, the limits
  and the clean-up.
- [Set up billing](billing.md): paid plans through Stripe, test mode first, then live.
- [Plans and limits](billing-plans.md): change a plan, add one, or add a limit a plan sells.
- [Billing for operators](billing-operator.md): the admin panel's Billing pages, transfers, and
  Stripe's dashboard.
- [The file store](files.md): Garage or another S3 store, its settings and the upload budget.
- [Add file uploads to a feature](file-uploads.md): upload and download files from a feature, and
  have photos made safe and small.
- [A person's data export](data-export.md): Download my data, what the ZIP holds and how it expires.
- [Imports](imports.md): bring records into a group from a file, and add a kind of file.
- [The catalog](catalog.md): a shop's items with photos, colours and sizes, edited in the admin
  panel; off unless a product turns it on.
- [Website analytics](analytics.md): count the public website's visits and clicks in a
  self-hosted Umami.
- [The blog](blog.md): write, schedule and publish posts in the admin app.
- [The contact page](contact.md): the website's form, where a message is kept, and how the owner
  hears of it by email and ntfy.
- [Seed's own blog posts](../libs/server/blog/seed-posts/README.md): the Markdown format of the
  posts the demo loads; a product deletes the posts and keeps the file.
- [The public demo](demo.md): the demo server, its sample data and nightly wipe, and what a
  database change updates.
- [Search insights](search-insights.md): the daily counts of what people search for in the palette,
  what is never stored, the `SEARCH_INSIGHTS` switch and the 90-day retention.
- [Background jobs](jobs.md): add a job, queue a run, repeat it, and what happens when it fails.
- [Find a failing request](find-a-failing-request.md): every log line of a request, from its id.
- [The self-improving review](self-improving.md): a daily agent reads the product's scrubbed
  signals and files issues that would improve it.
- [The review agent's brief](../infra/agents/self-improve.md): the rules the daily review follows.
- [Telegram bot](telegram.md): BotFather, the webhook, linking a chat, and adding a product's
  commands.
- [Slack app](slack.md): creating the app once, installing it in a workspace, and how its token
  is kept and removed.
- [The weekly digest](weekly-digest.md): the opt-in weekly e-mail of what others changed in a
  person's groups, its schedule and its one-click unsubscribe.
- [Offline in the SPA](offline.md): turn the offline layer or the WebSocket module off, or remove
  them.
- [The Android app](android.md): build it, make it the product's own and publish it on Google
  Play.
- [The iOS app](ios.md): build it, make it the product's own and publish it on the App Store.
- [Adding a feature](aggregates.md): every file of the notes aggregate, in order.
- [Make an aggregate work offline](aggregate-offline.md): read, and write, an aggregate with no
  network.
- [Link two aggregates](aggregate-relations.md): one aggregate naming another, with tags and notes
  as the example.
- [Delete, move and export an aggregate](aggregate-lifecycle.md): restore after delete, a move to
  another group, and the data export.
- [Connect a feature to the app](aggregate-extras.md): group settings, the overview, the inbox and
  the rest of the app.
- [Admin modules](admin-modules.md)
- [Translating](../i18n/TRANSLATING.md): the message catalogs, adding a string and adding a
  language.
- [Run the load tests](load-tests.md): run the k6 scenarios and build a large test group.
- [Measure how well agents work in Seed](../bench/README.md): the agent benchmark, its three
  tasks and how to read its results.
- [Run the browser tests](browser-tests.md): the Playwright specs in e2e/, and which of them CI
  runs.
- [Postgres upgrade](postgres-upgrade.md): once per server and major version, from an older
  Postgres 18 or major.

## Concepts

- [Architecture](architecture.md): how the apps, services and libraries fit together, and what each
  owns.
- [The three apps](apps.md): the SPA, the admin app and the public website, and how to deploy each.
- [Ids](ids.md): every id is a UUID version 7.
- [Capacity](capacity.md): how many users one server carries.
- [Trials, failed payments and cancelling](billing-lifecycle.md): a group's plan from checkout to
  cancellation, and its mails.
- [How offline reads work](offline-data.md): what the SPA keeps on the device and how it reads
  offline.
- [How offline writes sync](offline-writes.md): how a change made offline reaches the server, or is
  refused.
- [Sign-out and the device's data](offline-sign-out.md): what the SPA deletes, and keeps, when a
  person signs out.
- [The website's server](website-server.md): the small server layer the public website runs on,
  `@spy4x/preact-server`, which replaced Fresh.
- [The app shell](offline-app-shell.md): how the service worker starts the app with no network.
- [Attachments and profile pictures](attachments-and-pictures.md): files kept on a note or any
  record, and a person's picture in place of their initials.
- [One large group](large-group.md): how one group behaves from a thousand notes to a million.
- [Now](engine-overview.md): what `/` shows from the mirrored engine data, and how the engine's
  pages update live.
- [A project's page](engine-project-page.md): what `/projects/:name` shows of one project, and its
  lead limit stepper.
- [The admin overview](engine-admin-overview.md): the admin app's read-only cards at `/engine`.
- [Daily dollar limits](engine-budget.md): each group's daily limit, the only dollar limit, the
  call that sets it, and what it stops.
- [Pause the engine](engine-pause.md): the API call that pauses and resumes the new engine, its
  answers, the command that pauses one account, and who reads them.
- [A run's page](engine-run-page.md): what `/runs/:id` shows of one run, and how it updates live.
- [Projects](projects-page.md): what `/projects` lists for each project, its keys, and what its
  read costs.
- [Runs](runs-page.md): what `/runs` lists, its search, filters and keys, and what its read costs.
- [Daily digest pages](digest-pages.md): where `/digests` and a digest's page are, what they show,
  and why only the operator may read them.
- [Spend](spend-page.md): what `/spend` shows for today and for a month, its keys, and what its
  read costs.
- [Limits](limits-page.md): what `/limits` sets, whether pushes are on, the CPU limit, each group's
  daily limit and each project's lead limit, its keys, and what a conflict shows.
- [All groups](all-groups-page.md): what `/limits/groups` shows of every group at once, what
  counts as held, and its keys.
- [Priorities](priorities-page.md): how `/priorities` sets project weights and
  the longest wait as one draft with one Save, and what a conflict keeps.
- [Add a project](engine-projects.md): how `/projects/new` registers a repository at lead limit 0,
  and what it refuses; how the API sets a project's lead limit, sets it live and stops it.

## Reference

- [Every task](development.md): every `deno task`, what it does and where it is explained.
- [Settings](settings.md): every variable of the env file.
- [Writing the docs](writing-docs.md): how a guide here is written and published.
- [API errors](api-errors.md): the one error body every API answer that is not a success has.
- [API reference](token-api.md): personal API tokens and the group, notes, files and tags API they
  reach.
- [MCP server](mcp.md): the read-only tools over the engine data, for an operator's token or an app
  they approve.
- [Security headers](security-headers.md)
- [Files and identity reference](files-reference.md): profile picture state, routes, audit codes and
  the upload ledger.
- [Data export reference](data-export-reference.md): the export's routes, answers and idempotency.
- [Telegram reference](telegram-reference.md): the link code format and the row a link is.
- [The catalog reference](catalog-reference.md): every admin route of the catalog.
- [Deploy reference](deploy-reference.md): the Podman Compose fallback and the unpinned nginx base.
- [Woodpecker CI setup](woodpecker-ci-setup.md)
- [Handoff](handoff.md): the map of the repository, decisions made, traps.
- [Domain libraries](../libs/domain/README.md): what belongs in `libs/domain` and what it may
  import.
- [Platform libraries](../libs/platform/README.md): what the SPA and the admin app share.
- [How calls travel](how-calls-travel.md): a note write, a group call and a profile call, file by
  file, from the SPA to Postgres and back to other tabs.
- [Contributing](../CONTRIBUTING.md)

## Design

- [Stack](stack.md)
- [Principles](principles.md)
- [Built for agents, readable by people](ai-first.md): what makes a product easy for an AI agent
  to read, change, debug and run, how Seed measures up, and the rules and checks that keep it.
- [Runtime policy](runtime-policy.md)
- [Decisions](decisions/): [ADR 001](decisions/001-deno-platform-template.md),
  [ADR 002](decisions/002-realtime-transport-and-sync.md),
  [ADR 003](decisions/003-swappable-transport-and-local-data.md)
- [Design brief](design/brief.md): who Issuemill is for, its job, its voice and brand, and the
  products it measures itself against.
- [Laying out a screen](design/ui-layout.md): how the SPA's screens place preact-components'
  primitives.
- [Dashboard mockups](design/mockups/dashboards/README.md): the Now, Trends and day page designs
  as screenshots, with the command that draws them again.
- The website: requirements, `design/website/report.md` (not in the public copy): what the public
  website should become, the product shape and prices it sells, and what the product needs first.
  With it, [the wireframes and final text](design/website/pages.md) and
  [the first ten posts](design/website/posts.md).
- The product's name and domain, `design/website/name-and-domain.md` (not in the public copy): why
  Issuemill cannot be kept, the new name, its domain and what a trademark costs in the US and
  Singapore.
- [Extraction inventory of a private app](financy-extraction-inventory.md)
- [Screenshots](screenshots/): `record.ts` re-records the README's pictures, and `admin-video.ts`
  (`deno task video:admin`) the website's admin panel video, under [its
  music](screenshots/MUSIC.md).
- [The website's pictures](../apps/mpa/screenshots/README.md): the panel's screenshots on the home
  page, taken by `deno task --cwd apps/mpa screenshots`, and the Open Graph card each page shares,
  drawn by `deno task --cwd apps/mpa og`.
- [The website's videos](website-videos.md): one video per page and per post, who makes each,
  the screens it shows and when it is made again.
- [Cutting a recording](video.md): `deno task video:cut` turns a talking-head recording into the
  long cut, one Short, captions, a Kdenlive project and the packaging drafts.

## Archive

Superseded designs, kept for their reasoning. Each says on its first line what replaced it.

- [Group sync design](archive/group-sync.md)
- [Group sync product requirements](archive/group-sync-platform.md)
- [Realtime transport analysis](archive/realtime-websockets.md)
