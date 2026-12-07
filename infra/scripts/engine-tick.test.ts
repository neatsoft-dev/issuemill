/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { runCommand } from "@spy4x/platform/server/run-command"
import { PERMISSIONS, readPressure } from "./engine-tick.ts"

const PRESSURE = `some avg10=0.00 avg60=12.50 avg300=0.00 total=1\n`

/**
 * The permission flags in `command`, without its env files' flags, the inner one of the host
 * substitution's included. A `$(…)` inside a flag holds spaces, so a word runs on until the
 * substitution closes.
 */
const flagsOf = (command: string): string[] =>
  (command.replace(/--env-file=\$\(.*?\) /g, ``).match(/(?:\$\([^)]*\)|\S)+/g) ?? [])
    .filter((word) => word.startsWith(`-`))

Deno.test(`the engine:tick task may run gh, /usr/bin/cat and gitleaks and no other program, and read the accounts file the env file names`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = flagsOf(config.tasks[`engine:tick`].command)
  expect(flags).toEqual(flagsOf(PERMISSIONS.join(` `)))
  expect(flags).toContain(
    `-N=$DB_HOST:$DB_PORT,jsr.io$(deno run --no-prompt -E=ENGINE_NTFY_URL,ENGINE_WOODPECKER_URL ./infra/scripts/engine-net-hosts.ts)`,
  )
  // The accounts file comes from the env file too, so a hand run reads the one it names.
  expect(flags).toContain(
    `-R=./infra/envs/.env.accounts$(deno run --no-prompt -E=ENGINE_ACCOUNTS_FILE ./infra/scripts/engine-read-paths.ts)`,
  )
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,/usr/bin/cat,gitleaks`,
  ])
})

Deno.test(`the pressure is read by cat with fixed arguments and a deadline`, async () => {
  const calls: { argv: readonly string[]; signal?: AbortSignal }[] = []
  const run: typeof runCommand = (argv, options) => {
    calls.push({ argv, signal: options?.signal })
    return Promise.resolve({ success: true, code: 0, stdout: PRESSURE, stderr: `` })
  }
  expect(await readPressure(run)).toBe(PRESSURE)
  expect(calls.map((call) => call.argv)).toEqual([
    [`/usr/bin/cat`, `/sys/fs/cgroup/user.slice/cpu.pressure`],
  ])
  expect(calls[0].signal).toBeInstanceOf(AbortSignal)
})

Deno.test(`a cat that exits non-zero reads as unreadable, whatever it printed`, async () => {
  const run: typeof runCommand = () =>
    Promise.resolve({ success: false, code: 1, stdout: PRESSURE, stderr: `denied` })
  expect(await readPressure(run)).toBe(null)
})

Deno.test(`a cat that cannot start or throws reads as unreadable`, async () => {
  const unstarted: typeof runCommand = () =>
    Promise.resolve({ success: false, code: -1, stdout: ``, stderr: `no`, error: `no` })
  expect(await readPressure(unstarted)).toBe(null)
  expect(await readPressure(() => Promise.reject(new Error(`spawn failed`)))).toBe(null)
})
