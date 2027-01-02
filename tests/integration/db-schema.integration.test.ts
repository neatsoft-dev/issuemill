import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createMarked, dropTestDatabase } from "./test-database.ts"

/**
 * `deno task db:schema` against a real Postgres: what `--live` prints is what the published branch
 * gives for the same migrations. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`.
 */

const REPO = fromFileUrl(new URL(`../../`, import.meta.url))

/** Runs a shell script in the repository and answers its output; throws when it fails. */
async function sh(script: string, env: Record<string, string>): Promise<string> {
  const { code, stdout, stderr } = await new Deno.Command(`sh`, {
    args: [`-euc`, script],
    cwd: REPO,
    env,
  }).output()
  if (code) throw new Error(new TextDecoder().decode(stderr))
  return new TextDecoder().decode(stdout)
}

Deno.test(`--live prints the same text as the published branch for the same migrations`, async () => {
  const connection = buildPostgresOptions(requireDbConnection())
  const database = `db_schema_${uuidV7().replaceAll(`-`, ``)}`
  const admin = postgres({ ...connection, max: 1, onnotice: () => {} })
  const dir = await Deno.makeTempDir()
  const env = { DB_NAME: database, DIR: dir }
  try {
    await createMarked(admin, database)
    await sh(
      `deno task db:migrate
      deno task db:schema --live --out="$DIR/schema"
      cd "$DIR/schema"
      git init --quiet
      git add .
      git -c user.name=test -c user.email=test@example.com commit --quiet --message schema
      git push --quiet . HEAD:refs/heads/db-schema
      git clone --quiet "$DIR/schema" "$DIR/checkout"
      mkdir -p "$DIR/checkout/libs/server/db"
      ln -s "$OLDPWD/libs/server/db/migrations" "$DIR/checkout/libs/server/db/migrations"`,
      env,
    )
    const sql = postgres({ ...connection, database, max: 1 })
    try {
      // A database that got its first migration last still describes the same schema.
      await sql`
        WITH first AS (
          DELETE FROM migrations WHERE id = (SELECT min(id) FROM migrations)
          RETURNING name, checksum
        ) INSERT INTO migrations (name, checksum) SELECT name, checksum FROM first`
    } finally {
      await sql.end({ timeout: 5 })
    }

    for (const name of [``, `runs`, `v_sessions`, `engine_round`]) {
      const live = await sh(`deno task db:schema --live ${name}`, env)
      const published = await sh(
        `repo=$PWD; cd "$DIR/checkout"
        deno run -A --config="$repo/deno.jsonc" "$repo/infra/scripts/db-schema.ts" ${name}`,
        env,
      )
      expect(live).toBe(published)
      expect(live).toContain(name || `- Last migration: `)
    }
  } finally {
    await dropTestDatabase(admin, database)
    await admin.end({ timeout: 5 })
    await Deno.remove(dir, { recursive: true })
  }
})
