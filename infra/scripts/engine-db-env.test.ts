import { expect } from "@std/expect"
import { join } from "@std/path"

const SCRIPT = `infra/scripts/engine-db-env.sh`

/** What the wrapped command saw, or why the wrapper refused. */
interface Outcome {
  code: number
  /** `DB_HOST DB_PORT` as the wrapped command saw them; empty when it never ran. */
  seen: string
  stderr: string
}

/**
 * Runs the wrapper from a copy in a temporary installation whose `infra/envs` holds `files`, with
 * the Compose network's `DB_HOST` and `DB_PORT` already in its environment, as a unit's would be
 * after `--env-file`. The wrapped command prints the two variables.
 */
async function wrap(files: Record<string, string>): Promise<Outcome & { dir: string }> {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.mkdir(join(dir, `infra`, `scripts`), { recursive: true })
    await Deno.mkdir(join(dir, `infra`, `envs`))
    await Deno.copyFile(SCRIPT, join(dir, SCRIPT))
    for (const [name, text] of Object.entries(files)) {
      await Deno.writeTextFile(join(dir, `infra`, `envs`, name), text)
    }
    const { code, stdout, stderr } = await new Deno.Command(`sh`, {
      args: [join(dir, SCRIPT), `sh`, `-c`, `printf '%s %s' "$DB_HOST" "$DB_PORT"`],
      env: { PATH: `/usr/bin:/bin`, DB_HOST: `db`, DB_PORT: `5432` },
      clearEnv: true,
    }).output()
    const text = new TextDecoder()
    return { code, seen: text.decode(stdout), stderr: text.decode(stderr), dir }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** The owner's installation: the Compose network in DB_HOST and DB_PORT, the host port apart. */
const COMPOSE = `DB_HOST=db\nDB_PORT=5432\nDB_PASS=do-not-print-me\n`

Deno.test(`a set DB_HOST_PORT gives the host and port the units reach Postgres at`, async () => {
  const out = await wrap({ ".env": `${COMPOSE}DB_HOST_PORT=127.0.0.1:5442\n` })
  expect(out).toMatchObject({ code: 0, seen: `127.0.0.1 5442` })
})

Deno.test(`an unset or empty DB_HOST_PORT falls back to 127.0.0.1 and DB_PORT, as Compose does`, async () => {
  expect(await wrap({ ".env": COMPOSE })).toMatchObject({ code: 0, seen: `127.0.0.1 5432` })
  expect(await wrap({ ".env": `${COMPOSE}DB_HOST_PORT=\n` }))
    .toMatchObject({ code: 0, seen: `127.0.0.1 5432` })
})

Deno.test(`a quoted DB_HOST_PORT is read without its quotes`, async () => {
  expect(await wrap({ ".env": `${COMPOSE}DB_HOST_PORT="127.0.0.1:5442"\n` }))
    .toMatchObject({ code: 0, seen: `127.0.0.1 5442` })
  expect(await wrap({ ".env": `${COMPOSE}export DB_HOST_PORT='127.0.0.1:5442'\n` }))
    .toMatchObject({ code: 0, seen: `127.0.0.1 5442` })
})

Deno.test(`a DB_HOST_PORT with another host is used as given`, async () => {
  expect(await wrap({ ".env": `${COMPOSE}DB_HOST_PORT=0.0.0.0:5442\n` }))
    .toMatchObject({ code: 0, seen: `0.0.0.0 5442` })
})

Deno.test(`a DB_HOST_PORT of a port alone means this host`, async () => {
  expect(await wrap({ ".env": `${COMPOSE}DB_HOST_PORT=5442\n` }))
    .toMatchObject({ code: 0, seen: `127.0.0.1 5442` })
})

Deno.test(`a host or port of any other shape stops the unit, naming the variable and the file`, async () => {
  for (const line of [`DB_HOST_PORT=a;b:1`, `DB_HOST_PORT=127.0.0.1:123456`, `DB_HOST_PORT=h:`]) {
    const out = await wrap({ ".env": `${COMPOSE}${line}\n` })
    expect({ line, code: out.code, seen: out.seen }).toEqual({ line, code: 1, seen: `` })
    expect(out.stderr).toContain(`DB_HOST_PORT in ${out.dir}/infra/scripts/../envs/.env`)
    expect(out.stderr).not.toContain(`do-not-print-me`)
  }
  const out = await wrap({ ".env": `DB_PORT=54x2\n` })
  expect(out).toMatchObject({ code: 1, seen: `` })
  expect(out.stderr).toContain(`DB_PORT in ${out.dir}/infra/scripts/../envs/.env`)
})

Deno.test(`without .env it reads .env.prod, as the tasks do`, async () => {
  expect(await wrap({ ".env.prod": `${COMPOSE}DB_HOST_PORT=127.0.0.1:5443\n` }))
    .toMatchObject({ code: 0, seen: `127.0.0.1 5443` })
})

Deno.test(`no env file stops the unit and says where it looked`, async () => {
  const out = await wrap({})
  expect(out).toMatchObject({ code: 1, seen: `` })
  const envs = `${out.dir}/infra/scripts/../envs`
  // The one line that says where it looked, never a later complaint about the values.
  expect(out.stderr).toBe(
    `engine-db-env: no readable env file at ${envs}/.env or ${envs}/.env.prod\n`,
  )
})
