import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { runCommand } from "@spy4x/platform/server/run-command"
import { parseFacts } from "../../libs/server/engine-queue/+lib.ts"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { FACT_ENV_NAMES, factEnv, PERMISSIONS } from "./engine-facts.ts"

Deno.test(`a double-quoted search for a word in escaped backticks finds its line`, async () => {
  const [fact] = parseFacts(
    `found: git grep -h "as \\\`engine-facts\\\`" -- docs/engine-runs.md`,
  )
  const out = await runCommand(fact.argv)
  expect(out.stdout).toContain(`as \`engine-facts\``)
})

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

Deno.test(`a fact command's environment holds the allowlisted names that are set, and no others`, () => {
  const parent: Record<string, string> = {
    HOME: `/home/x`,
    PATH: `/usr/bin`,
    LANG: `C`,
    DB_PASS: `secret`,
    STRIPE_SECRET_KEY: `secret`,
  }
  expect(factEnv((name) => parent[name])).toEqual({ HOME: `/home/x`, PATH: `/usr/bin`, LANG: `C` })
})

Deno.test(`an allowlisted name unset in the parent is absent, not an empty string`, () => {
  expect(factEnv(() => undefined)).toEqual({})
  expect(factEnv((name) => (name === `PATH` ? `` : undefined))).toEqual({ PATH: `` })
})

Deno.test(`the allowlist names PATH, HOME, LANG, LC_ALL, USER, TMPDIR, XDG_RUNTIME_DIR, DENO_DIR and AGENT_RUN_NOTES`, () => {
  expect([...FACT_ENV_NAMES]).toEqual([
    `HOME`,
    `PATH`,
    `LANG`,
    `LC_ALL`,
    `USER`,
    `TMPDIR`,
    `XDG_RUNTIME_DIR`,
    `DENO_DIR`,
    `AGENT_RUN_NOTES`,
  ])
})
