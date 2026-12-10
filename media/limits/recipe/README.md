# Issuemill's "Limits and pace" video

The recipe of `media/limits/`: the clip the `/how-it-works/limits` page plays (`LIMITS_VIDEO` in
`apps/mpa/demo-video.ts`, named by the topic's `video` in `apps/mpa/how-it-works-data.ts`). It
shows one thing: you set the ceiling once, and the queue stays under it by itself.

What it shows, in order, about a minute in all:

1. **Limits, the group's daily limit**: today's spend against it, and what happens once it is
   reached (no new run starts; a run already started finishes).
2. **The limit raised once**: a click on the amount, the new amount typed, Enter.
3. **Limits, the accounts**: each Claude account's weekly pace. One account's weekly use catches
   up with the week while the page is open, and its line turns from "Behind pace" to "On pace".
   Pace only ranks the work; it never stops a run.
4. **Spend**: changes merged per $100, and each day's cost under the limit line.

The story (`NEW_LIMIT_USD` and `CATCHING_UP` in `record.ts`, a busy week for which the owner
raises the limit from $50 to $60) differs from the other videos' on purpose: a visitor often plays
several.

## Remake it

```sh
deno task demo-video:limits            # record and encode, about 10 to 20 minutes
deno task demo-video:limits --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/limits/captions.vtt` or swap
`media/limits/music.opus`, then `--encode`: the last take stays in `media/limits/.take/`
(gitignored) until the next recording. A recording writes `captions.vtt` anew, with each caption
timed from the moment its step started.

After a new recording, update `LIMITS_VIDEO` in `apps/mpa/demo-video.ts` in the same change: the
length and the MP4's size the encoder prints, the upload date, and the `HiwLimits.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts`, whose group has a $50
   daily limit and whose accounts all start behind pace, and removes all of it at the end, failed
   or not.
2. On camera, the screens above. The limit changes through its field, as a person's would. While
   Limits is open, the development route `/api/test/engine-usage` stores the account's new weekly
   reading, as a run's rate-limit reading would. Spend adds up imported sessions, which no
   development route writes, so the recording page serves the showcase's Spend read
   (`showcaseSpend`) at the new limit, as the screenshots do.
3. `encode.ts` adds the title card ("How it works: Limits and pace") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `limits-pace.webm`, `limits-pace.mp4`, `limits-pace-poster.webp` and
   `limits-pace-poster-640.webp`. The names are not `limits.*`, which the feature loop `limits`
   already serves.

The music is its own track, which no other video of the owner's uses: `media/limits/MUSIC.md`.

The poster is Spend's days under the limit line, without the pointer.

## Check the result

```sh
ffmpeg -i media/limits/limits-pace.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/limits/limits-pace.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
