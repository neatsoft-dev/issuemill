import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-report.ts"

Deno.test(`the daily report unit allows 15 minutes`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-report.service`)
  expect(unit).toMatch(/^TimeoutStartSec=15min$/m)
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
