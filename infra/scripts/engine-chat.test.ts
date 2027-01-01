import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { join } from "@std/path"
import { heldPass, main, PERMISSIONS } from "./engine-chat.ts"

const UNIT = `infra/systemd/issuemill-engine-chat.service`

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
    `-W=$HOME/.local/state/issuemill/runs`,
    `--allow-run=systemctl,systemd-run`,
  ])
  expect(words.at(-1)).toBe(`./infra/scripts/engine-chat.ts`)
})

Deno.test(`the chat unit runs the loop with claude on its PATH and this host's database`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(unit).toMatch(
    /^ExecStart=\/bin\/sh %Y\/\.\.\/scripts\/engine-db-env\.sh %h\/\.deno\/bin\/deno task --config=%Y\/\.\.\/\.\.\/deno\.jsonc engine:chat$/m,
  )
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:/m)
})

Deno.test(`the chat unit restarts after a crash and stops the loop with one SIGTERM`, async () => {
  const unit = await Deno.readTextFile(UNIT)
  expect(unit).toMatch(/^Restart=on-failure$/m)
  expect(unit).toMatch(/^KillMode=mixed$/m)
  expect(unit).toMatch(/^WantedBy=default\.target$/m)
})

Deno.test(`while the deploy's files refuse starts no pass runs, and each reason is logged once`, async () => {
  let why: string | null = `a deploy runs`
  let passes = 0
  const pass = heldPass(() => Promise.resolve(why), () => {
    passes++
    return Promise.resolve([`a run started`])
  })
  expect(await pass()).toEqual([`chat: starts nothing: a deploy runs`])
  expect(await pass()).toEqual([])
  why = `the engine is held`
  expect(await pass()).toEqual([`chat: starts nothing: the engine is held`])
  expect(passes).toBe(0)
  why = null
  expect(await pass()).toEqual([`a run started`])
  why = `the engine is held`
  expect(await pass()).toEqual([`chat: starts nothing: the engine is held`])
  expect(passes).toBe(1)
})

Deno.test(`engine:chat --once on a held engine reaches no database, exits 0 and says why`, async () => {
  const home = await Deno.makeTempDir({ dir: `tests`, prefix: `.scratch-engine-chat-` })
  const lines: string[] = []
  const log = console.error
  console.error = (line: string) => lines.push(line)
  try {
    const state = join(home, `.local/state/issuemill`)
    await Deno.mkdir(state, { recursive: true })
    await Deno.writeTextFile(join(state, `deploy-held`), `a migration stopped\n`)
    // Nothing listens on port 1, so a pass that runs fails.
    const values: Record<string, string> = {
      HOME: await Deno.realPath(home),
      ENGINE_ENV_FILE: join(await Deno.realPath(home), `.env`),
      DB_HOST: `127.0.0.1`,
      DB_PORT: `1`,
      DB_USER: `u`,
      DB_PASS: `p`,
      DB_NAME: `d`,
    }
    const env = { get: (name: string) => values[name] }
    const code = await main([`--once`], new AbortController().signal, env)
    expect({ code, lines }).toEqual({
      code: 0,
      lines: [
        `chat: starts nothing: the engine is held until a deploy succeeds: a migration stopped`,
      ],
    })
  } finally {
    console.error = log
    await Deno.remove(home, { recursive: true })
  }
})
