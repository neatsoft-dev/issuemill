/**
 * The demo video, as the website describes it: one source for the home page's player and its
 * `aria-label`, the JSON-LD, the video sitemap and the transcript. `deno task demo-video`
 * (`media/demo/recipe/`) records the files and prints their length and sizes; a new recording
 * updates this module in the same change.
 *
 * The files are in `media/demo/` at the repository root, served by `routes/video/[file].ts`.
 */
export const DEMO_VIDEO = {
  webm: `/video/demo.webm`,
  mp4: `/video/demo.mp4`,
  /** The run's page once its change merged, without the pointer: the video's result. */
  poster: `/video/poster.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 56,
  /** The MP4's size, as the download link names it. */
  mp4Size: `1.5 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-03T00:35:00+07:00`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it. */
  transcript: [
    `A title card: "Ringmaster. Work done, checked and merged while you're away."`,
    `Now: one run is working on an issue, "Monthly spending summary by email", and today's spend is well under the daily limit.`,
    `Priorities: the issue's project, pursekin, is first on the list and today's focus, which is why its issue went next.`,
    `The run's page: its line changes as it works, with no reload, and then it opens the change for review.`,
    `A separate reviewer checks the change and passes it, and the change merges by itself.`,
    `Next morning, the digest lists what merged overnight and the two questions that wait for the owner.`,
    `Limits: the day's spend stayed inside the limit the owner set, and nobody had to watch.`,
    `An end card: "antonshubin.com".`,
  ],
} as const

/** The video's length as ISO 8601, such as `PT45S`, for its JSON-LD. */
export const DEMO_VIDEO_DURATION = `PT${DEMO_VIDEO.seconds}S`
