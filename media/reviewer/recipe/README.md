# Issuemill's reviewer video

The recipe of `media/reviewer/`: the clip the reviewer's topic page, `/how-it-works/reviewer`,
plays (`REVIEWER_VIDEO` in `apps/mpa/demo-video.ts`, set on the `reviewer` topic in
`apps/mpa/how-it-works-data.ts`). Its one point: nothing merges until a second agent passes the
change and the checks are green.

What it shows, all on one run's page, about 50 seconds in all:

1. **The run's page**: the lead's report so far and the pull request it opened, while the run waits
   for the reviewer.
2. **The first verdict**: the reviewer asks for a fix, in plain words: a comma inside a note splits
   its CSV row, and no test covers it.
3. **The fix**: the lead fixes it and adds a test; the reviewer's second verdict passes.
4. **The merge**: the checks run and pass, the change merges, and the top of the page says the run
   finished and its pull request merged.

The story (`STORY` in `record.ts`, a CSV export in a made-up `acme/shop`) differs from the home
video's and the `/how-it-works` video's on purpose: a visitor often plays several.

## Remake it

```sh
deno task demo-video:reviewer            # record and encode, about 10 to 20 minutes
deno task demo-video:reviewer --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/reviewer/captions.vtt` or swap
`media/reviewer/music.opus`, then `--encode`: the last take stays in `media/reviewer/.take/`
(gitignored) until the next recording. A recording writes `captions.vtt` anew, with each caption
timed from the moment its step started.

After a new recording, update `REVIEWER_VIDEO` in `apps/mpa/demo-video.ts` in the same change: the
length and the MP4's size the encoder prints, the upload date, and the `HiwReviewer.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts` as the home video does, and
   removes all of it at the end, failed or not.
2. Off camera, it adds the run the video follows, running on `acme/shop#112` with its report so
   far, its pull request and its first notes.
3. On camera, the run's page. The development routes do what the engine would:
   `/api/test/engine-run/notes` adds the reviewer's verdicts, the fix and the checks to the run's
   notes, `/api/test/engine-run/activity` changes its "Now" line, and `/api/test/engine-run/finish`
   ends it merged. Off camera, before the verdicts, the page gets room below its last section and
   the notes move up near the top, so each new note lands above the caption band.
4. `encode.ts` adds the title card ("The reviewer, and merge on green") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `reviewer.webm`, `reviewer.mp4`, `reviewer-poster.webp` and `reviewer-poster-640.webp`.

The music is its own track, which no other video of the owner's uses: `media/reviewer/MUSIC.md`.

The poster is the run's page from the top once the change merged, without the pointer.

## Check the result

```sh
ffmpeg -i media/reviewer/reviewer.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/reviewer/reviewer.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
