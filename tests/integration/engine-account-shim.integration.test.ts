import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import postgres from "postgres"
import { buildPostgresOptions } from "@spy4x/server/db/postgres"
import { requireDbConnection } from "@spy4x/server/db/testing"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { Provider, RunMode } from "@domain/engine"
import { UserRole } from "@domain/identity"
import { RunStatus } from "@server/engine-runs/run.ts"
import { insertRun } from "@server/engine-runs/store.ts"
import { refusedSession, rollout } from "@server/engine-runs/testing/codex-session.ts"
// The shim runs it in a child process; imported so that a change it reaches runs this file.
import "../../infra/scripts/engine-account-call.ts"
import { createTestDatabase, dropTestDatabase } from "./test-database.ts"

/**
 * A run's `claude-as` as production runs it: the real `infra/bin/claude-as`, the real `deno` and
 * `engine-account-call.ts` against a real Postgres, with a fake real `claude-as` behind the shim.
 * Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than
 * skipping.
 */

const RUN_ID = uuidV7()

/**
 * Builds a stand-in checkout naming the database of `$ENV_FILE`, puts a fake of `$SHIM` (else
 * `claude-as`) behind its shim, calls the shim with the script's arguments and removes everything.
 */
const CALL = `
set -eu
dir=$(mktemp -d)
trap 'find "$dir" -delete' EXIT
trap 'exit 1' INT TERM
mkdir "$dir/checkout" "$dir/bin"
sh tests/engine-systemd/checkout.sh "$dir/checkout"
(umask 077 && printf '%s' "$ENV_FILE" >"$dir/checkout/infra/envs/.env")
name=\${SHIM:-claude-as}
printf '#!/bin/sh\\necho fake-%s\\nprintf "[%%s]\\\\n" "$@"\\nexit 7\\n' "$name" >"$dir/bin/$name"
chmod 700 "$dir/bin/$name"
# A home of its own, whose Codex folder \$LINK is a symlink to the one holding the session \$SESSION.
if [ -n "\${SESSION-}" ]; then
  DENO_DIR=$(deno info --json | sed -n 's/.*"denoDir": *"\\([^"]*\\)".*/\\1/p')
  export DENO_DIR HOME="$dir/home"
  file="$HOME/shared$ROLLOUT"
  mkdir -p "\${file%/*}" "$HOME/.config"
  printf '%s' "$SESSION" >"$file"
  ln -s "$HOME/shared" "$HOME/$LINK"
  [ "$LINK" = .codex ] || export CODEX_HOME="$HOME/$LINK"
fi
PATH="$dir/checkout/infra/bin:$dir/bin:$PATH" "$dir/checkout/infra/bin/$name" "$@"
`

const quoted = (value: string) => value.includes(`'`) ? `"${value}"` : `'${value}'`

/**
 * Runs `body` against a database of its own holding one running lead, a pause of `work` and a
 * usage-limit hold of `spent`. A database, not a schema: the shim's script connects with the
 * database's default `search_path`. `claudeAs` calls the run's `claude-as` with those arguments.
 */
