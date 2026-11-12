/**
 * Writes `old-pr-stats.ts`: runs the old engine's `refreshPrStats` (spy4x/ringmaster
 * `src/agent-import.ts`, a checkout at `~/sync/code/ringmaster`) over `pr-fixture.ts` in a temporary
 * folder, its four passes, and prints the `pr_stats` rows. Run it after changing the fixture, from
 * this repository's root (docs/engine-import.md, "Parity"):
 *
 * ```sh
 * T=$(mktemp -d)
 * deno run -A --config ~/sync/code/ringmaster/deno.jsonc \
 *   libs/server/engine-import/testing/old-pr-stats-gen.ts "$PWD" "$T" \
 *   > libs/server/engine-import/testing/old-pr-stats.ts
 * find "$T" -delete && deno fmt libs/server/engine-import/testing/old-pr-stats.ts
 * ```
 *
 * @module
 */
const [worktree, tmp] = Deno.args
const old = await import(`${Deno.env.get("HOME")}/sync/code/ringmaster/src/agent-import.ts`)
const fx = await import(`${worktree}/libs/server/engine-import/testing/pr-fixture.ts`)
const db = await old.openImportDb(old.runtimeFiles, `${tmp}/state`)
for (const pr of fx.PR_LINKS) {
  await db.execute(
    `INSERT INTO session_prs (session_id, url, repo, number, at) VALUES (?, ?, ?, ?, ?)`,
    pr.session_id,
    pr.url,
    pr.repo,
    pr.number,
    pr.at,
  )
}
const calls: string[] = []
const stored = []
for (const pass of fx.PR_PASSES) {
  const gh = fx.fixtureGh(pass.answers, calls)
  stored.push(await old.refreshPrStats(db, gh, new Date(pass.now), fx.PR_LIMIT))
}
const rows = await db.queryAll(`SELECT * FROM pr_stats ORDER BY url`)
await db.close()
console.error(JSON.stringify({ stored, calls }))
console.log(`/**
 * The \`pr_stats\` rows the old engine's \`refreshPrStats\` (spy4x/ringmaster
 * \`src/agent-import.ts\`) stored for \`pr-fixture.ts\`, its four passes of \`PR_LIMIT\`, the \`gh\`
 * calls they made and the PRs each stored. Generated; docs/engine-import.md "Parity" says how. Do
 * not edit by hand.
 *
 * @module
 */
export const OLD_PR_STATS: Record<string, unknown>[] = ${JSON.stringify(rows, null, 2)}

export const OLD_GH_CALLS: string[] = ${JSON.stringify(calls)}

export const OLD_STORED: number[] = ${JSON.stringify(stored)}`)
