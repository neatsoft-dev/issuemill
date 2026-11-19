/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { fromFileUrl, relative } from "@std/path"
import { LEAD_BRIEF_FILE, PLAN_BRIEF_FILE } from "../../libs/server/engine-queue/starter.ts"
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
    `-R=$HOME/sync/code/homelab/.env.accounts,./libs/server/engine-queue/lead-brief.md,./libs/server/engine-queue/plan-brief.md,$HOME/.local/state/ringmaster-next/runs,$HOME/.local/state/ringmaster-next/pins`,
    `-W=$HOME/.local/state/ringmaster-next/runs,$HOME/.local/state/ringmaster-next/pins`,
    `--allow-run=gh,git,deno,timeout,/usr/bin/cat,systemctl,systemd-run,claude,gitleaks`,
  ])
  expect(script).toBe(`./infra/scripts/engine-dispatch.ts`)
})

Deno.test(`the engine:dispatch task may read every brief the starter reads`, async () => {
  const { flags } = await flagsOf(`engine:dispatch`)
  const reads = flags.find((flag) => flag.startsWith(`-R=`))!.slice(3).split(`,`)
  for (const file of [LEAD_BRIEF_FILE, PLAN_BRIEF_FILE]) {
    expect(reads).toContain(`./${relative(Deno.cwd(), fromFileUrl(file))}`)
  }
})

Deno.test(`the engine:tick task may run gh, /usr/bin/cat and gitleaks, write only the runs folder, and run no other program`, async () => {
  const { flags, script } = await flagsOf(`engine:tick`)
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gh,/usr/bin/cat,gitleaks`,
  ])
  expect(flags.filter((flag) => flag.startsWith(`-W`))).toEqual([
    `-W=$HOME/.local/state/ringmaster-next/runs`,
  ])
  expect(script).toBe(`./infra/scripts/engine-tick.ts`)
})
