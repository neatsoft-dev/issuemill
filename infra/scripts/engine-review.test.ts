/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS, reviewEnv } from "./engine-review.ts"
import { pushCommand } from "../../libs/server/engine-review/review.ts"

Deno.test(`the engine:review task reaches only the database, writes only the runs folder and runs only systemctl, systemd-run, deno and claude`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:review`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R`,
    `-W=$HOME/.local/state/ringmaster-next/runs`,
    `--allow-run=systemctl,systemd-run,deno,claude`,
  ])
})

Deno.test(`the review unit only starts the runs, with claude and deno on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/ringmaster-next-engine-review.service`)
  expect(unit).toMatch(/^TimeoutStartSec=30min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:%h\/\.deno\/bin:/m)
  expect(unit).toMatch(
    /^ExecStart=%h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:review$/m,
  )
})

Deno.test(`the review timer runs at 07:00 and catches up a missed day`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/ringmaster-next-engine-review.timer`)
  expect(timer).toMatch(/^OnCalendar=\*-\*-\* 07:00$/m)
  expect(timer).toMatch(/^Persistent=true$/m)
})

Deno.test(`the push a review run is told to use is a task this repository defines`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  const task = pushCommand().match(/ (engine:[\w-]+) push$/)?.[1]
  expect(task).toBe(`engine:agent-run`)
  expect(task! in config.tasks).toBe(true)
})

Deno.test(`a review's commands get HOME and PATH only, never another setting`, () => {
  const env = new Map([
    [`HOME`, `/home/owner`],
    [`PATH`, `/usr/bin`],
    [`DB_PASSWORD`, `secret`],
    [`GH_TOKEN`, `token`],
  ])
  expect(reviewEnv((name) => env.get(name))).toEqual({ HOME: `/home/owner`, PATH: `/usr/bin` })
})
