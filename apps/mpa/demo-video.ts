/**
 * The website's screen demos, as the website describes them. The home page's demo video: one
 * source for the home page's player and its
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
  /** The same poster 640 px wide, used by the home hero player to save bytes before play. */
  posterSmall: `/video/poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 53,
  /** The MP4's size, as the download link names it. */
  mp4Size: `1.4 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-29T12:03:00+07:00`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it. */
  transcript: [
    `A title card: "Issuemill. Work done, checked and merged while you're away."`,
    `Now: one run is working on an issue, "Monthly spending summary by email", and today's spend is well under the daily limit.`,
    `Priorities: the issue's project, shop, is first on the list, which is why its issue went next.`,
    `The run's page: its line changes as it works, with no reload, and then it opens the change for review.`,
    `A separate reviewer checks the change and passes it, and the change merges by itself.`,
    `Next morning, the digest lists what merged overnight and the two questions that wait for the owner.`,
    `Limits: the day's spend stayed inside the limit the owner set, and nobody had to watch.`,
    `An end card: "antonshubin.com".`,
  ],
} as const

/** The video's length as ISO 8601, such as `PT45S`, for its JSON-LD. */
export const DEMO_VIDEO_DURATION = `PT${DEMO_VIDEO.seconds}S`

/**
 * The video of `/how-it-works`, the loop in four steps (spy4x/ringmaster#654), in the shape of
 * {@link DEMO_VIDEO}. `deno task demo-video:how-it-works` (`media/how-it-works/recipe/`) records
 * the files into `media/how-it-works/` and prints their length and sizes. The page is translated,
 * so its title and transcript are catalog keys of the `site` namespace, read in the page's language.
 */
export const HOW_IT_WORKS_VIDEO = {
  webm: `/video/how-it-works.webm`,
  mp4: `/video/how-it-works.mp4`,
  /** The run's page once its change merged, without the pointer: the video's result. */
  poster: `/video/how-it-works-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/how-it-works-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 81,
  /** The MP4's size. */
  mp4Size: `2.2 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-29T12:18:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `Hiw.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `Hiw.video1`,
    `Hiw.video2`,
    `Hiw.video3`,
    `Hiw.video4`,
    `Hiw.video5`,
    `Hiw.video6`,
    `Hiw.video7`,
    `Hiw.video8`,
    `Hiw.video9`,
  ],
} as const

/**
 * The video of `/how-it-works/reviewer`: a change sent back once, fixed, and merged on a passed
 * review and green checks (spy4x/ringmaster#657), in the shape of {@link HOW_IT_WORKS_VIDEO}.
 * `deno task demo-video:reviewer` (`media/reviewer/recipe/`) records the files into
 * `media/reviewer/` and prints their length and sizes.
 */
export const REVIEWER_VIDEO = {
  webm: `/video/reviewer.webm`,
  mp4: `/video/reviewer.mp4`,
  /** The run's page once its change merged, without the pointer: the video's result. */
  poster: `/video/reviewer-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/reviewer-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 50,
  /** The MP4's size. */
  mp4Size: `1.4 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-05T09:20:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `HiwReviewer.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `HiwReviewer.video1`,
    `HiwReviewer.video2`,
    `HiwReviewer.video3`,
    `HiwReviewer.video4`,
    `HiwReviewer.video5`,
    `HiwReviewer.video6`,
    `HiwReviewer.video7`,
  ],
} as const

/**
 * The video of the topic page `/how-it-works/needs-you`, a run that asks and an answer from a
 * phone (spy4x/ringmaster#660), in the shape of {@link HOW_IT_WORKS_VIDEO}.
 * `deno task demo-video:needs-you` (`media/needs-you/recipe/`) records the files into
 * `media/needs-you/` and prints their length and sizes.
 */
