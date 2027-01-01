import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { join } from "@std/path"

const SCRIPTS = [`engine-dispatcher-failed.sh`, `engine-alert.sh`, `engine-db-env.sh`]
const UNIT = `infra/systemd/issuemill-engine-dispatcher-failed.service`
const IS_ACTIVE = `systemctl --user is-active --quiet issuemill-engine-dispatcher.service`

/**
 * Fakes first on PATH. Each appends one line, its name and arguments, to `calls`; none runs the
 * real tool, and each refuses to run inside itself. `deno` fails its first FAKE_DENO_FAILS runs,
 * `curl` sends nothing and exits with FAKE_CURL_EXIT, `systemctl` says the dispatcher is active
 * when FAKE_ACTIVE is set, and `timeout` records its duration and then runs the command. `timeout`
 * may run inside itself once: the handler's limit holds engine-alert.sh's own.
 */
const GUARD = (name: string) =>
  `#!/bin/sh
[ -z "\${FAKE_${name}_DEPTH:-}" ] || exit 99
export FAKE_${name}_DEPTH=1
`
const FAKES: Record<string, string> = {
  deno: `${GUARD(`DENO`)}printf 'deno %s\\n' "$*" >>"$FAKE_CALLS"
[ "$(grep -c '^deno ' "$FAKE_CALLS")" -gt "$FAKE_DENO_FAILS" ]
`,
  curl: `${GUARD(`CURL`)}printf 'curl %s\\n' "$*" >>"$FAKE_CALLS"
cat >/dev/null
exit "$FAKE_CURL_EXIT"
`,
  sleep: `${GUARD(`SLEEP`)}printf 'sleep %s\\n' "$*" >>"$FAKE_CALLS"
`,
  systemctl: `${GUARD(`SYSTEMCTL`)}printf 'systemctl %s\\n' "$*" >>"$FAKE_CALLS"
[ -n "$FAKE_ACTIVE" ] || exit 3
`,
  timeout: `#!/bin/sh
FAKE_TIMEOUT_DEPTH=$((\${FAKE_TIMEOUT_DEPTH:-0} + 1))
[ "$FAKE_TIMEOUT_DEPTH" -le 2 ] || exit 99
export FAKE_TIMEOUT_DEPTH
[ "$1" != -k ] || shift 2
printf 'timeout %s\\n' "$1" >>"$FAKE_CALLS"
shift
exec "$@"
`,
}

interface Run {
  code: number
  stdout: string
  stderr: string
  /** Every fake's call, in order. */
  calls: string[]
  /** Each push through `deno task`, in order. */
  pushes: string[]
  /** Each push through curl, in order. */
  curls: string[]
  /** The seconds of each sleep, in order. */
  sleeps: number[]
}

const ENV = `DB_PORT=5432
ENGINE_PUSHES_LIVE=true
ENGINE_NTFY_TOPIC=a-topic
ENGINE_NTFY_URL=https://ntfy.example.invalid
`

/**
 * Runs the handler for `result` in a temporary installation, so it never reads this checkout's env
 * file. The first `fails` runs of `deno` fail; `curlDown` fails every curl.
 */
