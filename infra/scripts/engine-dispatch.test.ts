/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-tick.ts"

/** The permission flags of `task`, without the env file's flag. */
async function flagsOf(task: string): Promise<{ flags: string[]; script: string | undefined }> {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[task].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  return {
    flags: words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`)),
    script: words.at(-1),
  }
}

Deno.test(`the engine:dispatch task may start runs, read usage, push rescued work and pin bumps, send urgent pushes, and reach nothing else`, async () => {
  const { flags, script } = await flagsOf(`engine:dispatch`)
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT,ci.antonshubin.com,jsr.io,ntfy-cloud.antonshubin.com`,
    `-R=$HOME/sync/code/homelab/.env.accounts,./libs/server/engine-queue/lead-brief.md,$HOME/.local/state/ringmaster-next/runs,$HOME/.local/state/ringmaster-next/pins`,
    `-W=$HOME/.local/state/ringmaster-next/runs,$HOME/.local/state/ringmaster-next/pins`,
    `--allow-run=gh,git,deno,timeout,/usr/bin/cat,systemctl,systemd-run,claude,gitleaks`,
  ])
  expect(script).toBe(`./infra/scripts/engine-dispatch.ts`)
})

Deno.test(`the engine:tick task may run gh and /usr/bin/cat and no other program`, async () => {
  const { flags, script } = await flagsOf(`engine:tick`)
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,/usr/bin/cat`,
  ])
  expect(flags.some((flag) => flag.startsWith(`-W`))).toBe(false)
  expect(script).toBe(`./infra/scripts/engine-tick.ts`)
})
