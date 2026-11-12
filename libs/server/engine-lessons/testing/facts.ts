/**
 * The facts the golden briefs in `golden.ts` were made from: a template with stray whitespace and
 * both places twice, six lesson kinds (costs with and without minutes or tokens, details with
 * newlines, quotes and runs of whitespace, one past the quote limit), and two queue items.
 *
 * @module
 */
import type { BriefItem, RetroPlaces } from "../brief.ts"
import type { LessonGroup } from "../lessons.ts"

/** A brief template, as read from its file. */
export const TEMPLATE =
  `\n  # Tick brief\n\nYou are a lead run. Database: {{database}}.\nState: {{state}}; again {{database}} and {{state}}.\n\n`

/** Six open kinds, most minutes first; a lead brief carries the first five. */
export const KINDS: LessonGroup[] = [
  {
    kind: `denied`,
    open: 3,
    minutes: 40,
    tokens: 5000,
    newest: `2026-11-12`,
    details: [`Bash: git push --force origin main`, `Bash: curl -X POST https://example.com/hook`],
  },
  {
    kind: `slow-ci`,
    open: 2,
    minutes: 25,
    tokens: 0,
    newest: `2026-11-11`,
    details: [`CI took 25 minutes\nwith a "quoted" line`, `x`],
  },
  {
    kind: `flaky-e2e`,
    open: 1,
    minutes: 0,
    tokens: 1200,
    newest: `2026-11-10`,
    details: [`word `.repeat(80)],
  },
  {
    kind: `gh-rate`,
    open: 4,
    minutes: 0,
    tokens: 0,
    newest: `2026-11-09`,
    details: [`  spaced   out  `, `tabs\tand\r\nreturns`],
  },
  { kind: `docs`, open: 1, minutes: 0, tokens: 0, newest: `2026-11-08`, details: [`one detail`] },
  {
    kind: `sixth`,
    open: 1,
    minutes: 0,
    tokens: 0,
    newest: `2026-11-07`,
    details: [`cut from a lead brief`],
  },
]

/** An unblock item with every optional line: a reason, a stale claim and a handoff. */
export const FULL_ITEM: BriefItem = {
  issue: `spy4x/seed#12`,
  title: `Add the thing`,
  source: `unblock:spy4x/financy#7`,
  reason: `parked after review round 2`,
  handoff: `Branch feat/x, PR #40 open.\nNext: fix the test.`,
  staleClaim: true,
}

/** A milestone item with none of them. */
export const PLAIN_ITEM: BriefItem = {
  issue: `spy4x/financy#3`,
  title: `Fix totals`,
  source: `milestone:Launch`,
  reason: null,
  handoff: null,
  staleClaim: false,
}

/** The old retro's places: its database, its state folder and its commands line. */
export const OLD_PLACES: RetroPlaces = {
  database: `/old/state/runs.sqlite`,
  state: `/old/state`,
  commands: "agent-run is `deno run -A /old/src/agent-run.ts`",
}