async function handle(
  result: string,
  { fails = 0, active = false, curlDown = false, env = ENV }: {
    fails?: number
    active?: boolean
    curlDown?: boolean
    env?: string
  } = {},
): Promise<Run> {
  const dir = await Deno.makeTempDir()
  try {
    const scripts = join(dir, `infra`, `scripts`)
    await Deno.mkdir(scripts, { recursive: true })
    await Deno.mkdir(join(dir, `infra`, `envs`))
    for (const name of SCRIPTS) await Deno.copyFile(`infra/scripts/${name}`, join(scripts, name))
    await Deno.writeTextFile(join(dir, `infra`, `envs`, `.env`), env)
    for (const [name, text] of Object.entries(FAKES)) {
      await Deno.writeTextFile(join(dir, name), text, { mode: 0o755 })
    }
    const log = join(dir, `calls`)
    const { code, stdout, stderr } = await new Deno.Command(`sh`, {
      args: [join(scripts, SCRIPTS[0])],
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        MONITOR_SERVICE_RESULT: result,
        FAKE_CALLS: log,
        FAKE_DENO_FAILS: String(fails),
        FAKE_CURL_EXIT: curlDown ? `22` : `0`,
        FAKE_ACTIVE: active ? `1` : ``,
      },
      clearEnv: true,
    }).output()
    // The installation's folder is cut, so a push reads the same in every run.
    const calls = (await Deno.readTextFile(log).catch(() => ``)).replaceAll(`${dir}/`, ``)
      .split(`\n`).filter(Boolean)
    return {
      code,
      stdout: new TextDecoder().decode(stdout),
      stderr: new TextDecoder().decode(stderr),
      calls,
      pushes: calls.filter((call) => call.startsWith(`deno `)),
      curls: calls.filter((call) => call.startsWith(`curl `)),
      sleeps: calls.filter((call) => call.startsWith(`sleep `)).map((call) =>
        Number(call.slice(6))
      ),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const body = (why: string) =>
  `The engine dispatcher ${why}, and no run starts. ` +
  `Read why: journalctl --user -u issuemill-engine-dispatcher -n 50 --no-pager. ` +
  `Start it again: systemctl --user reset-failed issuemill-engine-dispatcher && ` +
  `systemctl --user start issuemill-engine-dispatcher`

const push = (why: string) =>
  `deno task --config=infra/scripts/../../deno.jsonc engine:push --urgent ` +
  `--title issuemill: dispatcher stopped ${body(why)}`

const curl = (why: string) =>
  `curl -q --fail --silent --globoff --max-time 20 --output /dev/null ` +
  `--header Title: issuemill: dispatcher stopped --header Priority: urgent ` +
  `--data-raw ${body(why)} --config -`

Deno.test(`a push that goes out on the first try is sent once, with no wait`, async () => {
  const run = await handle(`exit-code`)
  expect(run.code).toBe(0)
  expect(run.pushes).toEqual([push(`stopped with the result exit-code`)])
  expect(run.curls).toEqual([])
  expect(run.sleeps).toEqual([])
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  expect(Object.keys(config.tasks)).toContain(`engine:push`)
})

Deno.test(`a push that fails twice goes out on the third try, after 60 and 120 seconds`, async () => {
  const run = await handle(`exit-code`, { fails: 2, curlDown: true })
  expect(run.code).toBe(0)
  expect(run.pushes).toHaveLength(3)
  expect(run.sleeps).toEqual([60, 120])
})

Deno.test(`a push that never goes out is tried 6 times, then the handler fails with its line`, async () => {
  const run = await handle(`exit-code`, { fails: 99, curlDown: true })
  expect(run.code).toBe(1)
  expect(run.pushes).toHaveLength(6)
  expect(run.sleeps).toEqual([60, 120, 240, 480, 900])
  expect(run.stderr).toBe(
    `engine-alert: the push did not go out: curl failed\n`.repeat(6) +
      `issuemill: the dispatcher stopped push did not go out in 6 tries\n`,
  )
})

Deno.test(`no push is retried once the dispatcher runs again`, async () => {
  const run = await handle(`exit-code`, { fails: 99, curlDown: true, active: true })
  expect(run.code).toBe(0)
  expect(run.calls).toEqual([
    `timeout 120`,
    `timeout 60`,
    push(`stopped with the result exit-code`),
    curl(`stopped with the result exit-code`),
    `sleep 60`,
    IS_ACTIVE,
  ])
  expect(run.stdout).toBe(`issuemill: the dispatcher runs again, so no push\n`)
})

Deno.test(`a stop that timed out sends no push when the dispatcher runs again 5 seconds on`, async () => {
  const run = await handle(`timeout`, { active: true })
  expect(run.code).toBe(0)
  expect(run.calls).toEqual([`sleep 5`, IS_ACTIVE])
  expect(run.stdout).toBe(
    `issuemill: the dispatcher stop timed out, but it runs again, so no push\n`,
  )
})

Deno.test(`a stop that timed out pushes and names the result when the dispatcher stays down`, async () => {
  const run = await handle(`timeout`)
  expect(run.code).toBe(0)
  expect(run.sleeps).toEqual([5])
  expect(run.pushes).toEqual([push(`stopped with the result timeout`)])
})

Deno.test(`a start limit hit says the dispatcher crash-looped`, async () => {
  const run = await handle(`start-limit-hit`)
  expect(run.pushes).toEqual([
    push(`crashed 5 times in 10 minutes, so systemd stopped restarting it`),
  ])
})

Deno.test(`any other result is named in the push`, async () => {
  const run = await handle(`signal`)
  expect(run.pushes).toEqual([push(`stopped with the result signal`)])
})

Deno.test(`a push whose deno task cannot run goes out by curl on the first try`, async () => {
  const run = await handle(`exit-code`, { fails: 99 })
  expect(run.code).toBe(0)
  expect(run.curls).toEqual([curl(`stopped with the result exit-code`)])
  expect(run.pushes).toHaveLength(1)
  expect(run.sleeps).toEqual([])
})

Deno.test(`a copy whose pushes are not live never calls curl`, async () => {
  for (const live of [`ENGINE_PUSHES_LIVE=false\n`, ``]) {
    const env = ENV.replace(`ENGINE_PUSHES_LIVE=true\n`, live)
    const run = await handle(`exit-code`, { fails: 99, env })
    expect(run.curls).toEqual([])
    expect(run.pushes).toHaveLength(6)
    expect(run.code).toBe(1)
  }
})

Deno.test(`a malformed DB_PORT in the env file still lets the push go out by curl`, async () => {
  const run = await handle(`exit-code`, { env: ENV.replace(`DB_PORT=5432`, `DB_PORT=nope`) })
  expect(run.code).toBe(0)
  expect(run.curls).toEqual([curl(`stopped with the result exit-code`)])
})

Deno.test(`the unit gives the handler time for every wait and every try`, async () => {
  const timedOut = await handle(`timeout`, { fails: 99, curlDown: true })
  const seconds = (prefix: string) =>
    timedOut.calls.filter((call) => call.startsWith(prefix))
      .reduce((sum, call) => sum + Number(call.slice(prefix.length)), 0)
  // The waits, the 5 seconds of a timed out stop included, and each try's own limit.
  // `timeout 60` runs inside `timeout 120`, so it adds nothing.
  const tries = timedOut.calls.filter((call) => call === `timeout 120`).length * 120
  const worst = seconds(`sleep `) + tries
  expect(worst).toBe(5 + 1800 + 6 * 120)
  const unit = await Deno.readTextFile(UNIT)
  const minutes = Number(unit.match(/^TimeoutStartSec=(\d+)min$/m)?.[1])
  expect(minutes * 60).toBeGreaterThanOrEqual(worst)
})
