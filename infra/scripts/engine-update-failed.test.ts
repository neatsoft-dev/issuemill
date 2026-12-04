/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"

const SCRIPT = `infra/scripts/engine-update-failed.sh`
/** 2026-11-27 12:00 UTC, in epoch seconds. */
const T0 = Date.UTC(2026, 10, 27, 12) / 1000
const MINUTE = 60

/**
 * A fake `deno` first on PATH: it appends its arguments, one per line and then `--`, to `calls`
 * and exits with FAKE_DENO_EXIT. It never runs the real deno, and refuses to run inside itself.
 */
const FAKE_DENO = `#!/bin/sh
[ -z "\${FAKE_DENO_DEPTH:-}" ] || exit 99
export FAKE_DENO_DEPTH=1
printf '%s\\n' "$@" -- >>"$FAKE_DENO_CALLS"
exit "\${FAKE_DENO_EXIT:-0}"
`

interface Host {
  stamp: string
  /** Runs the handler in `mode` at `now`, with the push exiting `push`. */
  run(mode: string, now: number, push?: number): Promise<number>
  /** Each push's argv, in order. */
  pushes(): Promise<string[][]>
  readStamp(): Promise<string | null>
}

/** Runs `body` with the handler pointed at a temporary home, and removes it after. */
async function withHost(body: (host: Host) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    const bin = join(dir, `bin`)
    await Deno.mkdir(bin)
    await Deno.writeTextFile(join(bin, `deno`), FAKE_DENO, { mode: 0o755 })
    const calls = join(dir, `calls`)
    const stamp = join(dir, `state`, `engine-update-broken`)
    await body({
      stamp,
      async run(mode, now, push = 0) {
        const { code } = await new Deno.Command(`sh`, {
          args: [SCRIPT, mode],
          env: {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: dir,
            ENGINE_UPDATE_BROKEN: stamp,
            ENGINE_UPDATE_NOW: String(now),
            FAKE_DENO_CALLS: calls,
            FAKE_DENO_EXIT: String(push),
          },
          clearEnv: true,
          stdout: `null`,
          stderr: `null`,
        }).output()
        return code
      },
      async pushes() {
        const text = await Deno.readTextFile(calls).catch(() => ``)
        return text.split(`--\n`).filter(Boolean).map((call) => call.trimEnd().split(`\n`))
      },
      readStamp: () => Deno.readTextFile(stamp).catch(() => null),
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

/** Starts a streak at T0 and lets it fail for `minutes`. */
async function failedSince(host: Host, minutes: number, push = 0): Promise<number> {
  await Deno.mkdir(join(host.stamp, `..`), { recursive: true })
  await Deno.writeTextFile(host.stamp, `${T0}\n`)
  return host.run(`failed`, T0 + minutes * MINUTE, push)
}

Deno.test(`a first failure starts the streak at now and pushes nothing`, () =>
  withHost(async (host) => {
    expect(await host.run(`failed`, T0)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0}\n`)
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a garbage or future stamp starts the streak at now and pushes nothing`, () =>
  withHost(async (host) => {
    await Deno.mkdir(join(host.stamp, `..`), { recursive: true })
    // A huge first line with no newline: only its first 64 bytes are read.
    await Deno.writeTextFile(host.stamp, `x`.repeat(1_000_000))
    expect(await host.run(`failed`, T0)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0}\n`)
    await Deno.writeTextFile(host.stamp, `${T0 + 9 * 3600}\npushed\n`)
    expect(await host.run(`failed`, T0)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0}\n`)
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a streak of 59 minutes pushes nothing and keeps its start`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, 59)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0}\n`)
    expect(await host.pushes()).toEqual([])
  }))

Deno.test(`a streak of 60 minutes sends one urgent push and marks the stamp pushed`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, 60)).toBe(0)
    const pushes = await host.pushes()
    expect(pushes).toHaveLength(1)
    expect(pushes[0].slice(0, 6)).toEqual([
      `task`,
      `--config=infra/scripts/../../deno.jsonc`,
      `engine:push`,
      `--urgent`,
      `--title`,
      `ringmaster-next: update cannot run`,
    ])
    expect(pushes[0][6]).toContain(
      `journalctl --user -u ringmaster-next-engine-update -n 50 --no-pager`,
    )
    expect(await host.readStamp()).toBe(`${T0}\npushed\n`)
  }))

Deno.test(`a push that fails leaves the stamp unmarked and goes out on the next failure`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, 60, 1)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0}\n`)
    expect(await host.run(`failed`, T0 + 65 * MINUTE)).toBe(0)
    expect(await host.pushes()).toHaveLength(2)
    expect(await host.readStamp()).toBe(`${T0}\npushed\n`)
  }))

Deno.test(`a streak pushed already pushes nothing three hours on`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, 60)).toBe(0)
    expect(await host.run(`failed`, T0 + 180 * MINUTE)).toBe(0)
    expect(await host.pushes()).toHaveLength(1)
  }))

Deno.test(`a pass that ran deletes the stamp, and with none exits 0`, () =>
  withHost(async (host) => {
    expect(await failedSince(host, 60)).toBe(0)
    expect(await host.run(`ok`, T0)).toBe(0)
    expect(await host.readStamp()).toBe(null)
    expect(await host.run(`ok`, T0)).toBe(0)
    // The next streak starts afresh.
    expect(await host.run(`failed`, T0 + 120 * MINUTE)).toBe(0)
    expect(await host.readStamp()).toBe(`${T0 + 120 * MINUTE}\n`)
  }))

Deno.test(`a stamp it cannot write fails the handler`, () =>
  withHost(async (host) => {
    // A file where the stamp's directory should be.
    await Deno.writeTextFile(join(host.stamp, `..`), ``)
    expect(await host.run(`failed`, T0)).not.toBe(0)
  }))
