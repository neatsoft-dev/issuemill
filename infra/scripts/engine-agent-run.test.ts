import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { PERMISSIONS } from "./engine-agent-run.ts"

Deno.test(`the engine:agent-run task reaches only Postgres, writes only /tmp and runs only gh and gitleaks`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:agent-run`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-W=/tmp`,
    `--allow-run=gh,gitleaks`,
  ])
})

Deno.test(`the lead's brief calls the new command, complete, from any directory`, async () => {
  const brief = fillInstall(
    await Deno.readTextFile(`libs/server/engine-queue/lead-brief.md`),
    `/opt/ringmaster`,
  )
  expect(brief).not.toContain(`ringmaster/src/agent-run.ts`)
  expect(brief).toContain(
    `\`DB_HOST=127.0.0.1 DB_PORT=5442 deno run --no-prompt ` +
      `--env-file=/opt/ringmaster/infra/envs/.env -E -N=127.0.0.1:5442 -W=/tmp ` +
      `--allow-run=gh,gitleaks ` +
      `/opt/ringmaster/infra/scripts/engine-agent-run.ts\`.`,
  )
})
