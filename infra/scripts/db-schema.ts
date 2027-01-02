/**
 * `deno task db:schema [name]`: prints the database schema as text. Without a name it prints the
 * index; with one, the table, view or function of that name.
 *
 * - By default it reads the branch `db-schema`, which `.github/workflows/db-schema.yml` publishes
 *   after each merge that adds a migration, so it needs no database.
 * - `--live` renders the database the `DB_*` variables name. Without `DB_HOST` it starts a
 *   throwaway Postgres, with Docker or what `CONTAINER_PROVIDER` names, and migrates that.
 * - `--live --out=<folder>` writes every file instead of printing: what the workflow publishes.
 *
 * It warns on stderr about each local migration the printed schema does not include.
 *
 * @module
 */
import { dirname } from "@std/path"
import {
  checksumOf,
  discoverMigrations,
  fileMigrationReader,
  parseMigrationName,
  type Sql,
} from "@spy4x/server/db"
import {
  type EnvReader,
  exitProcess,
  processArgs,
  processEnv,
  runCommand,
  type RunCommandOptions,
  runtimeFileSystem,
} from "@spy4x/platform/server"
import { randomBase64Url } from "@spy4x/platform/tokens"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { createHostSql } from "../../libs/server/db/host-sql.ts"

const USAGE = `Usage: deno task db:schema [--live [--out=<folder>]] [table, view or function]`
const BRANCH = `db-schema`
const REF = `refs/remotes/origin/${BRANCH}`
const FOLDER = `./libs/server/db/migrations`
const INDEX = `INDEX.md`
/** One line per applied migration, in order: its SHA-256 and its name, as `migrations` holds them. */
const MIGRATIONS = `migrations.txt`

/**
 * The file of `@spy4x/server` 1.181.0 that holds `renderPostgresSchema`, which the version this
 * repository pins lacks. A `jsr:` import of it would load a second, newer `@spy4x/platform` in the
 * apps, and Deno refuses to type-check a static import by URL. Import it from `@spy4x/server/db`
 * once that pin is 1.179.1 or newer (spy4x/issuemill#3053).
 */
const RENDERER = `https://jsr.io/@spy4x/server/1.181.0/db/postgres-schema/render-postgres-schema.ts`
interface Renderer {
  renderPostgresSchema(sql: Sql, schema: string): Promise<Map<string, string>>
}

/** A rendered schema: the paths it has, and the text of one. */
interface Schema {
  paths: string[]
  read(path: string): Promise<string>
}

/** Runs `command` and answers what it printed; throws with its error output when it fails. */
async function run(
  command: string[],
  seconds: number,
  options: RunCommandOptions = {},
): Promise<string> {
  const result = await runCommand(command, {
    ...options,
    signal: AbortSignal.timeout(seconds * 1000),
  })
  if (!result.success) {
    const why = result.signal ? `stopped after ${seconds} s` : result.stderr.trim()
    throw new Error(`${command.slice(0, 2).join(` `)} failed: ${why}`)
  }
  return result.stdout
}

/** The schema on the published branch, fetched first; the last fetched one when that fails. */
async function published(): Promise<Schema> {
  const env = { GIT_TERMINAL_PROMPT: `0` }
  const refspec = `+refs/heads/${BRANCH}:${REF}`
  const fetched = await run([`git`, `fetch`, `--quiet`, `origin`, refspec], 60, { env })
    .then(() => null, (error: Error) => error.message)
  const list = await run([`git`, `ls-tree`, `-r`, `--name-only`, REF], 30).catch(() => {
    throw new Error(`No published schema (${fetched}). Use --live to render one.`)
  })
  if (fetched) console.error(`⚠️ Showing the last fetched schema: ${fetched}`)
  return {
    paths: list.trim().split(`\n`),
    read: (path) => run([`git`, `show`, `${REF}:${path}`], 30),
  }
}

