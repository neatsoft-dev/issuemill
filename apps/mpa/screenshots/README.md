# The website's pictures

Two kinds of pictures, both committed: the website serves the files, nothing builds them at deploy
time.

| Output                                       | What it is                                        |
| -------------------------------------------- | ------------------------------------------------- |
| `static/shots/<name>-<light\|dark>-<w>.webp` | Screenshots of the panel, in each theme and width |
| `static/og/<key>.png`                        | 1200×630 social card per page, from `og.html`     |
| `screenshots/.out/masters/`                  | Full-resolution PNG screenshots (gitignored)      |

## Product screenshots

The home page shows the dashboard screenshot under "How it works", and in the hero while it has
no video, drawn by `Shot` (`components/shot.tsx`). No page shows the project and run screenshots or
uses the lightbox island (`islands/shot-lightbox.tsx`) until `/developers` takes them. `capture.ts`
takes all of them from a running stack.

### Run it

Run it on a stack of its own, never against the production instance. From the repository root:

```sh
E2E_COMMAND='deno task --cwd apps/mpa screenshots' deno task e2e:local
```

`e2e:local` starts throwaway Postgres and Valkey containers, the API, the worker and the SPA, runs
the command with `E2E_APP_URL` set to the stack's address, and removes everything afterwards. Run
alone, `deno task screenshots` talks to `E2E_APP_URL`, or `http://app.localhost` without it. It
needs `cwebp` (libwebp) on the `PATH`.

Look at every picture before you commit it. A screen that fails is listed at the end and the run
exits 1; the others are still written.

### What it does

The operator and the runs come from `e2e/fixtures/showcase.ts`, which the demo video
(`media/demo/recipe/`) stages too.

- Signs up one operator, `operator@example.com`, with a sign-up code and a password made per run,
  and makes them the operator (role 2). It deletes the account first and again at the end, even when
  the run fails, through the development route `/api/test/cleanup-user`.
- Adds 14 sample runs on five public projects (seed, ts-libs, preact-components, pursekin and
  ringmaster) through the development route `/api/test/engine-run`: one running, the others done,
  parked, blocked, failed or out of time, one with a report and a pull request. Cleanup does not
  remove runs, so on a stack that outlives the command they pile up; `e2e:local` throws its
  database away.
- Photographs each screen in light and dark, in a 1280×800 viewport at device scale 2, with reduced
  motion, a hidden caret, no transitions and a fixed clock.

| Screen      | Page                           | Framed at                 |
| ----------- | ------------------------------ | ------------------------- |
| `dashboard` | `/dashboard`                   | the "Today's budget" card |
| `project`   | `/dashboard/projects/pursekin` | the project's key figures |
| `run`       | `/runs/<id>` of pursekin#88    | the top of the page       |

The first two scroll their card to 20 px below the top, past empty cards a new account shows.

### Size budgets

`cwebp` writes each screen at 1280, 800 and 640 px wide, starting at quality 80 and stepping down
until a file fits: 90 KB for the dashboard at 1280, 70 KB for every other file. The whole
`static/shots` folder stays under 2.5 MB.

## Open Graph cards

Every public page of the website shares a card of its own when its link is posted to a social
network or a chat: a 1200×630 PNG in `apps/mpa/static/og/<key>.png`, served at `/og/<key>.png`.

- The words of each card are in `OG_IMAGES` (`apps/mpa/og-images.ts`), taken from its page's own
  headline. The image's alt text is made from the same words.
- A page names its card with `og` in its head (`SitePageHead` in `apps/mpa/site.tsx`). A page that
  names none, such as the error page, shares the home page's card. A blog post with a card or
  cover of its own shares that instead of the blog's.
- `og.html` is the card's template: the brand's teal, Geist from `static/fonts`, the favicon's mark.

After changing the words or the template, draw the cards again and commit the PNGs:

```sh
deno task --cwd apps/mpa og
```

It opens `og.html` in the pinned Playwright's Chromium, with no server and nothing loaded from
outside, and shrinks each file with ImageMagick (`magick`). It fails when a card is over 150 KB.
A new key needs its PNG, or `apps/mpa/og-images.test.ts` fails.
