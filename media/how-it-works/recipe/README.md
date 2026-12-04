# Issuemill's "How it works" video

The recipe of `media/how-it-works/`: the clip the `/how-it-works` page plays
(`HOW_IT_WORKS_VIDEO` in `apps/mpa/demo-video.ts`, passed to `InnerPage` by
`apps/mpa/routes/[[lang]]/how-it-works.tsx`). It walks through the loop in four steps for a
business reader, who has never seen the panel: each term ("issue", "run", "Needs you", "the
digest") is explained once, in plain words.

What it shows, in order, about 80 seconds in all:

1. **Picked**: Priorities, where the issue's project is first and today's focus, so its issue goes
   next.
2. **Worked**: Now lists the run, and the run's page shows its live "Now" line as it works.
3. **A question**: the run stops and waits under "Needs you" on Now. On the run's page, one option
   is picked and the run goes on.
4. **Reviewed**: a second agent's verdict in the run's notes: passed, nothing left to fix.
5. **Merged**: the checks pass, the run ends merged, and next morning's digest lists it.

The story (`STORY` in `record.ts`, a budget alert in a made-up `acme/shop`) differs from the home
video's on purpose: a visitor often plays both.

## Remake it

```sh
deno task demo-video:how-it-works            # record and encode, about 10 to 20 minutes
deno task demo-video:how-it-works --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/how-it-works/captions.vtt` or swap
`media/how-it-works/music.opus`, then `--encode`: the last take stays in
`media/how-it-works/.take/` (gitignored) until the next recording. A recording writes
`captions.vtt` anew, with each caption timed from the moment its step started.

After a new recording, update `HOW_IT_WORKS_VIDEO` in `apps/mpa/demo-video.ts` in the same
change: the length and the MP4's size the encoder prints, the upload date, and the `Hiw.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts` as the home video does, and
   removes all of it at the end, failed or not.
2. Off camera, it adds the run the video follows, running on `acme/shop#106`.
3. On camera, the screens above. While a page is open, the development routes do what the engine
   would: `/api/test/engine-ask` parks the question, `/api/test/engine-run/activity` changes the
   run's "Now" line, `/api/test/engine-run/notes` adds the review notes,
   `/api/test/engine-run/finish` ends it merged, and `/api/test/engine-digest` writes the next
   morning's digest. The answer is given on the run's page, so Now's answer panel never moves on
   to the showcase's other questions on camera.
4. `encode.ts` adds the title card ("How it works: the loop in four steps") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `how-it-works.webm`, `how-it-works.mp4`, `how-it-works-poster.webp` and
   `how-it-works-poster-640.webp`.

The music is its own track, which no other video of the owner's uses: `media/how-it-works/MUSIC.md`.

The poster is the run's page once the change merged, without the pointer.

## Check the result

```sh
ffmpeg -i media/how-it-works/how-it-works.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/how-it-works/how-it-works.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
