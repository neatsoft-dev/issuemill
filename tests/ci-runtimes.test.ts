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

/**
 * What Woodpecker's variable substitution does to a command before the shell sees it: `$$` becomes
 * `$`, and the backslash of `\/` and `\\` is dropped.
 */
const substituted = (command: string) => command.replace(/\$\$|\\[\\/]/g, (pair) => pair.slice(1))

/** Stop at the first download, before any installed tools or services are needed. */
async function downloads(event: string, files: string) {
  const result = await new Deno.Command(`sh`, {
    args: [
      `-ec`,
      `curl() { echo download; exit 0; }
${substituted(commands[0])}`,
    ],
    env: { CI_PIPELINE_EVENT: event, CI_PIPELINE_FILES: files },
  }).output()
  expect(new TextDecoder().decode(result.stderr)).toBe(``)
  expect(result.success).toBe(true)
  return new TextDecoder().decode(result.stdout).split(`\n`).filter((line) => line === `download`)
    .length
}

for (const event of [`pull_request`, `pull_request_metadata`]) {
  Deno.test(`${event} avoids the Bun download for client sources alone`, async () => {
    expect(await downloads(event, '["apps/spa/src/app.tsx","apps/admin/src/app.tsx"]')).toBe(0)
  })
}

Deno.test(`runtime inputs mixed with client edits still download Bun`, async () => {
  for (
    const path of [
      `apps/api/+main.ts`,
      `apps/worker/+main.ts`,
      `apps/mpa/+main.ts`,
      `libs/server/engine-runs/harness.ts`,
      `deno.lock`,
      `apps/spa/deno.json`,
      `tests/runtimes/smoke.sh`,
      `.woodpecker/ci.yml`,
      `unknown`,
    ]
  ) {
    const files = JSON.stringify([`apps/spa/src/app.tsx`, path])
    expect({ path, count: await downloads(`pull_request`, files) }).toEqual({ path, count: 1 })
  }
  expect(commands.at(-1)).toBe(`tests/runtimes/smoke.sh`)
})

Deno.test(`missing, malformed, empty and deleted inputs keep the download`, async () => {
  for (const files of [``, `?`, `[]`, `[false]`, '["apps/spa/src/deleted.ts"]']) {
    expect(await downloads(`pull_request_metadata`, files)).toBe(1)
  }
})

Deno.test(`tags and nightly runs keep the download even with client changes`, async () => {
  for (const event of [`cron`, `tag`]) {
    expect(await downloads(event, '["apps/spa/src/app.tsx"]')).toBe(1)
  }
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
