import { TEST_INSTALL } from "../../libs/server/engine-settings/testing.ts"
import { readInstall, setInstall } from "../../libs/server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { Exec } from "../../libs/server/engine-queue/+lib.ts"
import { hostReportDeps, PERMISSIONS } from "./engine-report.ts"

Deno.test(`host report deps wire memory reads to the configured memory directory`, async () => {
  // Building the deps and reading memory never reaches Postgres.
  const untouched = new Proxy({}, {
    get: () => {
      throw new Error(`Postgres was reached`)
    },
  }) as Parameters<typeof hostReportDeps>[0]
  const calls: string[][] = []
  const exec: Exec = (argv) => {
    calls.push([...argv])
    const sub = argv[3]
    if (sub === `status`) {
      return Promise.resolve({ success: true, code: 0, stdout: ` M a.md\n`, stderr: `` })
    }
    if (sub === `rev-list`) {
      return Promise.resolve({ success: true, code: 0, stdout: `2\n`, stderr: `` })
    }
    return Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` })
  }
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })
  const base = {
    ENGINE_OWNER: `acme`,
    ENGINE_CODE_ROOT: `/home/u/sync/code`,
    ENGINE_WOODPECKER_URL: `https://ci.example.com`,
  }
  const deps = hostReportDeps(untouched, exec, env(base))
  try {
    setInstall(readInstall(env({ ...base, ENGINE_MEMORY_DIR: `/srv/notes/memory` })))
    expect(await deps.memory!()).toEqual({ dirty: 1, behind: 2 })
    expect(
      calls.every((argv) =>
        argv[0] === `git` && argv[1] === `-C` && argv[2] === `/srv/notes/memory`
      ),
    )
      .toBe(true)

    calls.length = 0
    setInstall(readInstall(env(base)))
    expect(await deps.memory!()).toEqual({ dirty: 1, behind: 2 })
    expect(
      calls.every((argv) =>
        argv[0] === `git` && argv[1] === `-C` && argv[2] === `/home/u/sync/code/memory`
      ),
    ).toBe(true)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`the daily report unit allows 15 minutes`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-report.service`)
  expect(unit).toMatch(/^TimeoutStartSec=15min$/m)
})

Deno.test(`the daily report unit names no window, so it starts where the last report ended`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-report.service`)
  expect(unit).toMatch(/^ExecStart=.* engine:report --store$/m)
})

Deno.test(`the engine:report task may run gh, gitleaks, git and the run unit's programs and no other`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:report`].command.replace(/--env-file=\$\(.*?\) /, ``).split(
    ` `,
  )
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,gitleaks,git,systemctl,systemd-run`,
  ])
})
