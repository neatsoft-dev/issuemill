/**
 * The `pr_stats` rows the old engine's `refreshPrStats` (spy4x/ringmaster
 * `src/agent-import.ts`) stored for `pr-fixture.ts`, its four passes of `PR_LIMIT`, the `gh`
 * calls they made and the PRs each stored. Generated; docs/engine-import.md "Parity" says how. Do
 * not edit by hand.
 *
 * @module
 */
export const OLD_PR_STATS: Record<string, unknown>[] = [
  {
    "url": "https://github.com/--web/x/pull/6",
    "repo": "--web/x",
    "number": 6,
    "state": null,
    "merged_at": null,
    "additions": null,
    "deletions": null,
    "checked_at": "2026-11-02T09:30:00.000Z",
  },
  {
    "url": "https://github.com/O/r/pull/4",
    "repo": "O/r",
    "number": 4,
    "state": "CLOSED",
    "merged_at": null,
    "additions": 2,
    "deletions": 2,
    "checked_at": "2026-11-02T09:10:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/0",
    "repo": "o/r",
    "number": 0,
    "state": null,
    "merged_at": null,
    "additions": null,
    "deletions": null,
    "checked_at": "2026-11-02T09:20:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/1",
    "repo": "o/r",
    "number": 1,
    "state": "MERGED",
    "merged_at": "2026-11-02T08:30:00Z",
    "additions": 10,
    "deletions": 5,
    "checked_at": "2026-11-02T09:00:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/2",
    "repo": "o/r",
    "number": 2,
    "state": "MERGED",
    "merged_at": "2026-11-02T09:15:00Z",
    "additions": 3,
    "deletions": 1,
    "checked_at": "2026-11-02T09:20:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/3",
    "repo": "o/r",
    "number": 3,
    "state": "OPEN",
    "merged_at": null,
    "additions": 4,
    "deletions": 0,
    "checked_at": "2026-11-02T09:30:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/5",
    "repo": "o/r",
    "number": 5,
    "state": null,
    "merged_at": null,
    "additions": null,
    "deletions": null,
    "checked_at": "2026-11-02T09:30:00.000Z",
  },
  {
    "url": "https://github.com/o/r/pull/9",
    "repo": "o/r",
    "number": 9,
    "state": "OPEN",
    "merged_at": null,
    "additions": 7,
    "deletions": 1,
    "checked_at": "2026-11-02T09:20:00.000Z",
  },
]

export const OLD_GH_CALLS: string[] = [
  "o/r#1",
  "o/r#2",
  "o/r#3",
  "O/r#4",
  "o/r#5",
  "o/r#9",
  "o/r#2",
  "o/r#3",
  "o/r#5",
]

export const OLD_STORED: number[] = [2, 1, 2, 1]
