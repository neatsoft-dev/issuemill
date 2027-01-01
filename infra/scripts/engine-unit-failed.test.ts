/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { join } from "@std/path"

const SCRIPT = `engine-unit-failed.sh`
/** 2026-11-27 12:00 UTC, in epoch seconds. */
const T0 = Date.UTC(2026, 10, 27, 12) / 1000
const MINUTE = 60
const UPDATE = `issuemill-engine-update`
const DAILY = `issuemill-engine-report`
const CHAT = `issuemill-engine-chat`

/**
 * A fake engine-alert.sh beside the handler: it appends the title, the body and `--` to `calls`
 * and exits with FAKE_ALERT_EXIT. No push of any kind can leave it.
 */
const FAKE_ALERT = `#!/bin/sh
printf '%s\\n' "$1" "$2" -- >>"$FAKE_CALLS"
exit "\${FAKE_ALERT_EXIT:-0}"
`

/** A `deno` and a `curl` that only fail, so a handler that pushed on its own would be caught. */
const REFUSE = `#!/bin/sh
exit 99
`

/** A fake `systemctl`: `is-active --quiet` succeeds when FAKE_ACTIVE is set. */
const FAKE_SYSTEMCTL = `#!/bin/sh
[ -n "\${FAKE_ACTIVE:-}" ]
`

const FAKE_SLEEP = `#!/bin/sh
exit 0
`

interface Run {
  code: number
  out: string
}

interface Host {
  /** The stamp of `unit`'s failing streak. */
  stamp(unit: string): string
  /** Runs the handler for `unit` in `mode` at `now`. */
  run(mode: string, unit: string, now: number, env?: Record<string, string>): Promise<Run>
  /** Each push's title and body, in order. */
  pushes(): Promise<{ title: string; body: string }[]>
  readStamp(unit: string): Promise<string | null>
}

/** Runs `body` with a copy of the handler and a temporary home, and removes both after. */
async function withHost(body: (host: Host) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    const bin = join(dir, `bin`)
    const scripts = join(dir, `scripts`)
    await Deno.mkdir(bin)
    await Deno.mkdir(scripts)
    await Deno.copyFile(`infra/scripts/${SCRIPT}`, join(scripts, SCRIPT))
    await Deno.writeTextFile(join(scripts, `engine-alert.sh`), FAKE_ALERT)
    for (
      const [name, text] of [
        [`deno`, REFUSE],
        [`curl`, REFUSE],
        [`systemctl`, FAKE_SYSTEMCTL],
        [`sleep`, FAKE_SLEEP],
      ]
    ) await Deno.writeTextFile(join(bin, name), text, { mode: 0o755 })
    const calls = join(dir, `calls`)
    const stamp = (unit: string) => join(dir, `.local/state/issuemill/failed`, unit)
    await body({
      stamp,
      async run(mode, unit, now, env = {}) {
        const output = await new Deno.Command(`sh`, {
          args: [join(scripts, SCRIPT), mode, unit],
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: dir,
            ENGINE_FAILED_NOW: String(now),
            FAKE_CALLS: calls,
            ...env,
          },
          clearEnv: true,
          stdout: `piped`,
          stderr: `piped`,
        }).output()
        const decoder = new TextDecoder()
        return {
          code: output.code,
          out: decoder.decode(output.stdout) + decoder.decode(output.stderr),
        }
      },
      async pushes() {
        const text = await Deno.readTextFile(calls).catch(() => ``)
        return text.split(`\n--\n`).filter(Boolean).map((call) => {
          const [title, ...rest] = call.split(`\n`)
          return { title, body: rest.join(`\n`) }
        })
      },
      readStamp: (unit) => Deno.readTextFile(stamp(unit)).catch(() => null),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Fails `unit` at T0, then again `minutes` later. */
async function failedSince(
  host: Host,
  unit: string,
  minutes: number,
  env?: Record<string, string>,
): Promise<number> {
  await host.run(`failed`, unit, T0)
  return (await host.run(`failed`, unit, T0 + minutes * MINUTE, env)).code
}

Deno.test(`each frequent job pushes nothing on its first failure and starts the streak`, () =>
  withHost(async (host) => {
    for (
      const unit of [`update`, `mirror`, `import`, `retro`].map((n) => `issuemill-engine-${n}`)
    ) {
      expect((await host.run(`failed`, unit, T0)).code).toBe(0)
      expect(await host.readStamp(unit)).toBe(`${T0}\n`)
    }
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a frequent job's streak of 59 minutes pushes nothing and keeps its start`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, UPDATE, 59)).toBe(0)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\n`)
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`the update's streak of 60 minutes sends one push that says main is not deployed`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, UPDATE, 60, { MONITOR_SERVICE_RESULT: `exit-code` })).toBe(0)
    const pushes = await host.pushes()
    expect(pushes).toHaveLength(1)
    expect(pushes[0].title).toBe(`issuemill: update failed`)
    expect(pushes[0].body).toContain(`failed every pass for an hour`)
    expect(pushes[0].body).toContain(`main is not deployed`)
    expect(pushes[0].body).toContain(`exit-code`)
    expect(pushes[0].body).toContain(`journalctl --user -u ${UPDATE} -n 50 --no-pager`)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\npushed\n`)
  }))

Deno.test(`a push that fails leaves the stamp unmarked and goes out on the next failure`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, UPDATE, 60, { FAKE_ALERT_EXIT: `1` })).toBe(0)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\n`)
    await host.run(`failed`, UPDATE, T0 + 65 * MINUTE)
    expect(await host.pushes()).toHaveLength(2)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\npushed\n`)
  }))

Deno.test(`a streak pushed already pushes nothing three hours on`, () =>
  withHost(async (host) => {
    await failedSince(host, UPDATE, 60)
    await host.run(`failed`, UPDATE, T0 + 180 * MINUTE)
    expect(await host.pushes()).toHaveLength(1)
  }))

Deno.test(`a daily job pushes on its first failure, once per streak, and again after a run that passed`, () =>
  withHost(async (host) => {
    await host.run(`failed`, DAILY, T0, { MONITOR_SERVICE_RESULT: `timeout` })
    await host.run(`failed`, DAILY, T0 + 24 * 60 * MINUTE)
    const pushes = await host.pushes()
    expect(pushes).toHaveLength(1)
    expect(pushes[0].title).toBe(`issuemill: report failed`)
    expect(pushes[0].body).toContain(`timeout`)
    expect(pushes[0].body).toContain(`journalctl --user -u ${DAILY} -n 50 --no-pager`)
    expect((await host.run(`ok`, DAILY, T0)).code).toBe(0)
    expect(await host.readStamp(DAILY)).toBe(null)
    await host.run(`failed`, DAILY, T0 + 48 * 60 * MINUTE)
    expect(await host.pushes()).toHaveLength(2)
  }))

Deno.test(`a pass that ran ends its own unit's streak and no other's, and with none exits 0`, () =>
  withHost(async (host) => {
    await host.run(`failed`, UPDATE, T0)
    await host.run(`failed`, DAILY, T0)
    expect((await host.run(`ok`, DAILY, T0)).code).toBe(0)
    expect((await host.run(`ok`, DAILY, T0)).code).toBe(0)
    expect(await host.readStamp(DAILY)).toBe(null)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\n`)
  }))

