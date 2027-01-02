# The public demo

The template's own server runs a public demo of the product. Anyone opens it with one click as a
guest ([guest accounts](guests.md)), or signs up with their own address, by password or with
Google or GitHub, and starts in a workspace full of sample data: a
group they own, and two groups of made-up people where they are an editor and a viewer. The
database is wiped and seeded again every night at midnight Pacific time, so whatever visitors do
lasts a day at most. Each visitor works in groups nobody else can see. The one shared account is
the admin panel's public administrator, which the API limits ("Visitors try the admin panel too"
below).

It is off unless `DEMO_MODE=true`. A product started from the template never turns it on: its
server holds real people's data. As a second guard, the worker refuses to wipe a database that has
accounts and none of the demo's fake people (a password on an `example.com` address other than
`admin@example.com`), and logs the refusal every minute; a demo starts on an empty database.

## Turning it on

Set `DEMO_MODE=true` in the server's env file (`infra/envs/.env.prod`, which `deno task deploy`
copies). The worker, the SPA and the API read it (`infra/compose/compose.shared.yml`); the API
needs it only for the admin panel's public administrator.

## Turning it off

Unset `DEMO_MODE` and deploy. The nightly wipe stops and the data stays. The public
administrator's password is published, so the API retires that account before it answers its first
request (`apps/api/services/demo-admin.ts`): the account loses its role, is blocked, and its
sessions and push devices end. The API does not start when that fails. While the demo is off, the
API also refuses every password sign-in with that address without checking the password. The owner's
private administrator (`DEMO_ADMIN_PASSWORD`) keeps working.

Turning the demo on again on the same database wipes it and seeds it again, because the worker
finds its public administrator retired. Only the tables that survive every nightly wipe stay
(`KEPT_TABLES`, "What it does" below).

The worker gets `AUTH_PEPPER` in every product, not only when `DEMO_MODE=true`, because
`operator:create` ([Operator access](operator-access.md)) runs in its container and hashes the new
administrator's password with the API's pepper. On the demo, the reset hashes the demo
administrators' passwords with it too (`readDemoAdmins` in `apps/worker/demo/options.ts`).

## A demo on its own host

A product with real users keeps guests off its production app and runs the demo as a deployment
of its own, with its own database. The website's try links then go to that demo:

| Deployment | Env file lines                                                                          |
| ---------- | --------------------------------------------------------------------------------------- |
| Production | `DEMO_ORIGIN=https://demo.example.com`, `GUEST_MODE=false`, and `DEMO_MODE` left unset |
| The demo   | `DEMO_MODE=true`, `DOMAIN=demo.example.com`, and its own database                       |

`DEMO_ORIGIN` must be an `https://` origin with no path; anything else stops the website at
start. Sign-in and sign-up links stay on the production app.

`DEMO_SIGN_UP_URL`, set on the demo to the full address of the production sign-up page, ends a
guest's banner there with a link, "Create your real account". Unset means no link. Anything but an
http(s) address stops the API at start.

The demo's banner also gives a guest one thing to try, "Try it: Open a sample note" (from
`apps/spa/src/guest-task.ts`), once the group's notes are loaded. Opening a note hides that line in
that browser for good.

## What it does

