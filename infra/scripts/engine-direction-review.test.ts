/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-direction-review.ts"

Deno.test(`the engine:direction-review task reaches only the database, writes only the runs folder and runs only systemctl, systemd-run, git and the two Claude launchers`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:direction-review`].command
    .replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R`,
    `-W=$HOME/.local/state/issuemill/runs`,
    `--allow-run=systemctl,systemd-run,git,claude,claude-as`,
  ])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-direction-review.ts`)
})

Deno.test(`the direction review unit only starts the runs, with claude and git on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-direction-review.service`)
  expect(unit).toMatch(/^Type=oneshot$/m)
  expect(unit).toMatch(/^TimeoutStartSec=15min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:%h\/\.deno\/bin:/m)
  expect(unit).toMatch(
    /^ExecStart=\/bin\/sh %Y\/\.\.\/scripts\/engine-db-env\.sh %h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:direction-review$/m,
  )
})

Deno.test(`the direction review timer runs on Monday at 06:00 and catches up a missed week`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-direction-review.timer`)
  expect(timer).toMatch(/^OnCalendar=Mon \*-\*-\* 06:00$/m)
  expect(timer).toMatch(/^Persistent=true$/m)
  expect(timer).toMatch(/^WantedBy=timers\.target$/m)
})
