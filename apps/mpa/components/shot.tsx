import type { JSX } from "preact"

/**
 * When a picture shows its dark theme: on a device that asks for dark, and only with JavaScript on,
 * since without it `/theme.js` never darkens the page (`routes/_app.tsx`) and a dark picture would
 * sit on a light page.
 */
export const DARK_MEDIA = `(prefers-color-scheme: dark) and (scripting: enabled)`

/**
 * The widths every screenshot is saved at, widest first, from the 1280×800 viewport
 * (`screenshots/capture.ts`). The 800 px file is the one a phone at device scale 2 fetches for a
 * picture as wide as the page.
 */
export const SHOT_WIDTHS = [1280, 800, 640] as const
const HEIGHT = 800

/** The `srcset` of one theme of a screenshot, from the naming scheme of `static/shots/`. */
export function shotSrcset(name: string, theme: `light` | `dark`): string {
  return SHOT_WIDTHS.map((width) => `/shots/${name}-${theme}-${width}.webp ${width}w`).join(`, `)
}

export interface ShotProps {
  /** The screenshot's name in `static/shots/`, such as `dashboard`. */
  name: string
  /** What the screen shows, for a reader who cannot see it. */
  alt: string
  /** How wide the image is drawn, for the browser's choice of file. */
  sizes: string
  class?: string
}

/**
 * A screenshot of the product, light or dark as the page is (`DARK_MEDIA`), at the width the
 * layout needs. Sized by `width` and `height`, so nothing moves when it loads, and loaded lazily:
 * no screenshot sits in the first screen.
 */
export function Shot({ name, alt, sizes, class: className = `` }: ShotProps): JSX.Element {
  return (
    <picture>
      <source media={DARK_MEDIA} srcset={shotSrcset(name, `dark`)} sizes={sizes} />
      <img
        src={`/shots/${name}-light-${SHOT_WIDTHS[0]}.webp`}
        srcset={shotSrcset(name, `light`)}
        sizes={sizes}
        width={SHOT_WIDTHS[0]}
        height={HEIGHT}
        alt={alt}
        loading="lazy"
        decoding="async"
        class={`block h-auto w-full ${className}`}
      />
    </picture>
  )
}
