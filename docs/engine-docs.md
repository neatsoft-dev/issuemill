# The nightly docs check

Each night the engine compares the documentation and code comments that the day's merged pull
requests changed with the code on `main`, and corrects what is wrong, unclear or stale. A
repository gets at most one open documentation pull request, and none when nothing needs correcting.

A review never fails a pull request over wording alone: it lists the correct text in a comment, and
the pull request merges. This job is where those findings are settled.

## Switch it on

The timer `issuemill-engine-docs.timer` is the switch: with it on, the job covers every live project
that is not stopped, and no project has a setting of its own. Install it once on the host, as
[homelab-engine-jobs.md](homelab-engine-jobs.md#the-nightly-docs-check) says. A live project whose
checkout's `origin` is not a repository of the engine's owner on github.com is left out.
That address
also names the repository, because a project keeps its old name when its repository is renamed. The
checkout's folder must then carry the new name too, or a link of that name must point to it. Two
projects of one repository share its one run, and a run whose checkout names another
repository by the
time it ends fails without a word to GitHub. When `git` cannot read the address, the job goes by the
project's own name; it then copies and pushes nothing until the address can be checked.

To run one pass by hand, from the deployed checkout:

```sh
cd ~/apps/issuemill && DB_HOST=127.0.0.1 DB_PORT=5442 deno task engine:docs
```

## What a night does

The timer calls the job every 10 minutes from 02:00 to 08:50 local time, before the 09:00 digest.
One pass first settles the runs that ended, then starts the next ones, and never waits for a run. So
a pass that dies is made up by the next one. For each project, one job at a time:

1. **Check.** The job reads pull requests merged after the last covered instant through midnight
   inclusive. A missed night is therefore covered by the next. The first night covers 24 hours, and
   that start is recorded at once, so it stays when the first run fails or has to wait. The job
   collects the wording findings listed on them and the documentation and comment lines they added.
   Without any, it records the night and starts no run. Otherwise a run corrects a plain copy of the
   repository, and the job publishes what it corrected in a pull request titled
   "docs: correct wording of merged changes", or adds it to the one still open.
2. **Review.** A second run checks each changed sentence of the open pull request against
   the code. A
   pass leaves the gate-passed comment and takes `[WIP]` off the title, and
   [merge on green](queue-merge.md#merge-on-green) merges it once its checks are green. A refusal
   withdraws any approval carried over when merging the base branch, restores `[WIP]` and lists the
   corrections. If the pull request closed or its head changed during review, the job posts nothing.
3. **Fix.** A run corrects what the review listed, and the review runs again.

A finding counts only in a comment by the owner's account that starts with `<!-- agent -->` and
holds `<!-- wording-findings -->`.

A run that finds the code itself, a command in a document's code block, or a document it must leave
alone wrong changes nothing there: the job files what it noticed in one open issue per project, "The
nightly docs check found code that differs from its docs".

## What it may change

A check in code decides this, not the brief (`libs/server/engine-docs/docs-only.ts`). The job asks
it about each file a run edited, and about the whole pull request before every push and review.

- **Markdown files** in the repository's root or in a `docs/` folder, and README files anywhere:
  their prose. Not front matter, a code block, HTML or an HTML comment, and not a link to a site the
  file did not already name, unless it is on github.com. Not a link with a scheme other than
  `http`, `https` or `mailto`. A page that holds such a link, a script or another raw HTML
  element is
  not changed at all, and neither is a document with a space or another unusual character
  in its name.
- **`.ts`, `.tsx`, `.js`, `.jsx` and `.mjs` files:** comments only. The check parses both versions
  and compares them without their comments. A comment that a tool obeys, such as `deno-lint-ignore`,
  must stay as it is.
- **Never:** any other kind of file; a file added, deleted, renamed or turned into a link; a folder
  that starts with a dot; what tells agents how to work (`AGENTS.md`, `CLAUDE.md`, skills, briefs),
  and every document that one of those names on `main`, because agents follow it too; licences,
  changelogs and blog posts; characters that hide text or change its order.

An edit that breaks a rule is thrown away, and the job's record names the file. A pull request whose
whole diff does not pass is neither pushed nor sent for wording review. The reviewer gets the exact
diff that passed the secret scan, even when the last run pushed nothing.

When main's pre-push hook runs the 100-column guide check, the job checks Markdown under
`docs/` after formatting. It wraps new prose once at word boundaries and checks the final
commit again. It leaves wrapping to the writer for guides over 131,072 UTF-16 code units.
If a line cannot be wrapped safely, the job stops before withdrawing approval
and reports the file and line. The repository's push hook still runs.

## Limits

| What                               | Limit                                            |
| ---------------------------------- | ------------------------------------------------ |
| One run                            | $3, 100 turns, 30 minutes                        |
| All docs runs of one day           | $20; a run still going counts as its whole $3    |
| Runs at once, over all projects    | 2                                                |
| One project's night                | 4 checks, 2 fixes, and no more after 2 failures  |
| Lines one check reads              | 1,800, halved after each failed check, least 200 |

Pull requests that do not fit one check wait for the next. If a pull request exceeds the limit,
the next check resumes at its first unread line. For pull requests merged at the same instant,
the job counts lines in pull request number order. Only a completed check saves progress, so a
retry starts at the same line even after a restart.

The project furthest behind goes first, so one the day's money did not reach goes first
the next night.

The job starts and pushes nothing while a stop of the engine holds: its own pause, a running old
engine or a deploy that is not finished. A project whose group reached its limit is skipped, and an
account without quota left starts nothing.

## Where it shows

- **Runs page:** "nightly docs" and "nightly docs review".
- **Spend page:** the kind "Nightly docs check" in the daily chart ([spend-page.md](spend-page.md)).
  Everywhere else these runs count as headless ones.
- **Daily report:** a project whose runs failed, or whose merged pull requests are not checked up to
  the last midnight ([engine-report.md](engine-report.md)). One not checked for over seven days
  counts as switched off and is named only when a run failed.
- **A push:** "Nightly docs check failed", when a pass finds something it cannot do
  ([engine-pushes.md](engine-pushes.md)).

The table `docs_runs` holds one row for each run, one for each night with nothing to check, and one
for each project's start, which says from when its first night counts.

## Text that tries to steer a run

Everything a run reads was written by someone else: comments, pull requests, files. The briefs call
it data, and these limits hold when a run follows it all the same:

- Its only tools read and edit files, so it has no shell, no network, no git and no subagents. It
  gets none of the machine's own settings, rules or MCP servers. It reads files in its own copy, and
  only a correcting run edits them. It cannot read an `.env` file, or edit a file whose name starts
  with a dot.
- `GH_TOKEN` goes to the job's own `gh` calls, never to a run.
- Code pushes, never a run, and only after the check above and a secret scan of the diff. Every text
  the job posts from a run's answer is scanned too.
- The job writes only to branches that start with `docs/nightly-`, in repositories of the engine's
  owner. It reads `origin` before each copy, and again in the folder it pushes from right before the
  push, and stops when that is another repository or cannot be read.
- The review's verdict counts only when it names the full commit it was given. Before the job adds
  to an open pull request, it puts `[WIP]` back on the title and withdraws the review in a comment,
  then checks that the pull request is still open at the same commit. After pushing, the job checks
  that the same pull request is open at the commit it pushed. It also checks the number and commit
  of a newly opened pull request before counting the corrections. If a check fails, the next run
  checks the same pull requests again. When the corrections
  were not pushed after all, the job takes back only its own withdrawal: a review that failed since
  then stays failed.
