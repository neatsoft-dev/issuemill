/**
 * Writes `old-rows.ts`: runs the old engine's importer (acme/ringmaster-prototype `src/agent-import.ts`, a
 * checkout at `/home/u/sync/code/ringmaster-prototype`) over `fixture.ts` in a temporary folder, both passes, and
 * prints the six transcript tables with paths under `ROOT`. Run it after changing the fixture, from
 * this repository's root (docs/engine-import.md, "Parity"):
 *
 * ```sh
 * T=$(mktemp -d)
 * deno run -A --config /home/u/sync/code/ringmaster-prototype/deno.jsonc \
 *   libs/server/engine-import/testing/old-rows-gen.ts "$PWD" "$T" \
 *   > libs/server/engine-import/testing/old-rows.ts
 * find "$T" -delete && deno fmt libs/server/engine-import/testing/old-rows.ts
 * ```
 *
 * @module
 */
const [worktree, tmp] = Deno.args
const old = await import(
  `${Deno.env.get("HOME")}/sync/code/ringmaster-prototype/src/agent-import.ts`
)
const fx = await import(`${worktree}/libs/server/engine-import/testing/fixture.ts`)
// Plain `/` joins: the old checkout's import map, which this runs under, has no `@std/path`.
const projects = `${tmp}/projects`
const real = (p: string) => `${projects}${p.slice(fx.ROOT.length)}`
async function write(map: Record<string, string>, mtime: number, append: boolean) {
  for (const [p, text] of Object.entries(map)) {
    await Deno.mkdir(real(p).slice(0, real(p).lastIndexOf(`/`)), { recursive: true })
    await Deno.writeTextFile(real(p), text, { append })
    await Deno.utime(real(p), new Date(mtime), new Date(mtime))
  }
}
await write(fx.FIRST, fx.FIRST_MTIME, false)
await write(fx.STALE_FILES, fx.STALE_MTIME, false)
const db = await old.openImportDb(old.runtimeFiles, `${tmp}/state`)
const run = () =>
  old.importTranscripts({
    files: old.runtimeFiles,
    db,
    projectsDir: projects,
    now: () => new Date(fx.SINCE),
    chunkBytes: fx.FIXTURE_CHUNK,
  })
const first = await run()
await write(fx.APPENDED, fx.SECOND_MTIME, true)
const second = await run()
const tables = [
  `sessions`,
  `messages`,
  `api_calls`,
  `tool_calls`,
  `transcript_files`,
  `session_prs`,
]
const out: Record<string, unknown[]> = {}
for (const t of tables) {
  const rows = await db.queryAll(`SELECT * FROM ${t} ORDER BY 1, 2`)
  out[t] = rows.map((r: Record<string, unknown>) =>
    t === `transcript_files` ? { ...r, path: fx.ROOT + String(r.path).slice(projects.length) } : r
  )
}
const since = await db.queryOne(`SELECT value FROM meta WHERE key = 'import_since'`)
await db.close()
console.error(JSON.stringify({ first, second, since }))
console.log(`/**
 * The rows the old engine's importer (acme/ringmaster-prototype \`src/agent-import.ts\`) stored for
 * \`fixture.ts\`, its two passes in chunks of \`FIXTURE_CHUNK\` bytes, by old table name.
 * Generated; docs/engine-import.md "Parity" says how. Do not edit by hand.
 *
 * @module
 */
export const OLD_ROWS: Record<string, Record<string, unknown>[]> = ${
  // Bare keys: tests/no-uuid-v4.test.ts reads a quoted uuid key as the npm package of that name.
  JSON.stringify(out, null, 2).replace(/^(\s*)"([a-z_]+)":/gm, `$1$2:`)}`)
