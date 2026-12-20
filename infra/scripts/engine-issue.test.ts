/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-issue.ts"

Deno.test(`the engine:issue task loads the install, reaches only Postgres, writes only /tmp and runs only gh and gitleaks`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const command = config.tasks[`engine:issue`].command
  expect(command).toContain(
    `--env-file=$(test -f infra/envs/.env && echo infra/envs/.env || echo infra/envs/.env.prod)`,
  )
  const words = command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  expect(words.filter((word) => word.startsWith(`-`))).toEqual([...PERMISSIONS])
  expect([...PERMISSIONS]).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-W=/tmp`,
    `--allow-run=gh,gitleaks`,
  ])
})
