import type { JSX } from "preact"
import { LanguagePicker } from "@spy4x/preact-ui/language-picker"

/**
 * The header's language menu, which wakes in the browser with the header (`site-header.tsx`):
 * Escape, a press outside and the arrow keys then work, and focus returns to its button. Without
 * JavaScript it stays the library's `<details>` menu of plain links. Island props travel as JSON,
 * so the page sends the address of each language (`hrefs`, in menu order) and the menu's
 * translated name (`label`) instead of a function and a translator.
 */
export default function LanguageMenu(
  { current, hrefs, label }: { current: string; hrefs: Record<string, string>; label: string },
): JSX.Element {
  return (
    <LanguagePicker
      mode="menu"
      languages={Object.keys(hrefs)}
      current={current}
      href={(tag) => hrefs[tag]}
      labels={{ label }}
    />
  )
}
