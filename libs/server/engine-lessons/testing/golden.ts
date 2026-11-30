/**
 * The old engine's retro briefs for the facts in `facts.ts`, made once by running the
 * brief assembly, `lessonLines`, `lessonCost` and `quoted` copied verbatim from
 * spy4x/ringmaster-prototype `src/agent-run.ts` on them. Regenerate them only from the old code.
 *
 * @module
 */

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