Deno.test(`the chat starter pushes each time it gives up, with the command that starts it`, () =>
  withHost(async (host) => {
    const env = { MONITOR_SERVICE_RESULT: `start-limit-hit` }
    await host.run(`failed`, CHAT, T0, env)
    await host.run(`failed`, CHAT, T0 + MINUTE, env)
    const pushes = await host.pushes()
    expect(pushes).toHaveLength(2)
    expect(pushes[0].title).toBe(`issuemill: chat failed`)
    expect(pushes[0].body).toContain(`start-limit-hit`)
    expect(pushes[0].body).toContain(
      `systemctl --user reset-failed ${CHAT} && systemctl --user start ${CHAT}`,
    )
    expect(await host.readStamp(CHAT)).toBe(null)
  }))

Deno.test(`a chat starter stop that timed out sends no push when it runs again`, () =>
  withHost(async (host) => {
    const env = { MONITOR_SERVICE_RESULT: `timeout`, FAKE_ACTIVE: `1` }
    const { code, out } = await host.run(`failed`, CHAT, T0, env)
    expect(code).toBe(0)
    expect(out).toContain(`it runs again, so no push`)
    expect(await host.pushes()).toEqual([])
    await host.run(`failed`, CHAT, T0, { MONITOR_SERVICE_RESULT: `timeout` })
    expect(await host.pushes()).toHaveLength(1)
  }))

Deno.test(`a unit name outside letters, digits, dashes and underscores is refused`, () =>
  withHost(async (host) => {
    for (const unit of [``, `../x`, `a/b`, `a b`, `x.service`]) {
      expect({ unit, code: (await host.run(`failed`, unit, T0)).code }).toEqual({ unit, code: 2 })
      expect({ unit, code: (await host.run(`ok`, unit, T0)).code }).toEqual({ unit, code: 2 })
    }
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a garbage, huge or future stamp starts the streak at now and pushes nothing`, () =>
  withHost(async (host) => {
    const stamp = host.stamp(UPDATE)
    await Deno.mkdir(join(stamp, `..`), { recursive: true })
    // A huge first line with no newline: only its first 64 bytes are read.
    await Deno.writeTextFile(stamp, `x`.repeat(1_000_000))
    expect((await host.run(`failed`, UPDATE, T0)).code).toBe(0)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\n`)
    await Deno.writeTextFile(stamp, `${T0 + 9 * 3600}\npushed\n`)
    expect((await host.run(`failed`, UPDATE, T0)).code).toBe(0)
    expect(await host.readStamp(UPDATE)).toBe(`${T0}\n`)
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a stamp it cannot write fails the handler`, () =>
  withHost(async (host) => {
    // A file where the stamps' directory should be.
    const folder = join(host.stamp(UPDATE), `..`)
    await Deno.mkdir(join(folder, `..`), { recursive: true })
    await Deno.writeTextFile(folder, ``)
    expect((await host.run(`failed`, UPDATE, T0)).code).not.toBe(0)
  }))
