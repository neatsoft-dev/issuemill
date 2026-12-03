/**
 * The screenshots of Ringmaster's panel that the website shows, as `screenshots/capture.ts` writes
 * them into `static/shots/`: one source for the pages, which import these names, sizes and alt
 * texts instead of writing file names by hand. `screenshots/README.md` says how they are made.
 *
 * A file is `/shots/<screen>-<device>-<theme>-<width>.webp`, such as
 * `/shots/now-desktop-dark-1440.webp`.
 */

/** The screens photographed, each framed on the one thing its page text is about. */
export const SHOT_SCREENS = [
  `now`,
  `run`,
  `projects`,
  `runs`,
  `spend`,
  `limits`,
  `priorities`,
  `digest`,
  `needs-you`,
] as const

export type ShotScreen = (typeof SHOT_SCREENS)[number]
export type ShotDevice = `desktop` | `phone`
export type ShotTheme = `light` | `dark`

/**
 * Each device's viewport in CSS pixels, captured at device scale 2, and the widths its files are
 * saved at, widest first. The widest file of each is the viewport at scale 2 for a phone and at
 * scale 1 for a desktop.
 */
export const SHOT_DEVICES = {
  desktop: { width: 1440, height: 900, widths: [1440, 960, 720] },
  phone: { width: 390, height: 844, widths: [780, 390] },
} as const

/** One screenshot: what it shows, for a reader who cannot see it. */
export interface Shot {
  screen: ShotScreen
  /** The alt text, in English; a page in another language translates it in its catalog. */
  alt: string
}

/** Every screenshot, in the order of {@link SHOT_SCREENS}. */
export const SHOTS: readonly Shot[] = [
  {
    screen: `now`,
    alt: `The Now page: two lead runs working, with what each is doing, two questions under ` +
      `"Needs you", and today's spend against the group's daily limit.`,
  },
  {
    screen: `run`,
    alt: `A finished run of pursekin's CSV import: the lead's report, the reviewer asking for a ` +
      `fix and then approving, and the merged pull request.`,
  },
  {
    screen: `projects`,
    alt: `The Projects page: five projects with their Claude account, group, runs going and ` +
      `issues waiting in the queue.`,
  },
  {
    screen: `runs`,
    alt: `The Runs page: every lead run of the week, newest first, with its issue, project, ` +
      `status, length and cost, and filters above.`,
  },
  {
    screen: `spend`,
    alt: `The Spend page: today's spend against the daily limits, the cost per merged pull ` +
      `request over 7 and 30 days, and a chart of the cost per day this month.`,
  },
  {
    screen: `limits`,
    alt: `The Limits page: the group's daily limit with today's spend, each Claude account's ` +
      `usage, and the weekly pace bar.`,
  },
  {
    screen: `priorities`,
    alt: `The Priorities page: the projects in the order the queue serves them, with each ` +
      `project's weight and today's focus.`,
  },
  {
    screen: `digest`,
    alt: `A morning digest: what merged overnight with its pull requests, what waits for you, ` +
      `and what the retro changed.`,
  },
  {
    screen: `needs-you`,
    alt: `Answering a parked run from "Needs you": the run's question, why it stopped, and an ` +
      `answer typed into the panel.`,
  },
]

/** The address of one file of a screenshot. */
export function shotSrc(
  screen: ShotScreen,
  device: ShotDevice,
  theme: ShotTheme,
  width: number,
): string {
  return `/shots/${screen}-${device}-${theme}-${width}.webp`
}

/** The `srcset` of one theme of a screenshot on one device, every width it is saved at. */
export function shotSrcset(screen: ShotScreen, device: ShotDevice, theme: ShotTheme): string {
  return SHOT_DEVICES[device].widths
    .map((width) => `${shotSrc(screen, device, theme, width)} ${width}w`)
    .join(`, `)
}

/** The intrinsic size of a screenshot's widest file, for `width` and `height` on its `<img>`. */
export function shotSize(device: ShotDevice): { width: number; height: number } {
  const { width, height, widths } = SHOT_DEVICES[device]
  return { width: widths[0], height: Math.round(height * widths[0] / width) }
}
