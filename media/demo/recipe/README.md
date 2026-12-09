# Issuemill's demo video

The recipe of `media/demo/`: the clip the website's home page plays (`apps/mpa/demo-video.ts`,
`DemoSlot` in `apps/mpa/routes/index.tsx`). It shows one issue going from the queue to a merged
change while nobody watches, for a founder or an operations lead: the captions use plain words
("the change", not "pull request").

What it shows, in order, about a minute in all:

1. **Now**: one run working on an issue, and today's spend under the group's daily limit.
2. **Priorities**: the issue's project is first on the list and today's focus, which is why it
   went next.
3. **The run's page**: its "Now" line changes as it works, then it opens the change for review.
4. **The reviewer's verdict**: passed. The change merges.
5. **The morning digest**: what merged overnight and what waits for you.
6. **Limits**: the day's spend stayed inside the limit.

A run starts a stack of its own, fills it with a made-up operator and made-up runs, records the
screens above and encodes the result.

## Remake it

```sh
deno task demo-video            # record and encode, about 10 to 20 minutes
deno task demo-video --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/demo/captions.vtt` or swap `media/demo/music.opus`,
then `--encode`: the last take stays in `media/demo/.take/` (gitignored) until the next recording.
A recording writes `captions.vtt` anew, with each caption timed from the moment its step started.

After a new recording, update `apps/mpa/demo-video.ts` in the same change: the length and the
MP4's size the encoder prints, the upload date, and the transcript when the flow changed.

## What it needs

1. What `deno task e2e:local` needs: Docker or Podman, Deno, and free ports.
2. Chromium of the pinned Playwright (`deno run -A npm:playwright@1.57.0 install chromium`).
3. `ffmpeg` with libvpx-vp9, libx264, libopus, libwebp and drawtext.

## What a run does

`record.ts` holds this video's story and shots. What every screen demo shares (the stack, the
sign-up, the take and the encode) is in `stage.ts`, which `media/how-it-works/recipe/record.ts`
and `media/reviewer/recipe/record.ts` use too.

1. `record.ts` starts `deno task e2e:local` (`infra/scripts/e2e-local.sh`) with `E2E_COMMAND` set
   to itself with `--take`: throwaway Postgres and Valkey containers, the API, the worker and the
   SPA's dev server on spare ports. `e2e:local` removes all of it when the command ends, failed or
   not.
2. With `--take`, it signs up `operator@example.com` through the real sign-up path, makes them the
   operator and adds the runs of `e2e/fixtures/showcase.ts`, the same made-up data the website's
   screenshots show. Off camera, it sets the priorities and the daily limit as the owner would,
   ends the showcase's two running runs so Now shows one, and moves its failed run back a day in
   the stack's throwaway database, so Now opens without a red "failed" alarm. It adds the run the
   video follows (`STORY` in `record.ts`, a shop issue). Once that run merges, it swaps in a
   digest that lists the merge, dated the first 07:00 London time after it, so the caption's
   "Next morning" matches the dates on screen. Its window is the 24 hours before that, so it
   always holds the merge. It opens every screen once so the dev
   server compiles nothing on camera, hides the collapsed "Needs your answer" dock that would sit
   under the captions, and deletes the operator again at the end, failed or not.
3. The panel is recorded at 960×600 CSS pixels, a third larger than the clip, so its text stays
   readable where the clip plays about 700 px wide, in the dark theme. `pointer.js`, `keys.js` and
   `human-mouse.ts` draw a pointer and key caps and move like a person.
4. On camera, the six screens above, with a cut between screens. While the run's page is open,
   the development routes do what a mirror pass does: `/api/test/engine-run/activity` changes its
   "Now" line, `/api/test/engine-run/notes` adds the review notes, and `/api/test/engine-run/finish`
   ends it merged. The page shows each change without a reload.
5. `take.ts` records with Chrome's screencast: a frame each time the page paints, timed by the
   clock, so a loaded machine paints fewer frames but never shifts the timing. It turns the shots
   into one frame per 1/30 s and writes them as a lossless `take.mkv`. A page's answer to a click
   plays in at most 0.5 s.
6. `encode.ts` adds the title card ("Work done, checked and merged while you're away") and the end
   card, burns in the
   captions, lays the music under it at about -28 LUFS, and writes `demo.webm`, `demo.mp4`,
   `poster.webp` and `poster-640.webp`, with ffmpeg on two threads so other work on the machine
   keeps its share.

The music is its own track, which no other video of the owner's uses: `media/demo/MUSIC.md`.

The poster is the run's page once the change merged, without the pointer. The end card names
`antonshubin.com`, the owner's public site: the repository is private, and the panel itself is not reachable from the internet.

## Check the result

```sh
ffmpeg -i media/demo/demo.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/demo/demo.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
