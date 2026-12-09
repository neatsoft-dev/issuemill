# Issuemill's "Needs you" video

The recipe of `media/needs-you/`: the clip the `/how-it-works/needs-you` page plays
(`NEEDS_YOU_VIDEO` in `apps/mpa/demo-video.ts`, named by the topic's `video` in
`apps/mpa/how-it-works-data.ts`). It shows one thing: a run stops at a choice it should not make
alone, and you answer it from your phone in one line.

What it shows, in order, about 45 seconds in all:

1. **Now, on a desktop**: a running run reaches the choice, and its question appears under
   "Needs you".
2. **Now, on a phone**: one tap opens the answer panel with the question and its two options. A
   short note goes in, and one tap on an option sends both.
3. **The run's page, on a desktop**: on the next tick the run goes on. Its "Now" line moves to the
   next step, and the question shows the answer it got.

The phone is the SPA itself, 390 by 680 CSS px, in a same-origin frame drawn as a phone in the
middle of the 1280×800 picture, at three quarters of its size so the whole answer panel, note
field included, fits above the captions. The page's point is "one line from your phone": a
desktop panel would not show that, and a separate phone recording would need a second take and a
cut. The frame is the real Now page with a coarse pointer, as on a phone, so it hides the
desktop's key hints. A script in the frame passes the mouse up to the recording page, whose drawn
pointer lives there. The answer panel does not scroll when it is taller than the screen, so the
recipe fails when a target it taps is off the phone's screen, instead of tapping beside it.

The story (`STORY` in `record.ts`, closing an account in a made-up `acme/shop`) differs from the
other videos' on purpose: a visitor often plays several.

## Remake it

```sh
deno task demo-video:needs-you            # record and encode, about 10 to 20 minutes
deno task demo-video:needs-you --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/needs-you/captions.vtt` or swap
`media/needs-you/music.opus`, then `--encode`: the last take stays in `media/needs-you/.take/`
(gitignored) until the next recording. A recording writes `captions.vtt` anew, with each caption
timed from the moment its step started.

After a new recording, update `NEEDS_YOU_VIDEO` in `apps/mpa/demo-video.ts` in the same change:
the length and the MP4's size the encoder prints, the upload date, and the `HiwNeedsYou.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts` quietly, and removes all of
   it at the end, failed or not.
2. Off camera, it adds the run the video follows, running on `acme/shop#112`.
3. On camera, the screens above. While a page is open, the development routes do what the engine
   would: `/api/test/engine-run/activity` changes the run's "Now" line and `/api/test/engine-ask`
   parks the question. The answer goes through the phone's answer panel, as a person's would.
4. `encode.ts` adds the title card ("How it works: Needs you") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `needs-you-answer.webm`, `needs-you-answer.mp4`, `needs-you-answer-poster.webp` and
   `needs-you-answer-poster-640.webp`.

The music is its own track, which no other video of the owner's uses: `media/needs-you/MUSIC.md`.

The poster is the run's page with the answer, without the pointer.

## Check the result

```sh
ffmpeg -i media/needs-you/needs-you-answer.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/needs-you/needs-you-answer.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, the phone's text readable
at 1280×800, and nothing on screen but the staged, made-up data.