| Part | Where | What |
| --- | --- | --- |
| Population | `apps/worker/demo/fake-content.ts` (names, themes, notes), `fake-data.ts` (`fakeDemoData`), `seed.ts` (`seedDemo`), `history.ts` | 140 fake people with Western names, all on `example.com`, and their history counted back from the moment of the seed: sign-ups mostly in the last two months, on a curve that grows towards now, and about a third earlier, up to eight months back, sign-ins on weekday rhythm from their own browsers (IP addresses from the ranges reserved for documentation), open sessions, a few on Google or GitHub, with a second factor, unverified or blocked. 14 groups of different sizes whose members, tags, notes and invitations arrive over weeks, written by several members, and 16 small groups that recent sign-ups started together. More small groups, named after a city, start in the past weeks, and fewer of them write in each later week, so every row of the dashboard's Retention table falls (`fake-cohorts.ts`); with `NOTES=false` they exist but show no activity after their first week. About half the people keep a few notes in their own first group, and some renamed it. Ten of them pay: active, past due, cancelled, ending and in trial, with a payment a month, under provider ids marked `_fake`; no provider is called. Picked by the day, so each day looks a little different. The people sign up through the API's own sign-up with one random password nobody knows. Claire Hartley, whom the admin video follows, is always there, with two namesakes so its search for "hartley" finds three people, with two sessions: Firefox on Windows and Safari on iPhone, and edits in one small shared group. |
| Sample groups | `fake-data.ts` (`fakeWorkspace`), `seed.ts` (`seedWorkspace`), started by the starter-data job (`libs/server/jobs/starter-data.ts`) | Every new account gets three themed groups, with the population's people as members, tags, notes, invitations and a few attached images and PDFs (`sample-files.ts`, put in the file store by the worker), and opens the one it owns. |
| Get-started checklist | `apps/spa/src/views/OnboardingView.tsx` | The Notes page's "Get started" checklist starts with "Invite someone to your group" already done, because every sample group already has members. A guest's checklist starts collapsed under "First steps" and has no "Keep your account" step. |
| Sign-in and sign-up pages | `libs/ui/auth/auth-screen.tsx` (`DemoNotice`), `apps/spa/src/state/demo.ts` | One short sentence above the form: the demo is public and wiped every day, and other visitors can see your email address. The rest is folded under "More about the demo", so the form stays on a phone's first screen: every new account, guest or not, starts with sample data, and the admin panel is public, so other visitors can see your email address and IP address until the next wipe. These texts say "every day", because midnight Pacific time is daytime for many visitors. A guest's banner gives the wipe's time in the visitor's own time zone. The SPA reads `demo` from its `/config.json` (`SPA_DEMO` in `apps/spa/public-env.allow`, which compose sets from `DEMO_MODE`). |
| Wipe | `apps/worker/demo/wipe.ts` | Empties every table except `KEPT_TABLES` (the migration history, the backup status, the blog's posts, their videos and where they were shared, the contact links, the newsletter's subscribers, unsubscribes and send log, the queue of file deletions and the engine's time zone) in one transaction. It first queues every attached file's object and every profile picture, which the worker's nightly clean-up then deletes from the file store. Ids are not restarted, so nothing cached under an old id describes a new row. |
| Nightly reset | `apps/worker/demo/reset.ts`, `run.ts`, started in `apps/worker/+main.ts` | Checks every minute. When the date in `America/Los_Angeles` changes, it wipes, seeds the population and schedules the nightly cleanup again. After a deploy it seeds at once only when the day's population is missing, the public administrator (`demo-admin@example.com`) is missing or no longer an administrator, an operator account other than the public and the private administrator exists, or `DEMO_ADMIN_PASSWORD` is set and the private administrator is missing. A visitor cannot make it fail by taking a seeded address between the wipe and the seed: every way to claim an address (a password sign-up, a sign-in code, an address change, Google or GitHub) waits for a code mailed there, or for the provider to vouch for it, and `example.com` takes no mail. A failed reset is tried again a minute later; a worker that restarts in between keeps the half-seeded demo until the next midnight. |

**A product without notes.** With `NOTES=false` ([Start a
product](https://github.com/spy4x/seed/blob/main/docs/start-a-product.md#settings)),
the population and the sample groups get no notes, tags or attachments: no group's notes, nobody's
own notes, no welcome note for the fake people, no notes import and no sample files. The groups,
members, invitations, billing and newsletter stay, and the nightly wipe runs as before. The tables
stay too. Tags stay on in the product, so a visitor can still make them; the seed writes none,
since its sample tags label its sample notes.

**Why a job, not sign-up itself.** Every sign-up (password, Google, GitHub, a guest) already
queues the starter-data job in its own transaction, and the worker runs it within a second. While
the demo is on, that job writes all sample groups in one transaction before writing the welcome
note. The worker waits for the disk once instead of hundreds of times. If the transaction fails,
none of the sample groups' rows remain in the database.
A slow or failing write never fails a sign-up, and a failed job is retried. In the demo, a guest's
start waits up to 10 seconds for this job, so `/try` opens on a sample group, not on an empty first
group; a slower job still lands later, and its commit tells the open page, which then moves to the
sample group. Sign-up and guest start outside the demo never wait for it.
An account that is in any group besides its first one has its sample groups already and gets
nothing more, so a retry or a second sign-in adds nothing. The population's fake people get none.

**Visitors try the admin panel too.** Every reset creates a public administrator,
`demo-admin@example.com` with the password `try-the-admin-panel` (`PUBLIC_DEMO_ADMIN` in
`libs/server/auth/demo-accounts.ts`). The admin app's sign-in page shows both and signs in with
them in one click. The website does not mention the account. The API learns of the demo from
`DEMO_MODE`, and the admin app asks it through `GET /api/auth/demo`,
which answers the account only while the demo is on. Visitors see everything an administrator
sees, other visitors' addresses, IP addresses and devices included. The owner decided this on
2026-11-04, reversing the decision of 2026-10-20: "Previously, we thought that people can see what
other people do in the app, like IP addresses and email addresses, but I don't care anymore. Let
them see everything."

The account is shared, so the API keeps visitors from taking it over or reaching past the demo:

- It works on the admin host only. The SPA's host refuses its sign-in, and the admin host has no
  route that changes an account. A browser keeps its session cookie to the admin host, but a
  script can send that cookie anywhere, so the API's admin host gate
  (`apps/api/middlewares/admin-host.ts`) answers 401 and `DEMO_ADMIN_ELSEWHERE` to its session on
  every other host. Nobody can change its password, address or second factor, or delete it.
- A wrong password never locks it, so one visitor cannot lock the others out. The sign-in's
  limit per network address still holds: its sign-in never sets or honours a device cookie
  ([several-projects.md](several-projects.md#the-proxy-network)).
- `apps/api/routes/admin/demo-guard.ts` refuses it the actions that outlive the nightly wipe or
  reach real people or services, with 403 and `DEMO_REFUSED`: the blog (posts, sharing channels
  and shares) and contact links (the website's own content, which the wipe keeps), the catalog
  (its published items and tracking links show on the website), billing's refund, free time and
  cancel (a production server's provider is Stripe or off, never the fake one) and its gifts of a
  plan, with the rest of the billing area, the newsletter's
  remove and resend, background jobs, any write to the engine (the area only reads it today),
  role changes and password-reset mail. Blocking people,
  ending sessions, removing devices and tokens, and the groups' actions work on the demo's data,
  which the wipe empties. Visitors' accounts are in that data, so removing a member from a group
  or transferring a group sends that person an in-app notification
  (`libs/server/groups/admin-groups.ts`), and a visitor may be the one who gets it.
- Reading a group's last payment (`GET /billing/:groupId/payment` in
  `apps/api/routes/admin/billing.ts`) is a read, so the guard lets it through, and it asks the
  server's provider live for the demo group's subscription: on a production server with billing
  on, that is a request to Stripe.
- The newsletter's list and export show it only the subscribers on example domains (RFC 2606),
  so the website's real subscribers stay hidden. The newsletter's remove and resend, which
  only the private administrator below can do, show to it as `news:***` in the audit log, in the
  log's CSV export and in the audit trail on that administrator's own page. The subscriber's
  masked address (`news:j***@e***.com`) stays visible to the private administrator alone, in the
  same three places (`identifierForPublicDemo` in `apps/api/routes/admin/demo-guard.ts`).
- It cannot act on the owner's private administrator below, and the reverse: the admin panel
  refuses an action on an equal or higher role.

The worker treats a missing or demoted public administrator like any other surprise and wipes and
seeds again within a minute.

The owner also keeps a private administrator there: set `DEMO_ADMIN_PASSWORD` (8 to 50 characters)
in the server's env file, which is encrypted, and deploy. Every reset then creates
`admin@example.com` with that password after the public one, both hashed with the API's
`AUTH_PEPPER` (the worker receives it), and it signs in to the admin app with no demo limits. A
changed password takes effect at the next reset. The worker refuses to start when the password
breaks the rule or the pepper is missing. These two administrators are the only operators the
reset tolerates: any other makes the worker wipe and seed again within a minute, and so does the
private one missing while the setting is on. The reset seeds no operator history or backup, so
the admin panel shows the demo as it is.

The admin panel's Stats page says "Stats are off" and names `UMAMI_API_URL` and `UMAMI_API_TOKEN`:
the demo's server sets only the website's tracker (`MPA_UMAMI_ORIGIN`, `MPA_UMAMI_WEBSITE_ID`),
and the demo has no fake Umami to read ([analytics.md](analytics.md#stats-in-the-admin-app)). Above
that, the page's "From sign-up to upgrade" section shows sample numbers and says so. With stats off,
an item's "Share links" card says "Turn on stats to see visits per link." Stats adds no table, so
the wipe and the seed are unchanged.

In development, `deno task db:seed` adds `admin@example.com`, an administrator, so the admin app
can be tried locally, with what an operator did over the weeks (blocks, a reset mail, a refund,
time given, Pro given free to a group whose plan ended, exports) and a finished backup, so the
System page shows a healthy server. The development billing provider answers a customer's last
payment from the seeded subscription (`libs/server/billing/fake-payments.ts`): nothing for a trial,
every seat's price at the start of the period, and refunded once the operator's refund is on record.
The public demo gets neither: it has no operator history, and its server's own backup service
records the backups.

## When the database changes

A change to the database structure (a new, renamed or dropped table or column, a new aggregate)
updates the demo in the same PR:

- **The wipe** empties every table it finds, so a new table needs no change (the guest tables
  `guest_events`, `guest_switches` and `guest_reminders` are wiped like the rest; the seed writes
  no guests, because every visitor who presses "Try it now" makes one). A table that must
  survive the night goes into `KEPT_TABLES`, with the reason, and references no table the wipe
  empties: `TRUNCATE ... CASCADE` would empty it too.
- **MCP OAuth** records (`mcp_oauth`) and the approvals they belong to (rows of `api_tokens` with an
  `oauth_client_id`) are wiped every night. The seed writes neither, because only a visitor can
  authorize an assistant. App credentials (`app_credentials`) are wiped too, and the seed writes
  none: a secret is shown once, so seeded ones could connect nothing.
- **The sign-in review** (`users.sign_in_review_since`, set by a password reset until the person
  reviews their other ways in) goes with the users. The seed writes none, because no seeded person
  reset a password.
- **Replaced subscriptions** (`billing_replaced_subscriptions`) are wiped with their holders.
  The seed gives nobody a previous subscription.
- **Founding places** (`billing_founding_places`) are wiped like the rest, and the seed writes
  none, because Seed's plans have no founding rate.
- **Personal plans** (`user_subscriptions`, `user_billing_customers`) are wiped like the rest, and
  the seed writes none, because Seed ships no plan a person pays for.
- **Weekly messages** (`weekly_messages`, `weekly_message_ideas`) are wiped like the rest, and the
  seed writes none: only `engine:weekly` on the host creates them.
- **Search counts** (`search_counts`, [Search insights](search-insights.md)) are wiped like the
  rest and seeded with sample queries over the last days (`apps/worker/demo/search-counts.ts`).
- **Blog posts and newsletter history survive the wipe.** They are the website's own. The seed
  replaces only its fake subscribers and issues, and deleting an issue also deletes its delivery
  marks (`subscriber_send_recipients`) and its refusals (`subscriber_send_failures`).
  The wipe keeps the issue content and restores pending blog and newsletter jobs with their
  schedules, claims and retry counts. The worker fills gaps with `queueDueBlogJobs`.
- **The contact links survive the wipe** for the same reason: `contact_links` holds the
  website's real contact channels, and the demo seeds none. `deno task db:seed` in development
  adds three sample links (`libs/server/contact-links/sample-links.ts`).
- **The contact messages are wiped and never seeded.** `contact_messages` holds what visitors sent
  through the website's contact page ([contact.md](contact.md)): real people's addresses, which
  fake data must not imitate. The wipe empties the table like any other.
- **Feedback is wiped and seeded again.** The wipe empties `feedback` and `feedback_replies` like
  every other table, and the seed writes four messages from the fake people
  (`apps/worker/demo/feedback.ts`). Two are new and two are done. One has the sender's consent
  to be quoted by name and operator approval as a testimonial. Another has a reply shown as sent.
  Nobody can reply in a demo: the form opens, and the send is refused to every administrator. The
  public administrator sees only these seeded messages, even when a real sender uses an example
  address. In development a done item names the administrator.
  The public demo creates its public and optional private administrators separately and passes
  `adminPassword: null` to the seed, so `done_by` stays null.
- **The catalog is demo data**: the wipe empties its tables (its photos' files are queued with
  every other image's), and the seed writes the sample catalog again
  (`libs/server/catalog/sample-catalog.ts`): three categories and six items with colours, sizes and
  a size chart, one of them sold out and one a draft, without photos, and four sources. No
  tracking link is seeded: the first "Copy link" makes one. Issuemill keeps the
  catalog off; a product that turns it on and runs the demo gets the sample items.
- **The seed** writes what a visitor should see. A new feature gets fake rows in
  `apps/worker/demo/fake-data.ts` and `seed.ts`, written through the feature's own repository, so
  the population and every new account's sample groups show it. A renamed or dropped column breaks
  the seed's raw SQL, which writes the past the app's own code cannot (`apps/worker/demo/history.ts`
  and `seed.ts`: `users`, `auth_*`, `group_members`, `audit_events`, `subscriptions`,
  `billing_*`, `user_totp`, `backup_status`); fix it there. The seed dates rows after
  writing them, so it then renumbers the `audit_events` and `auth_audits` rows written since it
  started to follow their times (`orderIdsByTime`), because feeds sort by id.
- **The token API's call counts** (`api_calls_daily`, [token-api.md](token-api.md)) are demo data:
  the wipe empties them, and the seed gives three themed groups calls on the last 30 UTC days, one
  of them thousands a day (`apps/worker/demo/api-calls.ts`).
- **Imports** (`imports`, `import_records`, [imports.md](imports.md)) are demo data: the wipe
  empties both, and the seed writes one saved notes import in the first themed group, whose
  batch is a few of its owner's notes (`fromFile` in `fake-data.ts`, `seedImport` in `seed.ts`).
- **Approved apps** (`mcp_oauth`, `app_credentials` and the rows of `api_tokens` with an
  `oauth_client_id`, [mcp.md](mcp.md#connect-an-app)) are wiped like the rest and seeded with
  nothing: only a person can approve an app, and a secret is shown once, so seeded credentials
  could connect nothing.
- **The engine's runs** (`runs`, `run_events`, `retained_runs`, `retained_run_prs`,
  [engine-runs.md](engine-runs.md)) are wiped like
  the rest and seeded with nothing: only `engine:run start` on the host adds a run.
- **Nightly documentation checks** (`docs_runs`, [engine-docs.md](engine-docs.md)) are wiped
  with their saved progress. The demo runs no checks and seeds none.
- **The engine tables** (`engine_*`, the transcript tables `engine_sessions` to
  `engine_session_prs` included, [engine-mirror.md](engine-mirror.md)) are wiped like the rest and
  seeded with nothing. This includes the [message expiry markers](engine-import.md#message-expiry).
  The demo runs neither the mirror nor the transcript import. The
  dashboard views (`v_*`) read those tables, so they show no rows on a demo server and need no
  change.
- **Added projects and checkouts** (`projects_added`, `engine_checkouts`,
  [engine-projects.md](engine-projects.md)) are wiped like the rest and seeded with nothing: a
  demo server has no checkouts, so "Add project" answers that the repository has none there.
- **Lead limits set here** (`project_lead_limits`,
  [engine-projects.md](engine-projects.md#set-the-lead-limit))
  are wiped like the rest and seeded with nothing: a demo server has no projects with a page, so
  there is no limit to set. The view `v_lead_limits` reads that table and the mirrored limits, so
  it shows no rows and needs no change.
- **Project accounts** (`project_accounts`, and `engine_accounts` among the `engine_*` tables,
  [engine-projects.md](engine-projects.md#set-the-group)) are wiped like the rest and seeded with
  nothing: a demo server has no projects with a page and no Claude sign-ins, so there is no account
  to show or set. `runs.account` and `engine_usage.account` need no seed, since no run or reading is
  seeded, and neither do `engine_accounts.provider` and `runs.provider`
  ([engine-providers.md](engine-providers.md)), which default to Claude Code.
- **Account commands** (`account_commands`, [queue-dispatch.md](queue-dispatch.md#accounts)) are
  wiped like the rest and seeded with nothing: only `engine:settings set command` on the host
  fills it, and a demo server has no Claude sign-in for the usage ping to run as.
- **Account pauses** (`engine_account_pauses`, [engine-pause.md](engine-pause.md#pause-one-account))
  are wiped like the rest and seeded with nothing: only `engine:settings set account-pause` on the
  host fills it.
- **Group pauses** (`engine_group_pauses`, [engine-pause.md](engine-pause.md#pause-a-group)) are
  wiped like the rest and seeded with nothing: a demo server runs no engine for a group pause to
  hold.
- **Account groups** (`account_groups` and `project_accounts.group_id`,
  [engine-projects.md](engine-projects.md#groups)) are wiped like the rest and seeded with nothing:
  with no Claude sign-in and no project, there is no account to put in a group. The paired foreign
  key `project_accounts_account_group_fkey` has been dropped so projects and accounts move
  independently between live groups. Membership weights are wiped with the rows and default to 1
  when an account joins.
- **Group daily limits** (`group_daily_limits`,
  [engine-budget.md](engine-budget.md#a-groups-daily-limit)) are wiped like the rest and seeded
  with nothing: a demo group owns no account, so Limits shows no group limit, and a demo server
  runs no engine for a limit to hold.
- **Project stops** (`project_stops`, [engine-projects.md](engine-projects.md#stop-a-project)) are
  wiped like the rest and seeded with nothing: a demo server has no projects with a page, so there
  is no project to stop.
- **The engine's own lead ceiling** (`engine_ceiling`,
  [engine-projects.md](engine-projects.md#set-the-lead-ceiling)) is wiped like the rest and seeded
  with nothing: a demo server runs no engine.
- **The engine's own CPU limit** (`engine_load_limits`,
  [queue-limits.md](queue-limits.md#set-the-cpu-limit)) is wiped like the rest and seeded with
  nothing: a demo server runs no engine.
- **Workstation CPU settings and the last applied budget** (`engine_workstation_cpu`) and the last
  check of them (`engine_workstation_cpu_status`) are wiped nightly and left empty because the demo
  runs no engine.
- **The engine's own priorities** (`project_priorities` and `engine_priority_policy`,
  [queue-limits.md](queue-limits.md#set-the-priorities)) are wiped like the rest and seeded with
  nothing: a demo server runs no engine.
- **The push state and test pushes** (`engine_push_state` and `engine_push_tests`,
  [engine-pushes.md](engine-pushes.md#push-state-and-test-pushes)) are wiped like the rest and
  seeded with nothing: a demo server runs no dispatcher, so the read answers no state.
- **The engine's own pause and usage** (`engine_pause`, `engine_usage` and `engine_quota_history`,
  [queue-inputs.md](queue-inputs.md#what-it-reads)) are wiped like the rest and seeded with nothing:
  a demo server runs no engine.
- **Answers and inbox triage** (`ask_answers` including `pending_decision_issue`, `waiting_triage`,
  [engine-asks.md](engine-asks.md#answers-to-needs-you))
  are wiped like the rest and seeded with nothing: a demo server mirrors no asks, so it has nothing
  to answer.
- **The engine's queue** (`queue_items`, `tick_decisions`, `queue_projects`, `queue_plan`,
  `tick_load_holds`, `tick_passes`, `tick_parked_events`, `recovery_claims`, `tick_red_mains`,
  `red_main_streaks`, `tick_release_steps`, `tick_push_marks`, `queue_releases`, `pull_steps`,
  [engine-queue.md](engine-queue.md)) is wiped like the rest and seeded with nothing: only
  `engine:tick` and the dispatcher (`engine:dispatch`) on the host fill it. The demo has no
  project opted into the merge trial, manual merging or default-branch restart.
  `queue_projects.merge_all`, `queue_projects.manual_only`, `queue_projects.restart_main` and
  `queue_projects.reserve_files` default to false, `queue_projects.approval_checks` defaults to an
  empty list, `queue_projects.trunk_check` defaults to NULL, and all reset with the project row. So
  does
  `queue_projects.repo_name`, which is NULL until the tick reads it.
- **The engine's pushes** (`pushes`, [engine-pushes.md](engine-pushes.md)) are wiped like the
  rest and seeded with nothing: only the engine on the host sends them.
- **The engine's asks** (`asks`, [engine-asks.md](engine-asks.md)) are wiped like the rest and
  seeded with nothing: only an ended run and `engine:ask` on the host add them.
- **The engine's lessons** (`lessons`, [engine-lessons.md](engine-lessons.md)) are wiped like the
  rest and seeded with nothing: only an ended run and `engine:lesson` on the host add them.
- **The engine's file reservations** (`file_reservations`,
  [engine-runs.md](engine-runs.md#inside-a-run)) are wiped like the rest and seeded with nothing:
  only `engine:agent-run reserve` on the host adds them.
- **The engine's issue links** (`issue_links`, [engine-runs.md](engine-runs.md#inside-a-run)) are
  wiped like the rest and seeded with nothing: only `engine:agent-run link`, the settle of a
  waiting or planning run and the tick's blocker states, all on the host, add them.
- **The engine's waiting list** (`waiting`, `waiting_checks`,
  [engine-waiting.md](engine-waiting.md))
  is wiped like the rest and seeded with nothing: only the tick on the host reads GitHub into it.
- **Slack installs** (`slack_installs`, [slack.md](slack.md)) are wiped like the rest and seeded
  with nothing: a row holds a real workspace's bot token, which fake data must not imitate, and
  the demo has no Slack app. It seeds no installer Slack ID either.
- **Data exports** need no change: the wipe empties `data_exports`, the seed writes none (a ready
  row would have no file behind it), and the nightly clean-up deletes the files the wipe left in
  the file store. A new table that holds a person's data adds a section to the export instead
  ([data-export.md](data-export.md)).
- **Profile pictures** (#228) need no change either: the seed gives nobody a picture, so every
  avatar shows initials, and the wipe queues every picture a visitor uploaded for the clean-up,
  with the original and every processed width in `images` and `image_variants` (#464).
- **The weekly digest** (#210, [weekly-digest.md](weekly-digest.md)) needs no change: the wipe
  empties `weekly_digests` with every account, and the seed turns nobody's digest on, so the demo
  mails no fake address.
- **Referrals** (#741, [billing.md](billing.md#referrals)) are demo data: the wipe empties
  `referral_links`, `referrals` and `referral_credits`, and the seed gives the first paying
  group a link and a referral in every status (`apps/worker/demo/referrals.ts`): a rewarded one, a
  revoked one with a failed credit, one the worker refused and two pending ones. The admin app's
  billing page lists them.
- **One-time purchases** ([billing.md](billing.md#one-time-purchases)) are demo data: the wipe
  empties `billing_purchases` and `billing_refunds`, and the seed gives the first paying group
  three purchases and a group without a subscription one (`apps/worker/demo/purchases.ts`), so the
  admin app's billing page and the group's own page both have some to list.
- **The tests** share `tests/integration/demo.ts` and run side by side:
  `demo-reset.integration.test.ts` checks that the wipe leaves every table but the kept ones empty,
  `demo-seed` that the seed's counts match the fake data and what a new account's sample groups
  hold, `demo-history` what the admin's dashboard and billing read from the seed, and `demo-admins`
  the two administrators. Run all four.
