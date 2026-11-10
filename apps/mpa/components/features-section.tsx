import type { JSX } from "preact"
import { IconCheck } from "@spy4x/preact-icons"

/** What a feature gives, one check-marked fact a line. */
export function CheckList({ items }: { items: readonly string[] }): JSX.Element {
  return (
    <ul class="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item} class="flex items-start gap-2">
          <IconCheck class="mt-1 size-4 shrink-0 text-primary" aria-hidden="true" />
          <span class="text-pretty">{item}</span>
        </li>
      ))}
    </ul>
  )
}