/** Renders the migrated database `env` names, with the files that say what it was built from. */
async function render(env: EnvReader): Promise<Map<string, string>> {
  const sql = createHostSql(env)
  if (!sql) throw new Error(`Missing environment variable: DB_HOST`)
  try {
    const applied = await sql<{ name: string; checksum: string | null }[]>`
      SELECT name, checksum FROM migrations`
    if (!applied.length) throw new Error(`This database has no migrations: run db:migrate first.`)
    // In the order the runner applies the files, whatever order this database got them in.
    const files = await discoverMigrations({ folder: FOLDER })
    const order = new Map(files.map((file, index) => [parseMigrationName(file), index]))
    const place = ({ name }: { name: string }) => order.get(name) ?? order.size
    applied.sort((a, b) => place(a) - place(b) || (a.name < b.name ? -1 : 1))
    const list = applied.map(({ name, checksum }) => `${checksum ?? `unknown`} ${name}\n`).join(``)
    const { renderPostgresSchema }: Renderer = await import(RENDERER)
    const schema = await renderPostgresSchema(sql, `public`)
    const about = [
      `Generated from the migrations by \`deno task db:schema\`. Do not edit.`,
      ``,
      `- Last migration: ${applied[applied.length - 1].name}`,
      `- SHA-256 of ${MIGRATIONS}, which holds the SHA-256 of each migration: ${await checksumOf(
        list,
      )}`,
    ].join(`\n`)
    schema.set(INDEX, `${about}\n\n${schema.get(INDEX)}`)
    return schema.set(MIGRATIONS, list)
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/** Renders a throwaway Postgres, of the image CI uses, with every local migration applied. */
async function renderThrowaway(): Promise<Map<string, string>> {
  const engine = processEnv.get(`CONTAINER_PROVIDER`) || `docker`
  const ci = await runtimeFileSystem.readText(`.woodpecker/ci.yml`)
  const image = ci?.match(/^ *image: (postgres:\S+)$/m)?.[1]
  if (!image) throw new Error(`.woodpecker/ci.yml names no Postgres image`)
  const name = `db-schema-${uuidV7()}`
  const password = randomBase64Url(24)
  try {
    // `timeout` ends the container even when this process is killed before it can.
    // deno-fmt-ignore
    await run([
      engine, `run`, `--detach`, `--rm`, `--name`, name, `--pids-limit=500`, `--memory=2g`,
      `--tmpfs`, `/var/lib/postgresql:size=1g`, `-e`, `POSTGRES_PASSWORD`,
      `-p`, `127.0.0.1::5432`, `docker.io/library/${image}`,
      `timeout`, `600`, `docker-entrypoint.sh`, `postgres`, `-c`, `fsync=off`,
      `-c`, `max_wal_size=256MB`,
    ], 300, { env: { POSTGRES_PASSWORD: password } })
    // Over TCP: the image answers on the socket while it still initialises (docs/handoff.md).
    const ready = `until pg_isready -q -h 127.0.0.1 -U postgres; do sleep 0.5; done`
    await run([engine, `exec`, name, `timeout`, `90`, `sh`, `-c`, ready], 100)
    const port = (await run([engine, `port`, name, `5432/tcp`], 30)).split(`\n`)[0].split(`:`).pop()
    const env: Record<string, string> = {
      DB_HOST: `127.0.0.1`,
      DB_PORT: `${port}`,
      DB_USER: `postgres`,
      DB_PASS: password,
      DB_NAME: `postgres`,
    }
    await run([`deno`, `task`, `db:migrate`], 300, { env })
    return await render({ get: (key) => env[key] })
  } finally {
    await runCommand([engine, `kill`, name], { signal: AbortSignal.timeout(60_000) })
  }
}

/** Warns about each local migration that `list`, a {@link MIGRATIONS} text, lacks or differs from. */
async function warnMissing(list: string): Promise<void> {
  const included = new Map(
    list.trim().split(`\n`).map((line) => {
      const [checksum, name] = line.split(` `)
      return [name, checksum]
    }),
  )
  for (const file of await discoverMigrations({ folder: FOLDER })) {
    const checksum = included.get(parseMigrationName(file))
    if (!checksum) console.error(`⚠️ Not in this schema yet: ${file}`)
    else if (
      checksum !== `unknown` &&
      checksum !== await checksumOf(await fileMigrationReader.readText(FOLDER, file))
    ) console.error(`⚠️ This schema has another version of: ${file}`)
  }
}

async function main(args: string[]): Promise<void> {
  const live = args.includes(`--live`)
  const out = args.find((arg) => arg.startsWith(`--out=`))?.slice(`--out=`.length)
  const rest = args.filter((arg) => arg !== `--live` && !arg.startsWith(`--out=`))
  const [name] = rest
  if (rest.length > 1 || name?.startsWith(`-`) || out === `` || (out && (!live || name))) {
    throw new Error(USAGE)
  }

  let schema: Schema
  if (live) {
    const files = await (processEnv.get(`DB_HOST`) ? render(processEnv) : renderThrowaway())
    if (out) {
      for (const [path, text] of files) {
        await runtimeFileSystem.mkdirp(dirname(`${out}/${path}`))
        await runtimeFileSystem.writeText(`${out}/${path}`, text)
      }
      return
    }
    schema = { paths: [...files.keys()], read: (path) => Promise.resolve(files.get(path)!) }
  } else schema = await published()

  await warnMissing(await schema.read(MIGRATIONS))
  const paths = name ? schema.paths.filter((path) => path.endsWith(`/${name}.sql`)) : [INDEX]
  if (!paths.length) {
    throw new Error(`The schema has no ${name}. Run it without a name to list what it has.`)
  }
  const texts = await Promise.all(paths.map((path) => schema.read(path)))
  console.log(texts.join(`\n`).trimEnd())
}

if (import.meta.main) {
  try {
    await main(processArgs())
  } catch (error) {
    console.error(`❌ ${(error as Error).message}`)
    exitProcess(1)
  }
}
