import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { join } from "@std/path"

const SCRIPT = `infra/scripts/engine-dispatcher-failed.sh`
const UNIT = `infra/systemd/issuemill-engine-dispatcher-failed.service`
const IS_ACTIVE = `systemctl --user is-active --quiet issuemill-engine-dispatcher.service`

/**
 * Fakes first on PATH. Each appends one line, its name and arguments, to `calls`; none runs the
 * real tool, and each refuses to run inside itself. `deno` fails its first FAKE_DENO_FAILS runs,
 * `systemctl` says the dispatcher is active when FAKE_ACTIVE is set, and `timeout` records its
 * duration and then runs the command.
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
  sleep: `${GUARD(`SLEEP`)}printf 'sleep %s\\n' "$*" >>"$FAKE_CALLS"
`,
  systemctl: `${GUARD(`SYSTEMCTL`)}printf 'systemctl %s\\n' "$*" >>"$FAKE_CALLS"
[ -n "$FAKE_ACTIVE" ] || exit 3
`,
  timeout: `${GUARD(`TIMEOUT`)}printf 'timeout %s\\n' "$1" >>"$FAKE_CALLS"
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
  /** Each push, in order. */
  pushes: string[]
  /** The seconds of each sleep, in order. */
  sleeps: number[]
}

/** Runs the handler for `result`, with the first `fails` pushes failing. */
async function handle(
  result: string,
  { fails = 0, active = false }: { fails?: number; active?: boolean } = {},
): Promise<Run> {
  const dir = await Deno.makeTempDir()
  try {
    for (const [name, text] of Object.entries(FAKES)) {
      await Deno.writeTextFile(join(dir, name), text, { mode: 0o755 })
    }
    const log = join(dir, `calls`)
    const { code, stdout, stderr } = await new Deno.Command(`sh`, {
      args: [SCRIPT],
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        MONITOR_SERVICE_RESULT: result,
        FAKE_CALLS: log,
        FAKE_DENO_FAILS: String(fails),
        FAKE_ACTIVE: active ? `1` : ``,
      },
      clearEnv: true,
    }).output()
    const calls = (await Deno.readTextFile(log).catch(() => ``)).split(`\n`).filter(Boolean)
    return {
      code,
      stdout: new TextDecoder().decode(stdout),
      stderr: new TextDecoder().decode(stderr),
      calls,
      pushes: calls.filter((call) => call.startsWith(`deno `)),
      sleeps: calls.filter((call) => call.startsWith(`sleep `)).map((call) =>
        Number(call.slice(6))
      ),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

const push = (why: string) =>
  `deno task --config=infra/scripts/../../deno.jsonc engine:push --urgent ` +
  `--title issuemill: dispatcher stopped The engine dispatcher ${why}, and no run starts. ` +
  `Read why: journalctl --user -u issuemill-engine-dispatcher -n 50 --no-pager. ` +
  `Start it again: systemctl --user reset-failed issuemill-engine-dispatcher && ` +
  `systemctl --user start issuemill-engine-dispatcher`

Deno.test(`a push that goes out on the first try is sent once, with no wait`, async () => {
  const run = await handle(`exit-code`)
  expect(run.code).toBe(0)
  expect(run.pushes).toEqual([push(`stopped with the result exit-code`)])
  expect(run.sleeps).toEqual([])
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  expect(Object.keys(config.tasks)).toContain(`engine:push`)
})

Deno.test(`a push that fails twice goes out on the third try, after 60 and 120 seconds`, async () => {
  const run = await handle(`exit-code`, { fails: 2 })
  expect(run.code).toBe(0)
  expect(run.pushes).toHaveLength(3)
  expect(run.sleeps).toEqual([60, 120])
})

Deno.test(`a push that never goes out is tried 6 times, then the handler fails with one line`, async () => {
  const run = await handle(`exit-code`, { fails: 99 })
  expect(run.code).toBe(1)
  expect(run.pushes).toHaveLength(6)
  expect(run.sleeps).toEqual([60, 120, 240, 480, 900])
  expect(run.stderr).toBe(`issuemill: the dispatcher stopped push did not go out in 6 tries\n`)
})

Deno.test(`no push is retried once the dispatcher runs again`, async () => {
  const run = await handle(`exit-code`, { fails: 99, active: true })
  expect(run.code).toBe(0)
  expect(run.calls).toEqual([
    `timeout 120`,
    push(`stopped with the result exit-code`),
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

Deno.test(`the unit gives the handler time for every wait and every try`, async () => {
  const timedOut = await handle(`timeout`, { fails: 99 })
  const seconds = (prefix: string) =>
    timedOut.calls.filter((call) => call.startsWith(prefix))
      .reduce((sum, call) => sum + Number(call.slice(prefix.length)), 0)
  // The waits, the 5 seconds of a timed out stop included, and each try's own limit.
  const worst = seconds(`sleep `) + seconds(`timeout `)
  expect(worst).toBe(5 + 1800 + 6 * 120)
  const unit = await Deno.readTextFile(UNIT)
  const minutes = Number(unit.match(/^TimeoutStartSec=(\d+)min$/m)?.[1])
  expect(minutes * 60).toBeGreaterThanOrEqual(worst)
})
