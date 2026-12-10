# Issuemill's "Code picks the next issue" video

The recipe of `media/queue/`: the clip the `/how-it-works/queue` page plays (`QUEUE_VIDEO` in
`apps/mpa/demo-video.ts`, named by the topic's `video` in `apps/mpa/how-it-works-data.ts`). It
answers one question: who decides what the agent works on? A rule you can read and change, never a
guess.

What it shows, in order, about 45 seconds in all:

1. **Priorities**: the projects in the order you want them done, and "Focus today", which puts one
   project first until midnight.
2. **A project's queue** (seed): each issue with the line that says why it sits there. A bug
   labelled critical first, then an issue of the milestone "Teams", then one from the backlog.
3. **Priorities again**: seed moved up to the top and saved. The page says seed gets the next free
   run.
4. **Now**: the next run starts on seed's critical bug.

The story (`QUEUE` and `NEXT_RUN` in `record.ts`, three seed issues the planner would have queued)
differs from the other videos' on purpose: a visitor often plays several.

## Remake it

```sh
deno task demo-video:queue            # record and encode, about 10 to 20 minutes
deno task demo-video:queue --encode   # encode the last take again, about 3 minutes
```

Run it from the repository root. Edit `media/queue/captions.vtt` or swap `media/queue/music.opus`,
then `--encode`: the last take stays in `media/queue/.take/` (gitignored) until the next
recording. A recording writes `captions.vtt` anew, with each caption timed from the moment its
step started.

After a new recording, update `QUEUE_VIDEO` in `apps/mpa/demo-video.ts` in the same change: the
length and the MP4's size the encoder prints, the upload date, and the `HiwQueue.video*`
transcript in every `i18n/site` catalog when the flow changed.

## What it needs

The same as the home video: [`media/demo/recipe/README.md`](../../demo/recipe/README.md), "What
it needs".

## What a run does

1. `record.ts` holds only the story and the shots. `makeVideo` from
   `media/demo/recipe/stage.ts` runs it on a stack of its own (`deno task e2e:local`), signs up the
   made-up operator, stages the showcase of `e2e/fixtures/showcase.ts`, and removes all of it at
   the end, failed or not.
2. Off camera, the development route `/api/test/engine-queue` queues the three seed issues with
   the source and rank the planner would give them, so seed's page shows each one's reason line.
   Before the Priorities shot, the recipe clears the showcase's "Focus today" (shop), so the
   project at the top of the list is the one whose work goes first.
3. On camera, the screens above. seed moves up with its arrow button, twice, and the list is
   saved, as a person would. The engine ranks projects, not the rows inside one: seed's own order
   (critical, milestone, backlog) stays as it is, and moving seed up only puts its first item ahead
   of the other projects'. The development route `/api/test/engine-run` then starts the run on
   that item, as the engine's next tick would.
4. `encode.ts` adds the title card ("How it works: code picks the next issue") and the end card
   (`antonshubin.com`), burns in the captions, lays the music under it at about -28 LUFS, and
   writes `queue.webm`, `queue.mp4`, `queue-poster.webp` and `queue-poster-640.webp`.

The music is its own track, which no other video of the owner's uses: `media/queue/MUSIC.md`.

The poster is seed's queue with its reason lines, without the pointer.

## Check the result

```sh
ffmpeg -i media/queue/queue.mp4 -vf "fps=1,scale=320:-1,tile=6x8" -frames:v 1 sheet.png
ffmpeg -i media/queue/queue.mp4 -af ebur128=peak=true -f null - 2>&1 | tail -12
```

Every caption readable and clear of what it describes, the cards there, and nothing on screen but
the staged, made-up data.
