/**
 * Linked PRs and `gh` answers, written by hand, that both engines' PR stats refresh read in four
 * passes of {@link PR_LIMIT}: the parity test compares this engine's `engine_pr_stats` with the
 * rows the old engine stored (`old-pr-stats.ts`, docs/engine-import.md "Parity"). No imports, so
 * the generator can load it under the old checkout's config.
 *
 * @module
 */

/** PRs read per pass, small so the order decides which PRs each pass reads. */
export const PR_LIMIT = 3

const S1 = `01a1d200-0000-7000-8000-000000000001`
const S2 = `01a1d200-0000-7000-8000-000000000002`

const link = (session_id: string, repo: string | null, number: number, minute: number) => ({
  session_id,
  url: `https://github.com/${repo ?? `x/y`}/pull/${number}`,
  repo,
  number,
  at: `2026-11-02T08:${String(minute).padStart(2, `0`)}:00.000Z`,
})

/** `engine_session_prs` rows: each PR's first link decides its place among the never-read ones. */
export const PR_LINKS = [
  link(S1, `o/r`, 1, 1),
  // An earlier link of #1 from another session: `MIN(at)` is this one.
  link(S2, `o/r`, 1, 0),
  link(S1, `o/r`, 2, 2),
  link(S1, `o/r`, 3, 3),
  // The same minute: by URL, compared by bytes, so `O/r` (0x4F) comes before `o/r` (0x6F).
  link(S1, `o/r`, 5, 4),
  link(S1, `O/r`, 4, 4),
  // Never handed to gh: a repository that reads as a flag, and a number that is no PR.
  link(S1, `--web/x`, 6, 5),
  link(S1, `o/r`, 0, 6),
  // No repository: never due.
  link(S1, null, 8, 7),
  link(S1, `o/r`, 9, 8),
]

const OPEN = { state: `OPEN`, mergedAt: null, additions: 1, deletions: 0 }

/** Answers `gh` with a failure. */
export const FAIL = Symbol(`fail`)
/** Makes `gh` throw, as when it is missing. */
export const THROW = Symbol(`throw`)

/** One `gh` answer: printed as JSON, printed as it is (a string), a failure, or a throw. */
export type GhAnswer = Record<string, unknown> | string | typeof FAIL | typeof THROW

/** Each pass: its time and `gh`'s answers by `<repo>#<number>`; a PR not listed fails. */
export const PR_PASSES: { now: string; answers: Record<string, GhAnswer> }[] = [
  {
    now: `2026-11-02T09:00:00.000Z`,
    answers: {
      // GitHub prints whole seconds.
      "o/r#1": { state: `MERGED`, mergedAt: `2026-11-02T08:30:00Z`, additions: 10, deletions: 5 },
      "o/r#2": OPEN,
      "o/r#3": THROW,
    },
  },
  {
    now: `2026-11-02T09:10:00.000Z`,
    answers: {
      "O/r#4": { state: `CLOSED`, mergedAt: null, additions: 2, deletions: 2 },
      "o/r#5": `{`,
      // Final since the first pass: never asked again.
      "o/r#1": { state: `OPEN`, mergedAt: null, additions: 0, deletions: 0 },
    },
  },
  {
    now: `2026-11-02T09:20:00.000Z`,
    answers: {
      "o/r#9": { state: `OPEN`, mergedAt: ``, additions: 7, deletions: 1 },
      "o/r#2": { state: `MERGED`, mergedAt: `2026-11-02T09:15:00Z`, additions: 3, deletions: 1 },
    },
  },
  {
    now: `2026-11-02T09:30:00.000Z`,
    answers: {
      "o/r#3": { ...OPEN, additions: 4 },
      // Without its numbers: fails the check, so only `checked_at` moves.
      "o/r#5": { state: `OPEN` },
    },
  },
]

/**
 * A fake `gh pr view <number> --repo <repo>` over `answers`, recording each call's
 * `<repo>#<number>` in `calls`.
 */
export function fixtureGh(answers: Record<string, GhAnswer>, calls: string[] = []) {
  return (args: string[], _signal: AbortSignal) => {
    const key = `${args[4]}#${args[2]}`
    calls.push(key)
    const answer = answers[key]
    if (answer === THROW) return Promise.reject(new Error(`gh: not found`))
    if (answer === undefined || answer === FAIL) {
      return Promise.resolve({ success: false, stdout: `` })
    }
    const stdout = typeof answer === `string` ? answer : JSON.stringify(answer)
    return Promise.resolve({ success: true, stdout })
  }
}
