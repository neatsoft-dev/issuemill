/**
 * infra/backup/backup.sh saves the bundled file store only when it is complete. The real script
 * runs here with `restic`, `psql` and `sleep` replaced by shell functions that record their calls.
 *
 * Run: deno task test tests/backup-files.test.ts
 */
import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"

const ROOT = new URL(`../`, import.meta.url)
const read = (path: string) => Deno.readTextFile(fromFileUrl(new URL(path, ROOT)))

/**
 * A scratch folder under `tests/`, which the task grants: the OS temp folder moves with `TMPDIR`,
 * which a permission flag cannot follow.
 */
function tempDir(): Promise<string> {
  return Deno.makeTempDir({ dir: fromFileUrl(new URL(`.`, import.meta.url)), prefix: `.scratch-` })
}

Deno.test(`backup receives the active Compose profiles and the Garage mount`, async () => {
  const { services } = parse(await read(`infra/compose/compose.shared.yml`)) as {
    services: { backup: { environment: string[]; volumes: unknown[] } }
  }
  expect(services.backup.environment).toContain(`COMPOSE_PROFILES=\${COMPOSE_PROFILES:-}`)
  expect(services.backup.environment).toContain(`FILES_DIR=/run/files`)
  expect(services.backup.volumes).toContain(`../../.volumes/garage:/run/files:ro,z`)
})

// Stop the real scheduler at its first sleep. The command doubles record only observable effects.
const backupCommands = `
restic() {
  echo "$*" >> calls
  if [[ "$*" == *"--tag files "* ]]; then
    if [[ "$RESULT" = rotate ]]; then mkdir files/meta/snapshots/03; return; fi
    if [[ "$RESULT" = truncate ]]; then : > files/meta/snapshots/01/db.sqlite; return; fi
    return "$RESULT"
  fi
}
psql() { echo status >> calls; }
sleep() { echo "delay $1"; exit 42; }
export -f restic psql sleep
exec bash "$@"
`

for (
  const [scenario, profiles, store, result, expected, delay] of [
    [`rejects missing data`, `backup,files,monitoring`, `no data`, 0, `reject`, 3600],
    [`requires a mount path with files enabled`, `files`, `unset`, 0, `reject`, 3600],
    [`rejects linked data`, `files`, `link:data`, 0, `reject`, 3600],
    [`rejects linked snapshots`, `files`, `link:meta/snapshots`, 0, `reject`, 3600],
    [`rejects a linked folder`, `files`, `link:meta/snapshots/01`, 0, `reject`, 3600],
    [`rejects a linked db`, `files`, `link:meta/snapshots/01/db.sqlite`, 0, `reject`, 3600],
    [`waits for snapshots`, `files`, `no snapshots`, 0, `reject`, 3600],
    [
      `waits for the first snapshot in an empty folder`,
      `backup, files `,
      `empty`,
      0,
      `reject`,
      3600,
    ],
    [`rejects a snapshot without db.sqlite`, `*`, `no db`, 0, `reject`, 3600],
    [`rejects a zero-byte db.sqlite`, `files`, `zero`, 0, `reject`, 3600],
    [`rejects a directory named db.sqlite`, `files`, `directory`, 0, `reject`, 3600],
    [`rejects a newer empty snapshot despite an older copy`, `files`, `partial`, 0, `reject`, 3600],
    [`rejects rotation during the copy`, `files`, `ready`, `rotate`, `copy`, 3600],
    [`rejects truncation during the copy`, `files`, `ready`, `truncate`, `copy`, 3600],
    [`saves a complete store with empty data`, `backup,files`, `ready`, 0, `copy`, 86400],
    [`ignores stale files when disabled`, `backup`, `ready`, 0, `skip`, 86400],
    [`ignores similarly named profiles`, `backup,myfiles,files2`, `ready`, 0, `skip`, 86400],
    [`saves an explicit store outside Compose`, undefined, `ready`, 0, `copy`, 86400],
    [`works without a store outside Compose`, undefined, `unset`, 0, `skip`, 86400],
    [`retries a locked file backup hourly`, `files`, `ready`, 11, `copy`, 3600],
    [`retries other restic failures daily`, `files`, `ready`, 3, `copy`, 86400],
  ] as const
) {
  Deno.test(`backup ${scenario}`, async () => {
    const dir = await tempDir()
    try {
      const snapshots = `${dir}/files/meta/snapshots`
      if (store !== `no data`) await Deno.mkdir(`${dir}/files/data`, { recursive: true })
      if (store !== `no snapshots`) {
        await Deno.mkdir(store === `empty` ? snapshots : `${snapshots}/01`, { recursive: true })
        if (store === `directory`) await Deno.mkdir(`${snapshots}/01/db.sqlite`)
        else if (store !== `empty` && store !== `no db`) {
          await Deno.writeTextFile(`${snapshots}/01/db.sqlite`, store === `zero` ? `` : `metadata`)
        }
        if (store === `partial`) await Deno.mkdir(`${snapshots}/02`)
      }
      if (store.startsWith(`link:`)) {
        const path = `${dir}/files/${store.slice(5)}`
        await Deno.rename(path, `${dir}/target`)
        const link = await new Deno.Command(`bash`, {
          args: [`-c`, `ln -s "$1" "$2"`, `bash`, `${dir}/target`, path],
        }).output()
        expect(link.success).toBe(true)
      }
      const env: Record<string, string> = {
        PATH: `/usr/bin:/bin`,
        PROJECT: `test`,
        PGHOST: `db`,
        PGUSER: `test`,
        PGDATABASE: `test`,
        PGPASSWORD: `test`,
        RESTIC_PASSWORD: `test`,
        RESTIC_REPOSITORY: `repo`,
        BACKUP_OK_FILE: `ok`,
        RESULT: String(result),
      }
      if (profiles !== undefined) env.COMPOSE_PROFILES = profiles
      if (store !== `unset`) env.FILES_DIR = `files`
      const run = (mode: string) =>
        new Deno.Command(`bash`, {
          args: [
            `-c`,
            backupCommands,
            `bash`,
            fromFileUrl(new URL(`infra/backup/backup.sh`, ROOT)),
            mode,
          ],
          cwd: dir,
          clearEnv: true,
          env,
        }).output()
      const incomplete = expected === `reject` || typeof result === `string`
      const success = !incomplete && result === 0
      const once = await run(`once`)
      expect(once.success).toBe(success)
      const output = new TextDecoder().decode(once.stdout)
      if (incomplete) expect(output).toMatch(/Garage.*(data|snapshot)/i)
      expect(output.includes(`Backup done.`)).toBe(success)
      const calls = await Deno.readTextFile(`${dir}/calls`)
      expect(calls.includes(`status`)).toBe(success)
      expect(calls).toContain(`--tag db`)
      const files = calls.split(`\n`).filter((call) => call.includes(`--tag files`))
      expect(files).toEqual(
        expected === `copy`
          ? [`backup --host test --tag files -- files/data files/meta/snapshots`]
          : [],
      )
      if (success) await Deno.stat(`${dir}/ok`)
      else await expect(Deno.stat(`${dir}/ok`)).rejects.toBeInstanceOf(Deno.errors.NotFound)
      const schedule = await run(`schedule`)
      expect(schedule.code).toBe(42)
      expect(new TextDecoder().decode(schedule.stdout)).toContain(`delay ${delay}\n`)
    } finally {
      await Deno.remove(dir, { recursive: true })
    }
  })
}