export const NEEDS_YOU_VIDEO = {
  webm: `/video/needs-you-answer.webm`,
  mp4: `/video/needs-you-answer.mp4`,
  /** The run's page going on with the answer, without the pointer: the video's result. */
  poster: `/video/needs-you-answer-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/needs-you-answer-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 45,
  /** The MP4's size. */
  mp4Size: `1.1 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-05T09:50:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `HiwNeedsYou.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `HiwNeedsYou.video1`,
    `HiwNeedsYou.video2`,
    `HiwNeedsYou.video3`,
    `HiwNeedsYou.video4`,
    `HiwNeedsYou.video5`,
  ],
} as const

/**
 * The video of `/security`: a run stopped from its page, the engine paused until a set time, and
 * a reviewer and checks before any merge (spy4x/ringmaster#662), in the shape of
 * {@link HOW_IT_WORKS_VIDEO}. `deno task demo-video:security` (`media/security/recipe/`) records
 * the files into `media/security/` and prints their length and sizes.
 */
export const SECURITY_VIDEO = {
  webm: `/video/security-brakes.webm`,
  mp4: `/video/security-brakes.mp4`,
  /** The stopped run's page, without the pointer: the video's result. */
  poster: `/video/security-brakes-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/security-brakes-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 60,
  /** The MP4's size. */
  mp4Size: `1.5 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-10T07:37:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `Security.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `Security.video1`,
    `Security.video2`,
    `Security.video3`,
    `Security.video4`,
    `Security.video5`,
    `Security.video6`,
  ],
} as const

/**
 * The video of the topic page `/how-it-works/limits`, a group's daily limit, each account's weekly
 * pace and Spend (spy4x/issuemill#659), in the shape of {@link HOW_IT_WORKS_VIDEO}.
 * `deno task demo-video:limits` (`media/limits/recipe/`) records the files into `media/limits/`
 * and prints their length and sizes. The files are `limits-pace.*` because the feature loop
 * `limits` (`feature-loops.ts`) already serves `/video/limits.*`.
 */
export const LIMITS_VIDEO = {
  webm: `/video/limits-pace.webm`,
  mp4: `/video/limits-pace.mp4`,
  /** Spend's days under the limit line, without the pointer: the video's result. */
  poster: `/video/limits-pace-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/limits-pace-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 57,
  /** The MP4's size. */
  mp4Size: `1.6 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-29T12:28:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `HiwLimits.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `HiwLimits.video1`,
    `HiwLimits.video2`,
    `HiwLimits.video3`,
    `HiwLimits.video4`,
    `HiwLimits.video5`,
    `HiwLimits.video6`,
  ],
} as const

/**
 * The video of the topic page `/how-it-works/digest`, the morning digest and the nightly retro
 * (spy4x/ringmaster#661), in the shape of {@link HOW_IT_WORKS_VIDEO}.
 * `deno task demo-video:digest` (`media/digest/recipe/`) records the files into `media/digest/`
 * and prints their length and sizes.
 */
export const DIGEST_VIDEO = {
  webm: `/video/retro-digest.webm`,
  mp4: `/video/retro-digest.mp4`,
  /** The next run's page, its reviewer following the retro's rule, without the pointer. */
  poster: `/video/retro-digest-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/retro-digest-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 42,
  /** The MP4's size. */
  mp4Size: `1.3 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-10T06:50:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `HiwDigest.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `HiwDigest.video1`,
    `HiwDigest.video2`,
    `HiwDigest.video3`,
    `HiwDigest.video4`,
    `HiwDigest.video5`,
  ],
} as const

/**
 * The video of the topic page `/how-it-works/queue`, how code picks the next issue
 * (spy4x/issuemill#656), in the shape of {@link HOW_IT_WORKS_VIDEO}.
 * `deno task demo-video:queue` (`media/queue/recipe/`) records the files into `media/queue/`
 * and prints their length and sizes.
 */
export const QUEUE_VIDEO = {
  webm: `/video/queue.webm`,
  mp4: `/video/queue.mp4`,
  /** A project's queue, each item with the reason it sits there, without the pointer. */
  poster: `/video/queue-poster.webp`,
  /** The same poster 640 px wide, the `srcset`'s small file. */
  posterSmall: `/video/queue-poster-640.webp`,
  width: 1280,
  height: 800,
  /** The length, rounded to whole seconds. */
  seconds: 44,
  /** The MP4's size. */
  mp4Size: `1.1 MB`,
  /** When the recording was published, with its timezone, for the JSON-LD and the sitemap. */
  uploadDate: `2026-12-29T13:03:00+07:00`,
  /** What the clip shows, the player's name: a key. */
  title: `HiwQueue.videoTitle`,
  /** What the video shows, one sentence per shot, for a reader who cannot watch it: keys. */
  transcript: [
    `HiwQueue.video1`,
    `HiwQueue.video2`,
    `HiwQueue.video3`,
    `HiwQueue.video4`,
    `HiwQueue.video5`,
    `HiwQueue.video6`,
  ],
} as const
