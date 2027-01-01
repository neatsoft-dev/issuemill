import { TEST_INSTALL } from "../../libs/server/engine-settings/testing.ts"
import { readInstall, setInstall } from "../../libs/server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { Exec } from "../../libs/server/engine-queue/+lib.ts"
import { hostReportDeps, PERMISSIONS } from "./engine-report.ts"
import { NOTHING_DEPLOYED, SkipReason } from "./engine-update.ts"

const untouched = new Proxy({}, {
  get: () => {
    throw new Error(`Postgres was reached`)
  },
}) as Parameters<typeof hostReportDeps>[0]

for (
  const [scenario, reason, manual, automatic] of [
    [`before the first update`, `rollback`, `rollback`, false],
    [`with an empty file`, ``, ``, false],
    [`with only whitespace`, `  \n`, ``, false],
    [`with an unreadable file`, null, null, false],
    [`until release restores the automatic warning`, `maintenance`, `maintenance`, true],
  ] as const
) {
  Deno.test(`daily report shows a manual update hold ${scenario}`, async () => {
    const home = await Deno.makeTempDir({ dir: `tests` })
    try {
      const dir = `${home}/.local/state/issuemill`
      await Deno.mkdir(dir, { recursive: true })
      const hold = `${dir}/update-held`
      if (reason === null) await Deno.mkdir(hold)
      else await Deno.writeTextFile(hold, reason)
      const held = { reason: SkipReason.Dirty, why: `dirty checkout`, since: 1, pushed: false }
      if (automatic) {
        await Deno.writeTextFile(
          `${dir}/engine-update.json`,
          JSON.stringify({ ...NOTHING_DEPLOYED, held }),
        )
      }
      const { deploys } = hostReportDeps(untouched, () => {
        throw new Error(`unexpected command`)
      }, { get: (name) => name === `HOME` ? home : undefined })
      const before = await deploys!()
      await Deno.remove(hold)
      expect([before, await deploys!()]).toEqual([
        { manual },
        automatic ? { since: new Date(1), why: held.why } : null,
      ])
    } finally {
      await Deno.remove(home, { recursive: true })
    }
  })
}

Deno.test(`weekly scan reads the latest status from the operator home`, async () => {
  const home = await Deno.makeTempDir({ dir: `tests` })
  try {
    const { scanStatus } = hostReportDeps(untouched, () => {
      throw new Error(`unexpected command`)
    }, { get: (name) => name === `HOME` ? home : undefined })
    expect(await scanStatus?.()).toBeNull()
    const dir = `${home}/.local/state/issuemill/scans`
    await Deno.mkdir(dir, { recursive: true })
    await Deno.writeTextFile(`${dir}/status.json`, `{}`)
    expect(await scanStatus?.()).toBe(`{}`)
  } finally {
    await Deno.remove(home, { recursive: true })
  }
})

Deno.test(`host report deps wire memory reads to the configured memory directory`, async () => {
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
