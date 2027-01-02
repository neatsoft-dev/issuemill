# The website's numbers

The public website shows Issuemill's real numbers from the owner's own runs, since nobody else can
sign up. This page says where each number comes from, how they are refreshed every week, and how a
page shows one.

**You need:**

- a worktree of this repository on the owner's workstation, where Postgres answers on
  `127.0.0.1:5442`;
- the age key in the main checkout, which decrypts `infra/envs/.env.prod` and its database
  credentials.

## Refresh the numbers

1. In a fresh worktree, copy the age key from the main checkout. It prints no value. `<dotfiles>`
   is the folder of the dotfiles checkout:

   ```sh
   deno run --allow-read --allow-write --allow-run=git <dotfiles>/tools/env-key-copy.ts
   ```

2. Copy the encrypted production file in from the private repository
   ([The env file](homelab.md#the-env-file)), then decrypt it:

   ```sh
   deno task env:decrypt
   ```

3. Run the task. It opens one read-only connection and rewrites `apps/mpa/numbers.json`:

   ```sh
   DB_HOST=127.0.0.1 DB_PORT=5442 deno task website:numbers
   ```

4. Read the result line: `changed` says whether the file moved.
5. Check the diff: the dates moved forward, no number fell without a reason, no name appears.
6. Open a pull request with the diff.

The connection sets `default_transaction_read_only`, and every read runs in one read-only
transaction, so Postgres refuses any write. The same records give the same file, byte for byte:
keys are sorted, and the only dates are the period's.

## Where each number comes from

Every number is all-time, from the first run of either engine to the last. Counts only: the file
never holds a project, repository or issue name.

| Field                                | What it counts                                                                                   | Source                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `period.from`, `period.to`           | The engine day (`engine_local_day`, `ENGINE_TIME_ZONE`) of the first and the last run started      | `started_at` of `engine_runs` and `runs`                     |
| `period.days`                        | Days from `from` to `to`, both counted                                                           | the two dates                                                |
| `runs.total`                         | Lead runs that ended; running ones are left out                                                  | `engine_runs` with no parent and `mode = 3`, `runs` with `mode = 3` |
| `runs.done`                          | Finished their issue                                                                             | status `done`                                                |
| `runs.parked`                        | Parked or handed their merge on                                                                  | status `parked`                                              |
| `runs.waiting`                       | Waited on other issues before it could go on                                                     | status `waiting`                                             |
| `runs.blocked`                       | Stopped to ask the owner for a decision                                                          | status `blocked`                                             |
| `runs.failed`                        | Failed, out of time, budget or turns, stopped, or refused at the usage limit or the sign-in      | `failed`, `timeout`, `budget`, `turns`, `stopped`, `limited` |
| `projects`                           | Repositories a lead run worked an issue in                                                       | the repository of each lead run's `issue`                    |
| `mergedPrs.total`                    | Merged pull requests a headless run's session names                                              | `engine_session_prs`, `v_sessions`, `engine_pr_stats`        |
| `mergedPrs.reviewed`                 | Those a session naming them reviewed at least once                                               | `v_sessions.review_rounds`                                   |
| `mergedPrs.firstRoundPasses`         | Reviewed ones where every reviewing session had no more rounds than pull requests                | `review_rounds` and `prs` of `v_sessions`                    |
| `costPerMergedPr.medianCents`, `p90Cents` | Median and 90th percentile of a merged pull request's cost, in whole cents                  | `engine_runs.cost_micros`, `runs.cost_micros` or `estimate_micros` |

How the rules decide the edge cases:

- **Both engines, once.** A new-engine run that the mirror also holds is counted from the mirror.
  A new-engine status code is read by its name, as `STATUS_NAMES` in
  `libs/server/engine-runs/run.ts` gives it. An unknown status stops the task instead of being
  dropped.
- **One repository across the rename.** `ringmaster-next` and the prototype count as
  `spy4x/ringmaster`. A pull request named as `spy4x/ringmaster` before 2026-11-28 is the
  prototype's, the same cut `v_pr_stats` uses.
- **Cost.** Costs are at API prices, as the runs record them; the owner pays by subscription. A
  run's cost is split evenly over the merged pull requests its session names. A run that merged
  nothing is charged to none, so the cost per merged pull request leaves out failed work.
  Percentiles interpolate as Postgres's `percentile_cont`, then round half up to cents.
- **First-round passes.** `review_rounds` counts per session, not per pull request. A session with
  three pull requests and three rounds counts as one round each.

The cost post's section "How do I count the numbers on the home page?" explains these rules to
visitors, so a change to them changes that section too.

## The weekly issue

A timer runs `deno task website:numbers-issue` every Monday at 09:00. It opens one issue in
spy4x/issuemill titled "Refresh the website's numbers, week of" and that Monday's date. The issue
asks a lead to run the steps in [Refresh the numbers](#refresh-the-numbers).

- It finds the open issue by the hidden line `<!-- website-numbers-refresh -->` in its body, from
  the owner's account. When one is open, it updates that issue's title and body instead of opening
  a second. When two are open, it updates the oldest and its result line warns about the others.
- The issue carries `p2-high` and `documentation`, and goes in the open milestone due first. The
  engine's planner then takes it with that milestone's work.
- The body goes to `gh` through `--body-file`, a private temporary file deleted after the call.

Install its timer as [Run the engine's jobs](homelab-engine-jobs.md#the-weekly-numbers-issue) says.

## Show a number on a page

`apps/mpa/numbers.ts` exports the file, typed, and `websiteNumber`. A page shows a number only
through `websiteNumber`, which returns the value with the period it covers, or `undefined` when
the file lacks either:

```ts
import { websiteNumber } from "@/numbers.ts"

const merged = websiteNumber((n) => n.mergedPrs?.total)
// { value: 910, from: "2026-11-06", to: "2026-12-01" }, or undefined: render nothing
```

Always print the dates next to the number. Cents are whole numbers: format them as money on the
page.

## Add a number

1. Add the field to `WebsiteNumbers` in `apps/mpa/numbers.ts`, optional, with an integer type.
2. Read what it needs in `readRows` in `infra/scripts/website-numbers.ts`, and keep the counting
   in a pure function with a test in `website-numbers.test.ts`.
3. Set it in `buildNumbers`, and add its row to the table above.
4. Run the task and commit the new `numbers.json`.

The shape refuses unknown keys, so a field the website does not declare fails the task.

## Next

- [Run the engine's jobs](homelab-engine-jobs.md): install the weekly timer.
- [Engine queue](engine-queue.md): how the planner picks the weekly issue.
