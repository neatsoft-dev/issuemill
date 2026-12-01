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
  /** The dashboard, without the pointer: the video's opening screen. */
  poster: `/video/poster.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 32,
  /** The MP4's size, as the download link names it. */
  mp4Size: `1.0 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-11-13T07:40:00+07:00`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it. */
  transcript: [
    `A title card: "Ringmaster. Every headless Claude Code run, live in one panel."`,
    `The dashboard opens on today's budget, how many issues merged per hundred dollars over 7 and 30 days, the runs today and the failed runs.`,
    `It scrolls to the last 20 lead runs, newest first, each with its issue, project, start time, length, status and cost. One is running.`,
    `The operator opens the pursekin project: its key figures and its own runs.`,
    `They open a finished run, "Import bank statements from CSV". Its report says what the run did and links its pull request.`,
    `Back on the dashboard, they open the run still going, "Product screenshots for the site". Its page shows what the lead is doing now.`,
    `The line changes twice with no reload: the lead opens the pull request, then waits for the reviewer's verdict.`,
    `An end card: "antonshubin.com".`,
  ],
} as const

/** The video's length as ISO 8601, such as `PT45S`, for its JSON-LD. */
export const DEMO_VIDEO_DURATION = `PT${DEMO_VIDEO.seconds}S`
