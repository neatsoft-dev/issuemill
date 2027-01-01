/**
 * Linked PRs and `gh` answers, written by hand, that both engines read in eight passes: each pass
 * runs the PR stats refresh with {@link PR_LIMIT}, then the main CI refresh with
 * {@link MAIN_CI_LIMIT}. The parity test compares this engine's `engine_pr_stats` with the rows the
 * old engine stored (`old-pr-stats.ts`, docs/engine-import.md "Parity"). No imports, so the
 * generator can load it under the old checkout's config.
 *
 * @module
 */

/** PRs read per pass, small so the order decides which PRs each pass reads. */
export const PR_LIMIT = 3

/** Merges whose CI is read per pass, small so the order decides which merges each pass reads. */
export const MAIN_CI_LIMIT = 3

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

/** A full merge commit sha made of one hex digit. */
const sha = (digit: string) => digit.repeat(40)

const OPEN = { state: `OPEN`, mergedAt: null, additions: 1, deletions: 0, title: `Open` }

/** A merged PR's answer. */
const merged = (mergedAt: string, oid: string | null, title = `Merge`) => ({
  state: `MERGED`,
  mergedAt,
  additions: 1,
  deletions: 1,
  title,
  mergeCommit: oid === null ? null : { oid },
})

/** A combined commit status with one status per `[state, description]`. */
const ci = (state: string, ...statuses: [string, string | null][]) => ({
  state,
  total_count: statuses.length,
  statuses: statuses.map(([state, description]) => ({ state, description })),
})

/** Answers `gh` with a failure. */
export const FAIL = Symbol(`fail`)
/** Makes `gh` throw, as when it is missing. */
export const THROW = Symbol(`throw`)

/** One `gh` answer: printed as JSON, printed as it is (a string), a failure, or a throw. */
export type GhAnswer = Record<string, unknown> | string | typeof FAIL | typeof THROW

/**
 * Each pass: its time, the links it adds first, and `gh`'s answers by `<repo>#<number>` for a PR
 * and `<repo>@<sha>` for a commit status; a key not listed fails.
 */
export const PR_PASSES: {
  now: string
  links?: ReturnType<typeof link>[]
  answers: Record<string, GhAnswer>
}[] = [
  {
    now: `2026-11-02T09:00:00.000Z`,
    answers: {
      // GitHub prints whole seconds.
      "o/r#1": merged(`2026-11-02T08:30:00Z`, sha(`1`), `Add x`),
      "o/r#2": { ...OPEN, mergeCommit: null },
      "o/r#3": THROW,
      // No status 30 minutes after the merge: pending.
      [`o/r@${sha(`1`)}`]: ci(`pending`),
    },
  },
  {
    now: `2026-11-02T09:10:00.000Z`,
    answers: {
      "O/r#4": { ...OPEN, state: `CLOSED`, additions: 2, mergeCommit: null },
      "o/r#5": `{`,
      // Final since the first pass: never asked again.
      "o/r#1": { ...OPEN, mergeCommit: null },
      // Pending is read again.
      [`o/r@${sha(`1`)}`]: ci(`pending`, [`pending`, `Pipeline is running`]),
    },
  },
  {
    now: `2026-11-02T09:20:00.000Z`,
    answers: {
      "o/r#9": { ...OPEN, mergedAt: ``, title: ``, mergeCommit: null },
      "o/r#2": merged(`2026-11-02T09:15:00Z`, sha(`2`), `Revert "Add x"`),
      // `o/r@1…` is not listed: gh fails and the row stays pending.
      [`o/r@${sha(`2`)}`]: ci(`success`, [`success`, `Pipeline was successful`]),
    },
  },
  {
    now: `2026-11-02T09:30:00.000Z`,
    answers: {
      "o/r#3": { ...OPEN, additions: 4, mergeCommit: null },
      // Without its numbers: fails the check, so only `checked_at` moves.
      "o/r#5": { state: `OPEN` },
      // Final since the last pass: never asked again.
      [`o/r@${sha(`2`)}`]: ci(`failure`, [`failure`, `Pipeline failed`]),
      [`o/r@${sha(`1`)}`]: `{`,
    },
  },
  {
    // From here on, merges for the main CI rules: never-read, so the PR stats read them first.
    now: `2026-11-02T11:00:00.000Z`,
    links: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => link(S1, `c/i`, n, 10 + n)),
    answers: {
      "c/i#1": merged(`2026-11-02T10:00:00Z`, sha(`a`)),
      "c/i#2": merged(`2026-11-02T10:00:00Z`, sha(`b`)),
      "c/i#3": merged(`2026-11-02T10:10:00Z`, sha(`c`)),
      // No status 2.5 hours after the merge: no CI.
      [`o/r@${sha(`1`)}`]: ci(`pending`),
      // Every failed pipeline was canceled, whatever the case and spaces.
      [`c/i@${sha(`a`)}`]: ci(
        `failure`,
        [`failure`, ` Pipeline was CANCELED`],
        [`success`, `Pipeline was successful`],
      ),
      // One canceled, one failed: red.
      [`c/i@${sha(`b`)}`]: ci(
        `failure`,
        [`failure`, `Pipeline was canceled`],
        [`failure`, `Pipeline failed`],
      ),
      // Past the limit this pass: read in the next.
      [`c/i@${sha(`c`)}`]: ci(`success`, [`success`, null]),
    },
  },
  {
    now: `2026-11-02T11:10:00.000Z`,
    answers: {
      "c/i#4": merged(`2026-11-02T10:20:00Z`, sha(`d`)),
      "c/i#5": merged(`2026-11-02T10:20:00Z`, sha(`e`)),
      // A merge commit that could pass as a flag: never handed to gh.
      "c/i#6": merged(`2026-11-02T10:30:00Z`, `--paginate`),
      [`c/i@${sha(`c`)}`]: ci(`error`, [`error`, `Pipeline was canceled`]),
      [`c/i@${sha(`d`)}`]: ci(`error`, [`error`, `Pipeline errored`]),
      // A state this does not know: the row stays unread.
      [`c/i@${sha(`e`)}`]: ci(`queued`, [`queued`, null]),
    },
  },
  {
    now: `2026-11-02T11:20:00.000Z`,
    answers: {
      // Merged more than 3 days ago: its CI is never read.
      "c/i#7": merged(`2026-10-30T11:00:00Z`, sha(`f`)),
      "c/i#8": merged(`2026-11-02T10:40:00Z`, sha(`8`)),
      // No merge commit: its CI is never read.
      "c/i#9": merged(`2026-11-02T10:50:00Z`, null),
      // No total_count: bad output, the row stays unread.
      [`c/i@${sha(`e`)}`]: { state: `success` },
      [`c/i@${sha(`f`)}`]: ci(`success`, [`success`, null]),
      // A failure that lists no statuses.
      [`c/i@${sha(`8`)}`]: { state: `failure`, total_count: 1 },
    },
  },
  {
    now: `2026-11-02T11:30:00.000Z`,
    answers: {
      [`c/i@${sha(`e`)}`]: ci(`success`, [`success`, `Pipeline was successful`]),
      [`c/i@${sha(`8`)}`]: ci(`success`, [`success`, null]),
    },
  },
]