async function withRun(
  body: (
    claudeAs: (...args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>,
  ) => Promise<void>,
  extraEnv: Record<string, string> = {},
) {
  const connection = buildPostgresOptions(requireDbConnection())
  const admin = postgres({ ...connection, max: 1, onnotice: () => {} })
  const database = `account_shim_test_${uuidV7().replaceAll(`-`, ``)}`
  const envFile = Object.entries({
    DB_HOST_PORT: `${Deno.env.get(`DB_HOST`)}:${Deno.env.get(`DB_PORT`) ?? 5432}`,
    DB_USER: Deno.env.get(`DB_USER`)!,
    DB_PASS: Deno.env.get(`DB_PASS`)!,
    DB_NAME: database,
  }).map(([name, value]) => `${name}=${quoted(value)}\n`).join(``)

  async function claudeAs(...args: string[]) {
    const env: Record<string, string> = { AGENT_RUN_ID: RUN_ID, ENV_FILE: envFile }
    // What the shim passes on to its check, so the child deno finds its cache.
    for (const name of [`PATH`, `HOME`, `DENO_DIR`]) {
      const value = Deno.env.get(name)
      if (value !== undefined) env[name] = value
    }
    Object.assign(env, extraEnv)
    const output = await new Deno.Command(`sh`, {
      args: [`-c`, CALL, `sh`, ...args],
      clearEnv: true,
      env,
    }).output()
    const text = new TextDecoder()
    return {
      code: output.code,
      stdout: text.decode(output.stdout),
      stderr: text.decode(output.stderr),
    }
  }

  try {
    await createTestDatabase(admin, database)
    const sql = postgres({ ...connection, database, max: 2, onnotice: () => {} })
    try {
      const [{ id: userId }] = await sql<{ id: number }[]>`
        WITH auth_user AS (INSERT INTO auth_users DEFAULT VALUES RETURNING id)
        INSERT INTO users (id, first_name, last_name, role)
        SELECT id, 'Test', 'Owner', ${UserRole.ADMIN} FROM auth_user RETURNING id`
      await insertRun(sql, {
        id: RUN_ID,
        name: `lead`,
        mode: RunMode.Lead,
        model: `opus`,
        effort: `medium`,
        cwd: `/work`,
        deadlineSec: 60,
        budgetMicros: 1,
        maxTurns: 1,
        allow: [],
        issue: null,
        startedAt: new Date(),
        endedAt: null,
        status: RunStatus.Running,
        activity: null,
        costMicros: null,
        turns: null,
        result: null,
        account: `personal`,
        resumeId: null,
      })
      await sql`INSERT INTO engine_accounts (account, provider)
        VALUES ('solo', ${Provider.Codex}), ('work', ${Provider.Claude}), ('spent', ${Provider.Claude})`
      await sql`
        INSERT INTO engine_account_pauses (account, reason, until, updated_by)
        VALUES ('work', 'saving quota', NULL, ${userId})`
      await sql`
        INSERT INTO engine_account_holds (account, until, run_id)
        VALUES ('spent', '2999-01-01T00:00:00Z', ${RUN_ID})`
    } finally {
      await sql.end({ timeout: 5 })
    }
    await body(claudeAs)
  } finally {
    await dropTestDatabase(admin, database)
    await admin.end({ timeout: 5 })
  }
}

Deno.test(`a run's claude-as for a free account starts the real one with its arguments`, async () => {
  await withRun(async (claudeAs) => {
    expect(await claudeAs(`personal`, `-p`, `two words`)).toEqual({
      code: 7,
      stdout: `fake-claude-as\n[personal]\n[-p]\n[two words]\n`,
      stderr: ``,
    })
  })
})

Deno.test(`a run's claude-as for a paused account says why and starts nothing`, async () => {
  await withRun(async (claudeAs) => {
    expect(await claudeAs(`work`, `-p`)).toEqual({
      code: 1,
      stdout: ``,
      stderr: `claude-as: work is paused: saving quota; it waits until it is resumed\n`,
    })
  })
})

Deno.test(`a run's claude-as for a spent account says until when and starts nothing`, async () => {
  await withRun(async (claudeAs) => {
    expect(await claudeAs(`spent`, `-p`)).toEqual({
      code: 1,
      stdout: ``,
      stderr:
        `claude-as: A run of spent hit its usage limit; it waits until 2999-01-01T00:00:00.000Z\n`,
    })
  })
})

/**
 * The real shim, `deno` and permissions: the check reads the refused session through a symlinked
 * sign-in folder, as the accounts' folders are on the engine's host.
 */
Deno.test(`a run's codex after a refused one says until when and starts nothing`, async () => {
  // A reset in three days: a hold never lasts over a week, and a passed one holds nothing.
  const reset = new Date(Date.now() + 3 * 86_400_000)
  const month = reset.toLocaleString(`en-US`, { month: `short` })
  const again = `at ${month} ${reset.getDate()}th, ${reset.getFullYear()} 4:59 AM.`
  for (const link of [`.codex`, `.config/codex-solo`]) {
    await withRun(async (codex) => {
      const { code, stdout, stderr } = await codex(`exec`)
      expect({ code, stdout }).toEqual({ code: 1, stdout: `` })
      // The hour is the host's local time, which the check's clean environment keeps to.
      expect(stderr).toMatch(
        /^codex: A run of solo hit its usage limit; it waits until \d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z\n$/,
      )
    }, {
      SHIM: `codex`,
      SESSION: refusedSession(new Date(), again),
      ROLLOUT: rollout(``, `2026/12/26`, `05-34-00`),
      LINK: link,
    })
  }
})
