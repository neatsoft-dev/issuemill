import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import {
  execLine,
  parseShow,
  STOP_TIMEOUT_SEC,
  systemdRunner,
  unitCommand,
} from "./systemd-runner.ts"
import { GH_TIMEOUT_MS } from "@server/engine-queue/+lib.ts"
import { DOCKER_TIMEOUT_MS, LEFTOVERS_MS, RESCUE_PUSH_MS } from "./run.ts"
import type { UnitSpec } from "./runner.ts"
import { fakeSpawner } from "./testing/fake-spawner.ts"
import { RUN } from "./testing/sample.ts"

const SPEC: UnitSpec = {
  id: RUN.id,
  deadlineSec: 5,
  cwd: `/work/a b`,
  env: { PATH: `/bin`, HOME: `/home/me`, ENGINE_RUN_ID: RUN.id },
  main: [`/bin/deno`, `run`, `/repo/engine-run.ts`, `supervise`, RUN.id],
  stopPost: [`/bin/deno`, `run`, `/repo/engine-run.ts`, `finish`, RUN.id],
}

const props = (argv: string[]) => argv.flatMap((word, i) => argv[i - 1] === `-p` ? [word] : [])

Deno.test(`issuemill-run-<id> joins the shared agent slice`, () => {
  const argv = unitCommand(SPEC)
  expect(argv.slice(0, 4)).toEqual([
    `systemd-run`,
    `--user`,
    `--unit=issuemill-run-${RUN.id}.service`,
    `--slice=app-issuemill.slice`,
  ])
  expect(argv.join(` `)).not.toContain(`agent-run-`)
})

Deno.test(`the unit has the deadline and the stop timeout, kills its whole tree and is collected`, () => {
  const argv = unitCommand(SPEC)
  expect(argv).toContain(`--collect`)
  expect(argv).toContain(`--expand-environment=no`)
  expect(props(argv)).toEqual([
    `RuntimeMaxSec=86405`,
    `TimeoutStopSec=870`,
    `KillMode=control-group`,
    `TasksMax=4000`,
    `MemoryMax=8G`,
    `ExecStopPost="/bin/deno" "run" "/repo/engine-run.ts" "finish" "${RUN.id}"`,
  ])
})

Deno.test(`the stop limit outlasts the pushes of a run with no answer, one gh read and the docker cleanup`, () => {
  // Two docker calls for the containers, then LEFTOVERS_MS and one call begun just before it ends.
  expect(STOP_TIMEOUT_SEC * 1000).toBeGreaterThan(
    RESCUE_PUSH_MS + GH_TIMEOUT_MS + 3 * DOCKER_TIMEOUT_MS + LEFTOVERS_MS,
  )
})

Deno.test(`the main process starts from an empty environment plus the given variables`, () => {
  const argv = unitCommand(SPEC)
  const env = argv.indexOf(`/usr/bin/env`)
  expect(argv.slice(env)).toEqual([
    `/usr/bin/env`,
    `-i`,
    `--chdir=/work/a b`,
    `PATH=/bin`,
    `HOME=/home/me`,
    `ENGINE_RUN_ID=${RUN.id}`,
    ...SPEC.main,
  ])
  expect(argv.filter((word) => word.startsWith(`--setenv=`))).toEqual([
    `--setenv=PATH=/bin`,
    `--setenv=HOME=/home/me`,
    `--setenv=ENGINE_RUN_ID=${RUN.id}`,
  ])
})

Deno.test(`only the main process needs the working folder, so finish runs once it is gone`, () => {
  const argv = unitCommand(SPEC)
  const main = argv.indexOf(`/usr/bin/env`)
  expect(argv.slice(0, main).filter((word) => word.includes(SPEC.cwd))).toEqual([])
  expect(argv.slice(main)).toContain(`--chdir=${SPEC.cwd}`)
})

Deno.test(`a value systemd would rewrite is refused, not escaped`, () => {
  for (const cwd of [`/a%h`, `/a$HOME`, `/a"b`, `/a\\b`, `/a\nb`]) {
    expect(() => unitCommand({ ...SPEC, cwd })).toThrow(`systemd would rewrite`)
  }
  expect(() => unitCommand({ ...SPEC, env: { PATH: `/bin:$X` } })).toThrow(`PATH`)
  expect(() => execLine([`a`, `b;c "d"`])).toThrow()
  expect(execLine([`/a b`, `c`])).toBe(`"/a b" "c"`)
})

Deno.test(`start runs systemd-run and answers its error when it fails`, async () => {
  const ok = fakeSpawner()
  expect(await systemdRunner(ok.spawn).start(SPEC)).toEqual({ success: true })
  expect(ok.calls).toEqual([unitCommand(SPEC)])
  const refused = fakeSpawner(() => ({ code: 1, stderr: `Failed to start transient unit\n` }))
  expect(await systemdRunner(refused.spawn).start(SPEC)).toEqual({
    success: false,
    error: `Failed to start transient unit`,
  })
  const bad = fakeSpawner()
  expect((await systemdRunner(bad.spawn).start({ ...SPEC, cwd: `/%t` })).success).toBe(false)
  expect(bad.calls).toEqual([])
})

Deno.test(`stop waits for the unit unless asked not to`, async () => {
  const fake = fakeSpawner()
  const runner = systemdRunner(fake.spawn)
  await runner.stop(RUN.id, { wait: true })
  await runner.stop(RUN.id, { wait: false })
  const unit = `issuemill-run-${RUN.id}.service`
  expect(fake.calls).toEqual([
    [`systemctl`, `--user`, `stop`, unit],
    [`systemctl`, `--user`, `--no-block`, `stop`, unit],
  ])
})

const show = (active: string, result = `success`, load = `loaded`) =>
  `LoadState=${load}\nActiveState=${active}\nResult=${result}\n`

Deno.test(`status reads systemctl show: alive while active, gone once collected`, async () => {
  expect(parseShow(show(`active`))).toEqual({ alive: true, result: `success` })
  expect(parseShow(show(`deactivating`, `timeout`))).toEqual({ alive: true, result: `timeout` })
  expect(parseShow(show(`failed`, `timeout`))).toEqual({ alive: false, result: `timeout` })
  expect(parseShow(show(`inactive`, `success`, `not-found`))).toEqual({
    alive: false,
    result: `success`,
  })
  const fake = fakeSpawner(() => ({ stdout: show(`active`) }))
  expect(await systemdRunner(fake.spawn).status(RUN.id)).toEqual({ alive: true, result: `success` })
  expect(fake.calls[0].slice(0, 4)).toEqual([
    `systemctl`,
    `--user`,
    `show`,
    `issuemill-run-${RUN.id}.service`,
  ])
})

Deno.test(`status is unknown when systemctl fails or prints something else`, async () => {
  expect(parseShow(``)).toBeNull()
  expect(parseShow(`LoadState=loaded\nActiveState=Active State!\nResult=success`)).toBeNull()
  expect(parseShow(`LoadState=loaded\nActiveState=active`)).toBeNull()
  expect(parseShow(show(`active`, `x`.repeat(33)))).toBeNull()
  const down = fakeSpawner(() => ({ code: 1, stderr: `Failed to connect to bus` }))
  expect(await systemdRunner(down.spawn).status(RUN.id)).toBeNull()
  const failed = fakeSpawner(() => ({ code: 1, stdout: show(`active`) }))
  expect(await systemdRunner(failed.spawn).status(RUN.id)).toBeNull()
})
