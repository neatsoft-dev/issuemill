/**
 * The website's feature loops, as the pages describe them: short, silent, dark clips of the panel
 * doing one thing each, played in a loop beside the words about it. `deno task loops`
 * (`screenshots/loops.ts`) records them into `media/video/` and prints their lengths and sizes;
 * a new recording updates this module in the same change. `routes/video/[file].ts` serves them.
 */

/** One loop: its files, its poster, its size and length, and what it shows. */
export interface FeatureLoop {
  name: `now-live` | `needs-you` | `limits`
  webm: string
  mp4: string
  /** The loop's first screen, without the pointer. */
  poster: string
  width: number
  height: number
  /** The length, rounded to whole seconds. */
  seconds: number
  /** The files' sizes in KB, as recorded. */
  webmKb: number
  mp4Kb: number
  /** What the loop shows, in one sentence, for a reader who cannot watch it. */
  description: string
}

/** The address of each of a loop's files, from its name. */
function files(name: FeatureLoop[`name`]) {
  return {
    name,
    webm: `/video/${name}.webm`,
    mp4: `/video/${name}.mp4`,
    poster: `/video/${name}-poster.webp`,
    width: 1280,
    height: 800,
  }
}

/** Every loop, in the order the pages tell the story: watch, answer, cap. */
export const FEATURE_LOOPS: readonly FeatureLoop[] = [
  {
    ...files(`now-live`),
    seconds: 7,
    webmKb: 144,
    mp4Kb: 88,
    description:
      `On Now, a running lead's line changes as the reviewer approves its pull request ` +
      `and CI turns green, then the run leaves the list once it merges, with no reload.`,
  },
  {
    ...files(`needs-you`),
    seconds: 8,
    webmKb: 233,
    mp4Kb: 246,
    description: `A run parked under "Needs you" asks whether unspent budget rolls over; the ` +
      `answer is typed and sent, and back on Now the row shows the answer.`,
  },
  {
    ...files(`limits`),
    seconds: 6,
    webmKb: 114,
    mp4Kb: 78,
    description: `On Limits, the group's daily limit drops from $50 to $30, and the group's ` +
      `row shows the new limit under today's spend.`,
  },
]
