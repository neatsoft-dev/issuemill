# Issuemill's "Retro and digest" video

The recipe of `media/digest/`: the clip the `/how-it-works/digest` page plays (`DIGEST_VIDEO` in
`apps/mpa/demo-video.ts`, named by the topic's `video` in `apps/mpa/how-it-works-data.ts`). It
shows two things: five minutes of reading each morning tell you what happened overnight, and the
nightly retro is why the same mistake does not happen twice.

What it shows, in order, about 45 seconds in all:

1. **Digests**: one digest each morning, newest first. A click opens this morning's.
2. **This morning's digest**: what merged overnight with its pull requests, what waits for you,
   and today's spend against the daily limit and the week's against the weekly one.
3. **Its "What the retro changed" section**: the lesson the retro wrote (a merged change broke a
   page whose browser tests nobody ran) and the rule it changed (the reviewer runs a changed
   page's browser tests before it approves).
4. **The next run's page**: its notes say its brief carries the lesson, and its reviewer runs the
   changed page's browser tests before it approves.

The SPA shows no run's brief, so the run's own notes stand in for it: a run writes what its brief
asks of it, and the reviewer's note shows the rule followed.

The numbers are made up and agree with each other: the summary's "$12.10" overnight is the spend
line's "Today: $12.10 of the $40 daily limit", since the digest goes out at 9:00. The story
(`acme/shop#121`, a dashboard chart) differs from the other videos' on purpose: a visitor often
plays several.

## Remake it

```sh
deno task demo-video:digest            # record and encode, about 10 to 20 minutes
deno task demo-video:digest --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/digest/captions.vtt` or swap `media/digest/music.opus`,
then `--encode`: the last take stays in `media/digest/.take/` (gitignored) until the next
recording. A recording writes `captions.vtt` anew, with each caption timed from the moment its step
started.

After a new recording, update `DIGEST_VIDEO` in `apps/mpa/demo-video.ts` in the same change: the
length and the MP4's size the encoder prints, the upload date, and the `HiwDigest.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts` quietly, and removes all of
   it at the end, failed or not.
2. Off camera, it replaces the showcase's digest with five, one each morning at 9:00, the newest
   the showcase's digest with a spend section and the retro's lesson and rule. It adds the next
   run, running on `acme/shop#121`, with its first two notes.
3. On camera, the screens above. While the run's page is open, the development routes do what the
   engine would: `/api/test/engine-run/notes` adds the reviewer's note and
   `/api/test/engine-run/activity` changes the run's "Now" line.
4. `encode.ts` adds the title card ("How it works: the retro and the digest") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `retro-digest.webm`, `retro-digest.mp4`, `retro-digest-poster.webp` and
   `retro-digest-poster-640.webp`.

The music is its own track, which no other video of the owner's uses: `media/digest/MUSIC.md`.

The poster is the next run's page with the reviewer's note, without the pointer.

## Check the result

```sh
ffmpeg -i media/digest/retro-digest.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/digest/retro-digest.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
