/**
 * Writes `old-pr-stats.ts`: runs the old engine's `refreshPrStats`, then its `refreshMainCi`, with
 * the same time (acme/ringmaster-prototype `src/agent-import.ts`, a checkout at `/home/u/sync/code/ringmaster-prototype`)
 * over each pass of `pr-fixture.ts` in a temporary folder, and prints the `pr_stats` rows. Run it
 * after changing the fixture, from this repository's root (docs/engine-import.md, "Parity"):
 *
 * ```sh
 * T=$(mktemp -d)
 * deno run -A --config /home/u/sync/code/ringmaster-prototype/deno.jsonc \
 *   libs/server/engine-import/testing/old-pr-stats-gen.ts "$PWD" "$T" \
 *   > libs/server/engine-import/testing/old-pr-stats.ts
 * find "$T" -delete && deno fmt libs/server/engine-import/testing/old-pr-stats.ts
 * ```
 *
 * @module
 */
const [worktree, tmp] = Deno.args
const old = await import(
  `${Deno.env.get("HOME")}/sync/code/ringmaster-prototype/src/agent-import.ts`
)
const fx = await import(`${worktree}/libs/server/engine-import/testing/pr-fixture.ts`)
const db = await old.openImportDb(old.runtimeFiles, `${tmp}/state`)

// deno-lint-ignore no-explicit-any
async function insertLinks(links: any[]) {
  for (const pr of links) {
    await db.execute(
      `INSERT INTO session_prs (session_id, url, repo, number, at) VALUES (?, ?, ?, ?, ?)`,
      pr.session_id,
      pr.url,
      pr.repo,
      pr.number,
      pr.at,
    )
  }
}

await insertLinks(fx.PR_LINKS)
const calls: string[] = []
const stored = []
const mainCi = []
for (const pass of fx.PR_PASSES) {
  await insertLinks(pass.links ?? [])
  const gh = fx.fixtureGh(pass.answers, calls)
  const now = new Date(pass.now)
  stored.push(await old.refreshPrStats(db, gh, now, fx.PR_LIMIT))
  mainCi.push(await old.refreshMainCi(db, gh, now, fx.MAIN_CI_LIMIT))
}
const rows = await db.queryAll(`SELECT * FROM pr_stats ORDER BY url`)
await db.close()
console.error(JSON.stringify({ stored, mainCi, calls }))
console.log(`/**
 * The \`pr_stats\` rows the old engine (acme/ringmaster-prototype \`src/agent-import.ts\`) stored for
 * \`pr-fixture.ts\`, each pass running \`refreshPrStats\` and then \`refreshMainCi\`, the \`gh\` calls
 * they made, and the PRs and merges each pass stored. Generated; docs/engine-import.md "Parity" says
 * how. Do not edit by hand.
 *
 * @module
 */
export const OLD_PR_STATS: Record<string, unknown>[] = ${JSON.stringify(rows, null, 2)}

export const OLD_GH_CALLS: string[] = ${JSON.stringify(calls)}

export const OLD_STORED: number[] = ${JSON.stringify(stored)}

export const OLD_MAIN_CI: number[] = ${JSON.stringify(mainCi)}`)
