# The website's pictures

Three kinds of pictures, all committed: the website serves the files, nothing builds them at deploy
time.

| Output                                                          | What it is                                         |
| --------------------------------------------------------------- | -------------------------------------------------- |
| `static/shots/<screen>-<desktop\|phone>-<light\|dark>-<w>.webp` | Screenshots of the panel, per device, theme, width |
| `media/video/<loop>.webm`, `.mp4`, `-poster.webp`               | The three feature loops, dark, from `loops.ts`     |
| `static/og/<key>.png`                                           | 1200×630 social card per page, from `og.html`      |
| `screenshots/.out/`                                             | Full-size PNG masters and loop takes (gitignored)  |

## Product screenshots

`capture.ts` photographs nine screens of the panel. Their names, sizes and alt texts come from one
module, `shots.ts` (`SHOTS`, `shotSrc`, `shotSrcset`, `shotSize`), so no page writes a file name by
hand. The home page shows the Now screen under "How it works", and in the hero while it has no
video, drawn by `Shot` (`components/shot.tsx`). No page shows the other eight or uses the lightbox
island (`islands/shot-lightbox.tsx`) yet; the inner pages will.

### Run it

Run it on a stack of its own, never against the production instance. From the repository root:

```sh
E2E_COMMAND='deno task --cwd apps/mpa screenshots' deno task e2e:local
```

`e2e:local` starts throwaway Postgres and Valkey containers, the API, the worker and the SPA, runs
the command with `E2E_APP_URL` set to the stack's address, and removes everything afterwards. Run
alone, `deno task screenshots` talks to `E2E_APP_URL`, or `http://app.localhost` without it. Names
after the task (`deno task screenshots now limits`) take only those screens. It needs `cwebp`
(libwebp) on the `PATH`.

Look at every picture before you commit it. A screen that fails is listed at the end and the run
exits 1; the others are still written.

### What it does

Everything on the pictures is sample data from `e2e/fixtures/showcase.ts`, which the screen demos
(`media/demo/recipe/`, `media/how-it-works/recipe/`) and the loops stage too: public projects only (seed, ts-libs,
preact-components, pursekin and ringmaster) and invented issues.

- Signs up one operator, `operator@example.com`, with a sign-up code and a password made per run,
  and makes them an administrator (role 4), whom the engine's settings need. It deletes the
  account first and again at the end, even when the run fails, through `/api/test/cleanup-user`.
- Adds 16 runs through the development routes (`/api/test/engine-run` and its notes): two running,
  the others done, parked, blocked, failed or out of time, one with a report, the reviewer's
  verdicts and a merged pull request. Runs of the last day are placed inside today's engine day, so
  Now's spend is today's at any hour. It adds the two Claude accounts with their usage readings,
  two questions for "Needs you" and a morning digest, then sets the projects, lead limits,
  priorities and the group's daily limit through the panel's own operations.
- Spend adds up imported Claude Code sessions, which no development route writes, so the capturing
  browser answers `/api/engine/spend` with `showcaseSpend` from the same fixture, as
  `e2e/spend.e2e.ts` does. In the first half of a month it shows the month before, so the chart
  has a full month of days.
- Photographs each screen on a 1440×900 desktop and a 390×844 phone, light and dark, at device
  scale 2, with reduced motion, a hidden caret, no transitions and a fixed clock.

| Screen       | Page                  | What it shows                                              |
| ------------ | --------------------- | ---------------------------------------------------------- |
| `now`        | `/`                   | runs working, "Needs you", today's spend against the limit |
| `run`        | `/runs/<id>` of #88   | the lead's report, the reviewer's verdicts, the merged PR  |
| `projects`   | `/projects`           | each project's account, group, runs and queue              |
| `runs`       | `/runs`               | every run, newest first                                    |
| `spend`      | `/spend`              | cost per day and per merged pull request                   |
| `limits`     | `/limits`             | the group's daily limit, each account, the weekly pace     |
| `priorities` | `/priorities`         | the order the queue serves projects in, weights and focus  |
| `digest`     | `/digests/<id>`       | a morning digest                                           |
| `needs-you`  | `/`, the answer panel | a parked run's question with an answer typed, unsent       |

### Size budgets

`cwebp` writes each desktop picture at 1440, 960 and 720 px wide and each phone picture at 780 and
390, starting at quality 82 and stepping down by 4 until a file fits, never below 50: 110 KB at
1440, 70 KB at 960, 50 KB at 720, 90 KB at 780 and 40 KB at 390. The phone's
budgets fit the digest, the densest text on any screen. The pictures together stay under 6 MB.

## Feature loops

Three short, silent clips of the panel doing one thing each, for the pages to play in a loop:
`now-live` (Now updates as a run goes from the reviewer to merged), `needs-you` (answering a
parked run) and `limits` (setting the group's daily limit). Their files, lengths, sizes and
descriptions are in `feature-loops.ts`; `routes/video/[file].ts` serves them.

```sh
cd apps/mpa && deno task loops            # all three, on a stack of its own
cd apps/mpa && deno task loops needs-you  # one
```

The loops share one staged showcase, in the order now-live, needs-you, limits: each changes
something the next ones do not show. Each records the page's screencast in the dark theme at 1280×800
with the demo video's drawn pointer moving at a person's pace (`media/demo/recipe/`), and encodes
WebM (VP9), MP4 (H.264) and a WebP poster without the pointer. It fails when a loop runs outside 5
to 8 seconds or a file stays over 600 KB. It needs `ffmpeg` and `cwebp`. Update `feature-loops.ts`
with the lengths and sizes it prints.

## Open Graph cards

Every public page of the website shares a card of its own when its link is posted to a social
network or a chat: a 1200×630 PNG in `apps/mpa/static/og/<key>.png`, served at `/og/<key>.png`.

- The words of each card are in `OG_IMAGES` (`apps/mpa/og-images.ts`), taken from its page's own
  headline. The image's alt text is made from the same words.
- A page names its card with `og` in its head (`SitePageHead` in `apps/mpa/site.tsx`). A page that
  names none, such as the error page, shares the home page's card. A blog post with a card or
  cover of its own shares that instead of the blog's.
- `og.html` is the card's template: the page's headline over the dark Now screenshot
  (`static/shots/now-desktop-dark-1440.webp`), in the brand's teal and Geist from `static/fonts`,
  with the favicon's mark. Take the screenshots first.

After changing the words or the template, draw the cards again and commit the PNGs:

```sh
deno task --cwd apps/mpa og
```

It opens `og.html` in the pinned Playwright's Chromium, with no server and nothing loaded from
outside, and shrinks each file with ImageMagick (`magick`). It fails when a card is over 150 KB.
A new key needs its PNG, or `apps/mpa/og-images.test.ts` fails.
