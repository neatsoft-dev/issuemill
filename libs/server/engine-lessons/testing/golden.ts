/**
 * The old engine's tick and retro briefs for the facts in `facts.ts`, made once by running the
 * brief assembly, `lessonLines`, `lessonCost` and `quoted` copied verbatim from spy4x/ringmaster
 * `src/agent-run.ts` on them. Regenerate them only from the old code.
 *
 * @module
 */

/** The old tick brief of `FULL_ITEM` with `KINDS`. */
export const LEAD_FULL = [
  "# Tick brief",
  "",
  "You are a lead run. Database: {{database}}.",
  "State: {{state}}; again {{database}} and {{state}}.",
  "",
  "## Your issue",
  "",
  "- Issue: spy4x/seed#12",
  "- Title: Add the thing",
  "- Source: unblock:spy4x/financy#7",
  "- Where an earlier run left it: parked after review round 2",
  "- Why now: spy4x/financy#7 waits on it; it runs outside its project's lead limit",
  "- Claim: stale (`in-progress`, no commit or new claim for 24 hours); resume it, see the brief",
  "",
  "## The last run's handoff",
  "",
  "Branch feat/x, PR #40 open.",
  "Next: fix the test.",
  "",
  "## Open lessons",
  "",
  '- denied: 3 open, 40 min, 5000 tokens, newest 2026-11-12. Newest: "Bash: git push --force origin main"; "Bash: curl -X POST https://example.com/hook"',
  '- slow-ci: 2 open, 25 min, newest 2026-11-11. Newest: "CI took 25 minutes with a \\"quoted\\" line"; "x"',
  '- flaky-e2e: 1 open, 1200 tokens, newest 2026-11-10. Newest: "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word…"',
  '- gh-rate: 4 open, newest 2026-11-09. Newest: "spaced out"; "tabs and returns"',
  '- docs: 1 open, newest 2026-11-08. Newest: "one detail"',
].join("\n")

/** The old tick brief of `PLAIN_ITEM` with `KINDS`. */
export const LEAD_PLAIN = [
  "# Tick brief",
  "",
  "You are a lead run. Database: {{database}}.",
  "State: {{state}}; again {{database}} and {{state}}.",
  "",
  "## Your issue",
  "",
  "- Issue: spy4x/financy#3",
  "- Title: Fix totals",
  "- Source: milestone:Launch",
  "",
  "## Open lessons",
  "",
  '- denied: 3 open, 40 min, 5000 tokens, newest 2026-11-12. Newest: "Bash: git push --force origin main"; "Bash: curl -X POST https://example.com/hook"',
  '- slow-ci: 2 open, 25 min, newest 2026-11-11. Newest: "CI took 25 minutes with a \\"quoted\\" line"; "x"',
  '- flaky-e2e: 1 open, 1200 tokens, newest 2026-11-10. Newest: "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word…"',
  '- gh-rate: 4 open, newest 2026-11-09. Newest: "spaced out"; "tabs and returns"',
  '- docs: 1 open, newest 2026-11-08. Newest: "one detail"',
].join("\n")

/** The old tick brief of `PLAIN_ITEM` with no open lessons. */
export const LEAD_EMPTY = [
  "# Tick brief",
  "",
  "You are a lead run. Database: {{database}}.",
  "State: {{state}}; again {{database}} and {{state}}.",
  "",
  "## Your issue",
  "",
  "- Issue: spy4x/financy#3",
  "- Title: Fix totals",
  "- Source: milestone:Launch",
  "",
  "## Open lessons",
  "",
  "None yet.",
].join("\n")

/** The old retro brief with `KINDS`, its places `OLD_PLACES`. */
export const RETRO_FULL = [
  "# Tick brief",
  "",
  "You are a lead run. Database: /old/state/runs.sqlite.",
  "State: /old/state; again /old/state/runs.sqlite and /old/state.",
  "",
  "## Open lessons by kind",
  "",
  '- denied: 3 open, 40 min, 5000 tokens, newest 2026-11-12. Newest: "Bash: git push --force origin main"; "Bash: curl -X POST https://example.com/hook"',
  '- slow-ci: 2 open, 25 min, newest 2026-11-11. Newest: "CI took 25 minutes with a \\"quoted\\" line"; "x"',
  '- flaky-e2e: 1 open, 1200 tokens, newest 2026-11-10. Newest: "word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word…"',
  '- gh-rate: 4 open, newest 2026-11-09. Newest: "spaced out"; "tabs and returns"',
  '- docs: 1 open, newest 2026-11-08. Newest: "one detail"',
  '- sixth: 1 open, newest 2026-11-07. Newest: "cut from a lead brief"',
  "",
  "## Commands",
  "",
  "agent-run is `deno run -A /old/src/agent-run.ts`",
].join("\n")

/** The old retro brief with no open lessons, its places `OLD_PLACES`. */
export const RETRO_EMPTY = [
  "# Tick brief",
  "",
  "You are a lead run. Database: /old/state/runs.sqlite.",
  "State: /old/state; again /old/state/runs.sqlite and /old/state.",
  "",
  "## Open lessons by kind",
  "",
  "None yet.",
  "",
  "## Commands",
  "",
  "agent-run is `deno run -A /old/src/agent-run.ts`",
].join("\n")
