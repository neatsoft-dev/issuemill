import type { JSX } from "preact"
import { type ShotScreen, shotSize, shotSrc, shotSrcset } from "../shots.ts"

/**
 * When a picture shows its dark theme: on a device that asks for dark, and only with JavaScript on,
 * since without it `/theme.js` never darkens the page (`routes/_app.tsx`) and a dark picture would
 * sit on a light page.
 */
export const DARK_MEDIA = `(prefers-color-scheme: dark) and (scripting: enabled)`

export interface ShotProps {
  /** The screen in `static/shots/`, such as `now` (`shots.ts`). */
  screen: ShotScreen
  /** What the screen shows, for a reader who cannot see it. */
  alt: string
  /** How wide the image is drawn, for the browser's choice of file. */
  sizes: string
  class?: string
  /** The image's `data-e2e` hook. */
  e2e?: string
}

/**
 * A desktop screenshot of the product, light or dark as the page is (`DARK_MEDIA`), at the width
 * the layout needs. Sized by `width` and `height`, so nothing moves when it loads, and loaded
 * lazily: no screenshot sits in the first screen.
 */
export function Shot(
  { screen, alt, sizes, class: className = ``, e2e }: ShotProps,
): JSX.Element {
  const { width, height } = shotSize(`desktop`)
  return (
    <picture>
      <source media={DARK_MEDIA} srcset={shotSrcset(screen, `desktop`, `dark`)} sizes={sizes} />
      <img
        src={shotSrc(screen, `desktop`, `light`, width)}
        srcset={shotSrcset(screen, `desktop`, `light`)}
        sizes={sizes}
        width={width}
        height={height}
        alt={alt}
        loading="lazy"
        decoding="async"
        class={`block h-auto w-full ${className}`}
        data-e2e={e2e}
      />
    </picture>
  )
}
