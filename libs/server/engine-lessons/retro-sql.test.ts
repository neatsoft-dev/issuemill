import { expect } from "@std/expect"
import { main, MAX_QUERY_BYTES } from "./retro-sql.ts"

const ENV: Record<string, string> = { PROJECT: `issuemill`, DB_NAME: `app` }

/** `engine:retro-sql` on `args` and `env`, over a psql that exits `code` after printing. */
async function run(args: string[], env = ENV, code = 0) {
  const ran: string[][] = []
  const printed: string[] = []
  const errors: string[] = []
  const exit = await main(args, {
    env: { get: (name) => env[name] },
    run: (argv) => {
      ran.push(argv)
      return Promise.resolve({ code, stdout: `1\n2\n`, stderr: `NOTICE: x\n` })
    },
    print: (text) => printed.push(text),
    stderr: (text) => errors.push(text),
  })
  return { exit, ran, printed, errors }
}

/** Expects `args` on `env` to be refused with exit 2, one line on stderr and nothing run. */
async function refused(args: string[], env = ENV) {
  const { exit, ran, printed, errors } = await run(args, env)
  expect({ args, exit, ran, printed }).toEqual({ args, exit: 2, ran: [], printed: [] })
  expect(errors.length).toBe(1)
  expect(errors[0]).toMatch(/^[^\n]+\n$/)
}

Deno.test(`engine:retro-sql runs one query as the read-only role, with no shell and no psqlrc`, async () => {
  const { exit, ran } = await run([`select 1`])
  expect(exit).toBe(0)
  expect(ran).toEqual([[
    `docker`,
    `exec`,
    `-e`,
    `PGOPTIONS=-c default_transaction_read_only=on`,
    `issuemill-db`,
    `psql`,
    `-X`,
    `-v`,
    `ON_ERROR_STOP=1`,
    `-U`,
    `engine_retro`,
    `-d`,
    `app`,
    `-Atc`,
    `select 1`,
  ]])
})

Deno.test(`engine:retro-sql passes psql's exit code and output through`, async () => {
  const { exit, printed, errors } = await run([`select 1`], ENV, 3)
  expect(exit).toBe(3)
  expect(printed).toEqual([`1\n2`])
  expect(errors).toEqual([`NOTICE: x\n`])
})

Deno.test(`engine:retro-sql refuses anything but exactly one argument`, async () => {
  await refused([])
  await refused([`select 1`, `select 2`])
  await refused([`select 1`, `-d`])
})

Deno.test(`engine:retro-sql refuses an empty or blank query`, async () => {
  await refused([``])
  await refused([`  \n`])
})

Deno.test(`engine:retro-sql refuses a backslash anywhere, which psql would read as a command`, async () => {
  await refused([`\\! id`])
  await refused([`select '\\x'`])
  await refused([`select 1; \\c postgres`])
})

Deno.test(`engine:retro-sql refuses a query longer than 64 KiB`, async () => {
  const query = `select 1 -- ${`x`.repeat(MAX_QUERY_BYTES)}`.slice(0, MAX_QUERY_BYTES)
  expect((await run([query])).exit).toBe(0)
  await refused([`${query}x`])
  // Counted in bytes: one character here is two.
  await refused([`${query.slice(0, -1)}é`])
})

Deno.test(`engine:retro-sql refuses a missing or unsafe PROJECT or DB_NAME`, async () => {
  for (const name of [`PROJECT`, `DB_NAME`]) {
    for (const value of [undefined, `a b`, `-option`, `$(cmd)`]) {
      const env: Record<string, string> = { ...ENV }
      if (value === undefined) delete env[name]
      else env[name] = value
      await refused([`select 1`], env)
    }
  }
})
