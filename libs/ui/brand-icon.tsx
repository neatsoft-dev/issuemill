import type { JSX } from "preact"
import type { IconProps } from "@spy4x/preact-icons"

/**
 * Ringmaster's mark: a ring with one run circling it, drawn like the library's outline icons
 * (a 24-unit box, a 2-unit stroke in `currentColor`, `size-5` unless `class` says otherwise). It
 * is hidden from screen readers unless it gets a name, as every icon of `@spy4x/preact-icons` is.
 * The favicons draw the same shapes.
 */
export function IconRingmaster(props: IconProps): JSX.Element {
  const label = props[`aria-label`]
  const named = label || props.title
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      class={props.class ?? `size-5`}
      aria-hidden={named ? undefined : `true`}
      role={named ? `img` : undefined}
      aria-label={label}
    >
      {props.title ? <title>{props.title}</title> : null}
      <circle cx="12" cy="12" r="8" />
      <circle cx="17.66" cy="6.34" r="2.5" fill="currentColor" stroke="none" />
    </svg>
  )
}
