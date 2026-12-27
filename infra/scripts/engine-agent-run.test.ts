import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { linkGitHub, PERMISSIONS } from "./engine-agent-run.ts"

Deno.test(`agent-run link authenticates every gh call without inheriting database settings`, async () => {
  const install: Record<string, string> = {
    DB_HOST: `127.0.0.1`,
    DB_PORT: `5442`,
    DB_USER: `engine`,
    DB_PASS: `db-pass`,
    DB_NAME: `engine`,
    GH_TOKEN: `gh-token`,
  }
  const replies = [`{"id":7,"state":"open"}`, `[]`, `{}`]
  const github = linkGitHub({ get: (name) => install[name] }, (command, options) => ({
    output() {
      expect(command).toBe(`gh`)
      expect(options.clearEnv).toBe(true)
      expect(options.env).toEqual({
        GH_TOKEN: `gh-token`,
        LANG: `en_US.UTF-8`,
        LC_ALL: `en_US.UTF-8`,
      })
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: new TextEncoder().encode(replies.shift()),
        stderr: new Uint8Array(),
      })
    },
  }))
  await github.linkBlockedBy(`acme/shop#3`, `acme/seed#9`)
  expect(replies).toHaveLength(0)
})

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
