import { expect } from "@std/expect"
import { parse } from "@std/yaml"

interface Workflow {
  steps: { runtimes: { commands: string[] } }
  services: { valkey: { entrypoint: string[] } }
}

const workflow = async (name: string) =>
  parse(await Deno.readTextFile(`.woodpecker/${name}.yml`)) as Workflow
const ci = await workflow(`ci`)
const commands = ci.steps.runtimes.commands

Deno.test(`the runtime step verifies Bun and runs the smoke suite without a PR path filter`, () => {
  expect(commands[0]).toContain(`sha256sum -c -`)
  expect(commands.join(`\n`)).not.toContain(`CI_PIPELINE_FILES`)
  expect(commands.at(-1)).toBe(`tests/runtimes/smoke.sh`)
})

Deno.test(`integration and browser Valkey disable snapshots and append-only writes`, async () => {
  for (const { services } of [ci, await workflow(`ci-browser`)]) {
    expect(services.valkey.entrypoint).toEqual([
      `valkey-server`,
      `--requirepass`,
      `ci-throwaway`,
      `--save`,
      ``,
      `--appendonly`,
      `no`,
    ])
  }
})
