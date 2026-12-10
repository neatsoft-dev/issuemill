# Issuemill's security video

The recipe of `media/security/`: the clip the `/security` page plays (`SECURITY_VIDEO` in
`apps/mpa/demo-video.ts`). It shows one thing: every run is boxed in, and you can stop any of it in
one click.

What it shows, in order, about a minute in all:

1. **A run's page as it works**, and Stop run in its menu. The dialog offers to wrap up and stop,
   or to stop now.
2. **Wrap up and stop**: the page says when it was asked and when the run stops by itself, and
   counts down the time left. Stop now then ends the run at once, and its status says it was
   stopped by hand.
3. **Limits**: the engine paused for two hours, with a reason. No new run starts while it is
   paused.
4. **Another run's notes**: the reviewer agent approves its change, then one automatic check
   fails, and the merge waits.

No screen says in so many words that a merge is held on red checks: the run's notes say it, as a
run writes them.

The story (`STOPPED`, `REVIEWED` and `PAUSE_REASON` in `record.ts`, a discount code field for
the made-up `acme/shop` and a server update tonight) differs from the other videos' on purpose: a
visitor often plays several.

## Remake it

```sh
deno task demo-video:security            # record and encode, about 10 to 20 minutes
deno task demo-video:security --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/security/captions.vtt` or swap
`media/security/music.opus`, then `--encode`: the last take stays in `media/security/.take/`
(gitignored) until the next recording. A recording writes `captions.vtt` anew, with each caption
timed from the moment its step started.

After a new recording, update `SECURITY_VIDEO` in `apps/mpa/demo-video.ts` in the same change: the
length and the MP4's size the encoder prints, the upload date, and the `Security.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts`, and removes all of it at
   the end, failed or not.
2. Off camera, the development routes add the run the owner stops (`/api/test/engine-new-run`, a
   run of the new engine, the only kind a run's page can stop) and the run whose change is
   reviewed (`/api/test/engine-run`), with its first notes.
3. On camera, the screens above. The stop and the pause go through the page's own buttons, as a
   person's would. The stack has no engine to carry out a stop, so after Stop now
   `/api/test/engine-new-run/end` with `stopped: true` ends the run as the engine would, and the
   open page shows it live. The reviewer's verdict and the failed check arrive as notes through
   `/api/test/engine-run/notes`, as a run writes them.
4. `encode.ts` adds the title card ("Security: every run has brakes") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `security-brakes.webm`, `security-brakes.mp4`, `security-brakes-poster.webp` and
   `security-brakes-poster-640.webp`. The names start with `security-brakes` so that none clashes
   with another file the video route serves.

The music is its own track, which no other video of the owner's uses: `media/security/MUSIC.md`.

The poster is the stopped run's page, without the pointer.

## Check the result

```sh
ffmpeg -i media/security/security-brakes.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/security/security-brakes.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