/** Reads `-f key=value` pairs from a `gh api graphql` argument list. */
function graphqlVars(args: string[]): Record<string, string> {
  const vars: Record<string, string> = {}
  for (let i = 2; i < args.length - 1; i++) {
    if (args[i] !== `-f`) continue
    const eq = args[i + 1].indexOf(`=`)
    if (eq > 0) vars[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1)
    i++
  }
  return vars
}

/** Converts a legacy REST combined status answer into the GraphQL `statusCheckRollup` shape. */
function asRollup(answer: Record<string, unknown>): Record<string, unknown> {
  if (
    `data` in answer || typeof answer.total_count !== `number` || typeof answer.state !== `string`
  ) {
    return answer
  }
  if (answer.total_count === 0) {
    return { data: { repository: { object: { statusCheckRollup: null } } } }
  }
  const statuses = Array.isArray(answer.statuses) ? answer.statuses : []
  return {
    data: {
      repository: {
        object: {
          statusCheckRollup: {
            state: answer.state.toUpperCase(),
            contexts: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: statuses.map((s) => ({
                __typename: `StatusContext`,
                ...(s as Record<string, unknown>),
              })),
            },
          },
        },
      },
    },
  }
}

/**
 * A fake `gh` over `answers`: `gh pr view <number> --repo <repo>` answers `<repo>#<number>` and
 * `gh api graphql` for `statusCheckRollup` answers `<owner>/<name>@<oid>` (or
 * `<owner>/<name>@<oid>#<after>` for later pages). Legacy REST status objects are adapted to the
 * GraphQL shape. Records each call's key in `calls`.
 */
export function fixtureGh(answers: Record<string, GhAnswer>, calls: string[] = []) {
  return (args: string[], _signal: AbortSignal) => {
    let key: string
    const isGraphql = args[0] === `api` && args[1] === `graphql`
    if (isGraphql) {
      const vars = graphqlVars(args)
      const base = `${vars.owner}/${vars.name}@${vars.oid}`
      key = vars.after ? `${base}#${vars.after}` : base
    } else {
      key = `${args[4]}#${args[2]}`
    }
    calls.push(key)
    const answer = answers[key]
    if (answer === THROW) return Promise.reject(new Error(`gh: not found`))
    if (answer === undefined || answer === FAIL) {
      return Promise.resolve({ success: false, stdout: `` })
    }
    const stdout = typeof answer === `string`
      ? answer
      : JSON.stringify(isGraphql ? asRollup(answer) : answer)
    return Promise.resolve({ success: true, stdout })
  }
}
