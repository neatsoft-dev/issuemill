/// <reference lib="deno.ns" />
import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-chat.ts"

const UNIT = `infra/systemd/ringmaster-next-engine-chat.service`

Deno.test(`the engine:chat task reaches only Postgres, writes only the runs folder and runs only systemctl and systemd-run`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:chat`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R`,
    `-W=$HOME/.local/state/ringmaster-next/runs`,
    `--allow-run=systemctl,systemd-run`,
  ])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-chat.ts`)
})

Deno.test(`the chat unit runs the loop with claude on its PATH and this host's database`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(unit).toMatch(/^ExecStart=%h\/\.deno\/bin\/deno task engine:chat$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:/m)
  expect(unit).toMatch(/^Environment=DB_HOST=127\.0\.0\.1 DB_PORT=5442$/m)
  expect(unit).toMatch(/^WorkingDirectory=%h\/apps\/ringmaster-next$/m)
})

Deno.test(`the chat unit restarts after a crash and stops the loop with one SIGTERM`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(unit).toMatch(/^Restart=on-failure$/m)
  expect(unit).toMatch(/^KillMode=mixed$/m)
  expect(unit).toMatch(/^WantedBy=default\.target$/m)
})
