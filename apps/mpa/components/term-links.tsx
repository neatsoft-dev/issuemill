// Links from a business page's words to their definitions on the glossary. A message marks the
// first use of a term with its tag, such as `<pr>pull request</pr>`, and `termLinks` draws each
// tag as a link to that term's anchor, in the page's language.
import type { JSX } from "preact"
import { glossaryPath, type GlossaryTermId } from "../glossary.ts"

/** Each tag a message may use, and the glossary term it links to. */
const TERM_TAGS = {
  agent: `agent`,
  run: `run`,
  parked: `parked-run`,
  reviewer: `reviewer-agent`,
  repo: `repository`,
  issue: `github-issue`,
  pr: `pull-request`,
  review: `code-review`,
  ci: `ci`,
  merge: `merge`,
  subscription: `claude-subscription`,
  limit: `daily-limit`,
  pace: `weekly-pace`,
  server: `server`,
} as const satisfies Record<string, GlossaryTermId>

/**
 * The tags of {@link TERM_TAGS}, each drawn as a link to its term on the glossary. `href` turns a
 * path into the page's language, as `useSite().href` does.
 */
export function termLinks(
  href: (path: string) => string,
): Record<keyof typeof TERM_TAGS, (text: string) => JSX.Element> {
  return Object.fromEntries(
    Object.entries(TERM_TAGS).map(([tag, id]) => [
      tag,
      (text: string) => (
        <a href={href(glossaryPath(id))} class="underline underline-offset-4">{text}</a>
      ),
    ]),
  ) as Record<keyof typeof TERM_TAGS, (text: string) => JSX.Element>
}
