# The website's videos

Sign-ups are closed, so nobody can try Issuemill: the website's videos are its demo. Every main
page and every blog post has one video, and each video has its own issue, listed in
[spy4x/ringmaster#652](https://github.com/spy4x/ringmaster/issues/652). This page lists them,
says how each is made, and when one is made again.

## Two kinds

- **Screen demos**, made by an agent with the global `demo-video` skill: the real SPA on seeded
  sample data, dark theme, 1280×800, captions burned in, calm CC0 music, no voice, 45 to 90
  seconds. They are committed to this repository and served by the website itself
  (`apps/mpa/routes/video/[file].ts`). Each lives in its own folder of `media/` with its recipe
  in `recipe/` beside it: the home page's in `media/demo/` (`deno task demo-video`), the one on
  `/how-it-works` in `media/how-it-works/` (`deno task demo-video:how-it-works`), the one on
  `/how-it-works/reviewer` in `media/reviewer/` (`deno task demo-video:reviewer`), the one on
  `/how-it-works/needs-you` in `media/needs-you/` (`deno task demo-video:needs-you`), the one
  on `/how-it-works/limits` in `media/limits/` (`deno task demo-video:limits`), the one on
  `/how-it-works/digest` in `media/digest/` (`deno task demo-video:digest`), and the one on
  `/security` in `media/security/` (`deno task demo-video:security`), and the one on
  `/how-it-works/queue` in `media/queue/` (`deno task demo-video:queue`). A recipe
  holds only its story and shots; the stack, the take and the encode are shared in
  `media/demo/recipe/stage.ts`. Every topic page of `/how-it-works` plays the video its `Topic`
  in `apps/mpa/how-it-works-data.ts` names, which also lists it in the video sitemap.
- **Talking videos**, recorded by the owner: his face, his voice and his screen, never an avatar
  or a cloned voice. An agent cuts, captions and packages them with the global `talking-video`
  skill; the `weekly-content` skill has the recording kit, and a talking video can be that week's
  video. They are longer (2 to 8 minutes) and live on the owner's video channel; the page shows
  their poster as a plain link to the video, with the transcript under it, so it works without
  JavaScript and loads no third-party player. Their issues carry the `manual` label.

Every video, of either kind, appears on its page with a poster, a transcript a reader can open,
an entry in the video sitemap (`/video-sitemap.xml`) and a `VideoObject` block. Sample data or
public repositories only: no private project's name, path or issue text, and no real login,
token or path on screen. A number said or shown in a video comes from the website's numbers file
([website-numbers.md](website-numbers.md)) and is given with its dates.

## The videos

| Video | Page | Kind | Source | Screens it shows | Issue |
| --- | --- | --- | --- | --- | --- |
| One issue from queue to merge | `/` | Screen demo | `media/demo/recipe/` (`deno task demo-video`) | Now, Priorities, one run's page as it works, is reviewed and merges, the morning digest, Limits | [#653](https://github.com/spy4x/ringmaster/issues/653) |
| The loop in four steps | `/how-it-works` | Screen demo | `media/how-it-works/recipe/` (`deno task demo-video:how-it-works`) | Priorities, Now, Needs you, a run's page as it asks, is reviewed and merges, the morning digest | [#654](https://github.com/spy4x/ringmaster/issues/654) |
| Code picks the next issue | `/how-it-works/queue` | Screen demo | `media/queue/recipe/` (`deno task demo-video:queue`) | Priorities with Focus today, a project's queue with each item's reason (critical, a milestone, the backlog), Priorities with the project moved up and saved, Now as the next run starts on that project's first item | [#656](https://github.com/spy4x/ringmaster/issues/656) |
| The reviewer, and merge on green | `/how-it-works/reviewer` | Screen demo | `media/reviewer/recipe/` (`deno task demo-video:reviewer`) | One run's page: the lead's report and pull request, the reviewer's first verdict (needs a fix), the fix, the second verdict (passed), the checks and the merge, and the run's status once merged | [#657](https://github.com/spy4x/ringmaster/issues/657) |
| Daily limits and weekly pace | `/how-it-works/limits` | Screen demo | `media/limits/recipe/` (`deno task demo-video:limits`) | Limits: the group's daily limit and today's spend, the limit raised once, each account's weekly pace as one catches up; Spend: merged per $100 and each day's cost under the limit line | [#659](https://github.com/spy4x/ringmaster/issues/659) |
| Answering a parked run | `/how-it-works/needs-you` | Screen demo | `media/needs-you/recipe/` (`deno task demo-video:needs-you`) | Now as a run asks under Needs you, Now's decision dock on a 390 px phone, the run's page with the answer | [#660](https://github.com/spy4x/ringmaster/issues/660) |
| The nightly retro and the morning digest | `/how-it-works/digest` | Screen demo | `media/digest/recipe/` (`deno task demo-video:digest`) | Digests, a digest with its spend and "What the retro changed", the next run's page following the lesson | [#661](https://github.com/spy4x/ringmaster/issues/661) |
| What a run can touch and how it stops | `/security` | Screen demo | `media/security/recipe/` (`deno task demo-video:security`) | A run's page as it works, its Stop dialog, the wrap-up countdown, Stop now and the run's status once stopped; Limits paused until a set time; another run's notes with the reviewer's verdict and a failed check holding the merge | [#662](https://github.com/spy4x/ringmaster/issues/662) |
| Developers' deep dive | `/developers` | Talking | the owner's recording | Priorities, a run, Limits, the MCP server | [#664](https://github.com/spy4x/ringmaster/issues/664) |
| What is free and what you pay for | `/pricing` | Talking | the owner's recording | None | [#666](https://github.com/spy4x/ringmaster/issues/666) |
| Setup on your servers, day by day | `/services/setup` | Talking | the owner's recording | Limits, Priorities | [#667](https://github.com/spy4x/ringmaster/issues/667) |
| Managed, a normal week | `/services/managed` | Talking | the owner's recording | A digest | [#668](https://github.com/spy4x/ringmaster/issues/668) |
| Team AI workflow | `/services/team-workflow` | Talking | the owner's recording | A reviewer verdict | [#669](https://github.com/spy4x/ringmaster/issues/669) |
| Who is behind it | `/about` | Talking | the owner's recording | None | [#670](https://github.com/spy4x/ringmaster/issues/670) |
| Issuemill or Claude Code's own automation | `/compare/claude-code` | Talking | the owner's recording | Now, Priorities | [#671](https://github.com/spy4x/ringmaster/issues/671) |
| Post 1: running Claude Code unattended | its post | Talking | the owner's recording | A run, Priorities | [#673](https://github.com/spy4x/ringmaster/issues/673) |
| Post 2: code picks the next issue | its post | Talking | the owner's recording | Priorities | [#674](https://github.com/spy4x/ringmaster/issues/674) |
| Post 3: stuck runs and the deadline | its post | Talking | the owner's recording | A run | [#676](https://github.com/spy4x/ringmaster/issues/676) |
| Post 4: cost per merged PR | its post | Talking | the owner's recording | Spend | [#677](https://github.com/spy4x/ringmaster/issues/677) |
| Post 5: an AI reviewer as merge gate | its post | Talking | the owner's recording | Reviewer verdicts | [#678](https://github.com/spy4x/ringmaster/issues/678) |
| Post 6: pacing against the weekly limit | its post | Talking | the owner's recording | Limits | [#679](https://github.com/spy4x/ringmaster/issues/679) |
| Post 7: my worst week | its post | Talking | the owner's recording | None | [#680](https://github.com/spy4x/ringmaster/issues/680) |
| Post 8: GitHub Actions or your own server | its post | Talking | the owner's recording | None | [#681](https://github.com/spy4x/ringmaster/issues/681) |
| Post 9: a daily retro | its post | Talking | the owner's recording | A digest, a run's brief | [#682](https://github.com/spy4x/ringmaster/issues/682) |
| Post 10: what should wait on a human | its post | Talking | the owner's recording | Needs you | [#683](https://github.com/spy4x/ringmaster/issues/683) |
| What a setup costs | its post | Talking | the owner's recording | None | [#684](https://github.com/spy4x/ringmaster/issues/684) |
| How a managed setup works | its post | Talking | the owner's recording | A digest | [#685](https://github.com/spy4x/ringmaster/issues/685) |

A video that is made updates its row: the source becomes its recipe's path, or the address of the
owner's recording.

## When a video is made again

A change that significantly alters a screen a video shows (its layout, its words, or what it
does) remakes that video in the same pull request, or files its remake as an issue linked from
#652 when the video is the owner's or the remake would double the pull request. The column
"Screens it shows" above is the list to check. A renamed product remakes every video that shows
the name; screen demos show it on their title and end cards only, so their captions need no
change.

The `recapture-shots` skill, which re-captures the website's screenshots after such a change,
points here for the videos.

## Adding a video

1. File its issue under #652, in the shape of the others: the page or post, the reader, the one
   point, a shot list or outline, the length, and "Done when" with "Embedded on <page>". An
   owner-recorded video gets `manual`.
2. Add its row to the table above.
3. A screen demo: write its recipe with the `demo-video` skill, commit the files and wire it to
   its page and the video sitemap. A talking video: once the owner has recorded it, cut and
   package it with the `talking-video` skill, then wire its poster, link and transcript.
