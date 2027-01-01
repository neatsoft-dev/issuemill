/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"

const SCRIPTS = [`engine-alert.sh`, `engine-db-env.sh`]

/**
 * A fake `deno` first on PATH: it appends its arguments and `--` to FAKE_DENO_CALLS and exits
 * with FAKE_DENO_EXIT. It never runs the real deno, and refuses to run inside itself.
 */
const FAKE_DENO = `#!/bin/sh
[ -z "\${FAKE_DENO_DEPTH:-}" ] || exit 99
export FAKE_DENO_DEPTH=1
printf '%s\\n' "$@" -- >>"$FAKE_DENO_CALLS"
exit "\${FAKE_DENO_EXIT:-0}"
`

/**
 * A fake `curl` first on PATH: it appends its arguments and `--` to FAKE_CURL_ARGV, its stdin to
 * FAKE_CURL_STDIN, and exits with FAKE_CURL_EXIT. It never sends anything.
 */
const FAKE_CURL = `#!/bin/sh
printf '%s\\n' "$@" -- >>"$FAKE_CURL_ARGV"
cat >>"$FAKE_CURL_STDIN"
exit "\${FAKE_CURL_EXIT:-0}"
`

const TOPIC = `topic-s3cret`
const HOST = `ntfy-s3cret.example.com`
const TOKEN = `tk_s3cret`
const OWN_HOST = `own-s3cret.example.org`
const OWN_TOKEN = `tk_own-s3cret`
const SECRETS = [TOPIC, HOST, TOKEN, OWN_HOST, OWN_TOKEN, `s3cret`]

const ENV = `DB_PORT=5432
ENGINE_PUSHES_LIVE=true
ENGINE_NTFY_TOPIC=${TOPIC}
`
const ACCOUNTS = `NTFY_URL=https://${HOST}
NTFY_TOPIC=owner-topic
NTFY_TOKEN=${TOKEN}
`

interface Install {
  env?: string | null
  accounts?: string | null
  /** The env file's name in infra/envs. */
  envName?: string
  deno?: number
  curl?: number
}

interface Result {
  code: number
  stderr: string
  /** Everything the script and its children printed. */
  output: string
  deno: string[]
  curl: string[]
  /** What curl read from stdin: its config. */
  config: string
}

