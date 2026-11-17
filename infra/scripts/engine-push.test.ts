/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-push.ts"
import { accountsFile } from "./engine-run.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

Deno.test(`the engine:push task may run gitleaks and no other program`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:push`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags.filter((flag) => flag.startsWith(`--allow-run`) || flag.startsWith(`-A`))).toEqual([
    `--allow-run=gitleaks`,
  ])
})

Deno.test(`the real topic comes from the homelab's account tokens file unless one is named`, () => {
  expect(accountsFile(env({ HOME: `/home/me` }))).toBe(`/home/me/sync/code/homelab/.env.accounts`)
  expect(accountsFile(env({ HOME: `/h`, ENGINE_ACCOUNTS_FILE: `/x/acc` }))).toBe(`/x/acc`)
  expect(accountsFile(env({ HOME: `/h`, ENGINE_ACCOUNTS_FILE: `` }))).toBe(
    `/h/sync/code/homelab/.env.accounts`,
  )
})
