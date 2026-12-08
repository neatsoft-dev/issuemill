/**
 * The screenshots of Issuemill's panel that the website shows, as `screenshots/capture.ts` writes
 * them into `static/shots/`: one source for the pages, which import these names and sizes instead
 * of writing file names by hand. Each alt text lives only in the site catalogs (`i18n/site/`),
 * such as `Home.shotAlt`. `screenshots/README.md` says how they are made.
 *
 * A file is `/shots/<screen>-<device>-<theme>-<width>.webp`, such as
 * `/shots/now-desktop-dark-1440.webp`.
 */

/** The screens photographed: only those a page shows. */
export const SHOT_SCREENS = [`now`] as const

export type ShotScreen = (typeof SHOT_SCREENS)[number]
export type ShotDevice = `desktop`
export type ShotTheme = `light` | `dark`

/**
 * The desktop viewport in CSS pixels, captured at device scale 2, and the widths its files are
 * saved at, widest first. The widest file is the viewport at scale 1.
 */
export const SHOT_DEVICES = {
  desktop: { width: 1440, height: 900, widths: [1440, 960, 720] },
} as const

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
