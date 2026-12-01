# Ringmaster's demo video

The recipe of `media/demo/`: the clip the website's home page plays (`apps/mpa/demo-video.ts`,
`DemoSlot` in `apps/mpa/routes/index.tsx`). A run starts a stack of its own, fills it with a
made-up operator and made-up lead runs, records the dashboard, one project, a finished run's
report and a running run's page changing live, and encodes the result.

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

1. `record.ts` starts `deno task e2e:local` (`infra/scripts/e2e-local.sh`) with `E2E_COMMAND` set
   to itself with `--take`: throwaway Postgres and Valkey containers, the API, the worker and the
   SPA's dev server on spare ports. `e2e:local` removes all of it when the command ends, failed or
   not.
2. With `--take`, it signs up `operator@example.com` through the real sign-up path, makes them the
   operator and adds the lead runs of `e2e/fixtures/showcase.ts`, the same made-up data the
   website's screenshots show. It signs in off camera, opens every screen once so the dev server
   compiles nothing on camera, and deletes the operator again at the end, failed or not.
3. The panel is recorded at 960×600 CSS pixels, a third larger than the clip, so its text stays
   readable where the clip plays about 700 px wide, in the dark theme. `pointer.js`, `keys.js` and
   `human-mouse.ts` draw a pointer and key caps and move like a person.
4. On camera: the dashboard's budget and figures, its list of lead runs, the pursekin project, the
   report of a finished run, then the run still going. While its page is open, the development
   route `/api/test/engine-run/activity` changes its activity line twice, the way a mirror pass
   does, and the page shows each new line without a reload.
5. `take.ts` records with Chrome's screencast: a frame each time the page paints, timed by the
   clock, so a loaded machine paints fewer frames but never shifts the timing. It turns the shots
   into one frame per 1/30 s and writes them as a lossless `take.mkv`. A page's answer to a click
   plays in at most 0.5 s.
6. `encode.ts` adds the title card (the home page's headline) and the end card, burns in the
   captions, lays the music under it at about -28 LUFS, and writes `demo.webm`, `demo.mp4`,
   `poster.webp` and `poster-640.webp`.

The poster is the dashboard's first screen, without the pointer. The end card names
`antonshubin.com`, the owner's public site: the repository is private, and the panel itself is not reachable from the internet.

## Check the result

```sh
ffmpeg -i media/demo/demo.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/demo/demo.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