/** Runs engine-alert.sh in a temporary installation whose push tools are fakes. */
async function alert(install: Install = {}, args = [`a title`, `a body`]): Promise<Result> {
  const { env = ENV, accounts = ACCOUNTS, envName = `.env`, deno = 1, curl = 0 } = install
  const dir = await Deno.makeTempDir()
  try {
    const bin = join(dir, `bin`)
    const scripts = join(dir, `infra/scripts`)
    const envs = join(dir, `infra/envs`)
    for (const folder of [bin, scripts, envs]) await Deno.mkdir(folder, { recursive: true })
    for (const name of SCRIPTS) {
      await Deno.copyFile(`infra/scripts/${name}`, join(scripts, name))
    }
    await Deno.writeTextFile(join(bin, `deno`), FAKE_DENO, { mode: 0o755 })
    await Deno.writeTextFile(join(bin, `curl`), FAKE_CURL, { mode: 0o755 })
    if (env !== null) await Deno.writeTextFile(join(envs, envName), env)
    if (accounts !== null) await Deno.writeTextFile(join(envs, `.env.accounts`), accounts)
    const denoCalls = join(dir, `deno-calls`)
    const curlArgv = join(dir, `curl-argv`)
    const curlStdin = join(dir, `curl-stdin`)
    const output = await new Deno.Command(`sh`, {
      args: [join(scripts, `engine-alert.sh`), ...args],
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: dir,
        FAKE_DENO_CALLS: denoCalls,
        FAKE_DENO_EXIT: String(deno),
        FAKE_CURL_ARGV: curlArgv,
        FAKE_CURL_STDIN: curlStdin,
        FAKE_CURL_EXIT: String(curl),
      },
      clearEnv: true,
      stdout: `piped`,
      stderr: `piped`,
    }).output()
    const lines = async (path: string) =>
      (await Deno.readTextFile(path).catch(() => ``)).split(`\n`).filter(Boolean)
    const decoder = new TextDecoder()
    const stderr = decoder.decode(output.stderr)
    return {
      code: output.code,
      stderr,
      output: decoder.decode(output.stdout) + stderr,
      deno: await lines(denoCalls),
      curl: await lines(curlArgv),
      config: await Deno.readTextFile(curlStdin).catch(() => ``),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** The fallback sent nothing, said why in one line, and printed no value. */
function expectRefused(result: Result, reason: string): void {
  expect(result.code).toBe(1)
  expect(result.curl).toEqual([])
  // The first attempt may print its own lines; the fallback adds exactly one.
  const own = result.stderr.split(`\n`).filter((line) => line.startsWith(`engine-alert:`))
  expect(own).toHaveLength(1)
  expect(own[0]).toContain(reason === `no readable env file` ? `no readable env file in` : reason)
  for (const secret of SECRETS) expect(result.output).not.toContain(secret)
}

Deno.test(`a push engine:push sent needs no curl`, async () => {
  const result = await alert({ deno: 0 })
  expect(result.code).toBe(0)
  expect(result.deno.slice(0, 1)).toEqual([`task`])
  expect(result.deno[1]).toMatch(/^--config=.*infra\/scripts\/\.\.\/\.\.\/deno\.jsonc$/)
  expect(result.deno.slice(2)).toEqual([
    `engine:push`,
    `--urgent`,
    `--title`,
    `a title`,
    `a body`,
    `--`,
  ])
  expect(result.curl).toEqual([])
})

Deno.test(`a failed engine:push goes out through curl, with every secret on stdin only`, async () => {
  const result = await alert()
  expect(result.code).toBe(0)
  expect(result.curl).toEqual([
    `-q`,
    `--fail`,
    `--silent`,
    `--globoff`,
    `--max-time`,
    `20`,
    `--output`,
    `/dev/null`,
    `--header`,
    `Title: a title`,
    `--header`,
    `Priority: urgent`,
    `--data-raw`,
    `a body`,
    `--config`,
    `-`,
    `--`,
  ])
  expect(result.config).toBe(
    `url = "https://${HOST}/${TOPIC}"\nheader = "Authorization: Bearer ${TOKEN}"\n`,
  )
  for (const secret of SECRETS) expect(result.output).not.toContain(secret)
})

Deno.test(`a set ENGINE_NTFY_URL and its token win over the accounts file, which is not needed`, async () => {
  const env = `${ENV}ENGINE_NTFY_URL=https://${OWN_HOST}/\nENGINE_NTFY_TOKEN=${OWN_TOKEN}\n`
  const result = await alert({ env, accounts: null })
  expect(result.code).toBe(0)
  expect(result.config).toBe(
    `url = "https://${OWN_HOST}/${TOPIC}"\nheader = "Authorization: Bearer ${OWN_TOKEN}"\n`,
  )
})

Deno.test(`quoted and exported values in .env.prod are read, and no token sends no header`, async () => {
  const result = await alert({
    env: `export ENGINE_PUSHES_LIVE="true"\nENGINE_NTFY_TOPIC='${TOPIC}'\r\nDB_PORT=5432\n`,
    envName: `.env.prod`,
    accounts: `NTFY_URL="http://${HOST}"\nNTFY_TOPIC=owner-topic\n`,
  })
  expect(result.code).toBe(0)
  expect(result.config).toBe(`url = "http://${HOST}/${TOPIC}"\n`)
})

Deno.test(`ENGINE_ACCOUNTS_FILE names the accounts file, relative to the installation`, async () => {
  const result = await alert({
    env: `${ENV}ENGINE_ACCOUNTS_FILE=infra/envs/.env.prod\n`,
    envName: `.env`,
    accounts: null,
  })
  expectRefused(result, `the accounts file cannot be read`)
})

Deno.test(`nothing is sent unless ENGINE_PUSHES_LIVE is exactly true`, async () => {
  for (const live of [``, `ENGINE_PUSHES_LIVE=false`, `ENGINE_PUSHES_LIVE=TRUE`]) {
    const env = `DB_PORT=5432\nENGINE_NTFY_TOPIC=${TOPIC}\n${live}\n`
    expectRefused(await alert({ env }), `ENGINE_PUSHES_LIVE is not true`)
  }
})

Deno.test(`a missing or invalid setting is refused by name, never by value`, async () => {
  const cases: [string, Install][] = [
    [`ENGINE_NTFY_TOPIC`, { env: `DB_PORT=5432\nENGINE_PUSHES_LIVE=true\n` }],
    [`ENGINE_NTFY_TOPIC`, { env: `${ENV}ENGINE_NTFY_TOPIC=s3cret/s3cret\n` }],
    [`ENGINE_NTFY_TOPIC`, { env: `${ENV}ENGINE_NTFY_TOPIC=s3cret${`x`.repeat(60)}\n` }],
    [`ENGINE_NTFY_URL`, { env: `${ENV}ENGINE_NTFY_URL=ftp://${OWN_HOST}\n` }],
    [`ENGINE_NTFY_URL`, { env: `${ENV}ENGINE_NTFY_URL=https://s3cret x\n` }],
    [`NTFY_URL`, { accounts: `NTFY_TOKEN=${TOKEN}\n` }],
    [`NTFY_TOKEN`, { accounts: `NTFY_URL=https://${HOST}\nNTFY_TOKEN=s3cret s3cret\n` }],
    [`NTFY_TOKEN`, { accounts: `NTFY_URL=https://${HOST}\nNTFY_TOKEN=s3cret"x\n` }],
    [`NTFY_TOKEN`, { accounts: `NTFY_URL=https://${HOST}\nNTFY_TOKEN=s3cret\\x\n` }],
    [`the accounts file cannot be read`, { accounts: null }],
    [`no readable env file`, { env: null }],
  ]
  for (const [reason, install] of cases) expectRefused(await alert(install), reason)
})

Deno.test(`a curl that fails exits 1 with one line that names no value`, async () => {
  const result = await alert({ curl: 22 })
  expect(result.code).toBe(1)
  expect(result.stderr).toBe(`engine-alert: the push did not go out: curl failed\n`)
})

Deno.test(`a malformed DB_HOST_PORT stops engine:push, and the fallback still goes out`, async () => {
  const result = await alert({ env: `${ENV}DB_HOST_PORT=not a port\n`, deno: 0 })
  expect(result.code).toBe(0)
  expect(result.deno).toEqual([])
  expect(result.curl).not.toEqual([])
})
