/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { PERMISSIONS } from "./engine-facts.ts"

Deno.test(`the engine:facts task holds exactly the permissions its script names`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = config.tasks[`engine:facts`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
    .filter((w) => w.startsWith(`-`))
  expect(flags).toEqual([...PERMISSIONS])
})

Deno.test(`the lead brief calls engine-facts with the engine env and the task's permissions on the live checkout`, async () => {
  const brief = fillInstall(
    await Deno.readTextFile(`libs/server/engine-queue/lead-brief.md`),
    `/opt/ringmaster`,
  )
  const [noPrompt, ...rest] = PERMISSIONS
  expect(brief).toContain(
    `\`engine-facts\` below is\n\`deno run ${noPrompt} ` +
      `--env-file=/opt/ringmaster/infra/envs/.env ${rest.join(` `)} ` +
      `/opt/ringmaster/infra/scripts/engine-facts.ts\`.`,
  )
})
