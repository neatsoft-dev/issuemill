/// <reference lib="deno.ns" />
/**
 * Holds the engine tasks to one rule: a task whose network permission is built from `$DB_HOST`
 * and `$DB_PORT` names a doc that says to set both from a host shell. The task shell has no
 * `${VAR:-default}`, and the env file loads only after the permission is built, so without them
 * the task fails with "invalid empty port".
 */

import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"

const HOST_SHELL_LINE = `DB_HOST=127.0.0.1 DB_PORT=5442`

/**
 * Answers the docs among `paths` that contain `text`. It asks git, which reads the working tree,
 * because the infra/scripts test group may not read `docs`.
 */
async function docsContaining(text: string, paths: string[]): Promise<string[]> {
  const { code, stdout } = await new Deno.Command(`git`, {
    args: [`grep`, `-l`, `-F`, text, `--`, ...paths],
    stdout: `piped`,
  }).output()
  // 1 means no match; anything else is git failing, which must not pass as "no doc says it".
  if (code > 1) throw new Error(`git grep failed with ${code}`)
  return new TextDecoder().decode(stdout).split(`\n`).filter(Boolean)
}

Deno.test(`every engine task built from DB_HOST and DB_PORT names a doc that says to set them`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string; description?: string }>
  }
  const tasks = Object.entries(config.tasks).filter(([name, task]) =>
    name.startsWith(`engine:`) && /\$DB_(HOST|PORT)\b/.test(task.command)
  )
  expect(tasks.length).toBeGreaterThan(0)
  const undocumented = []
  for (const [name, task] of tasks) {
    const docs = task.description?.match(/docs\/[a-z-]+\.md/g) ?? []
    if (docs.length === 0 || (await docsContaining(HOST_SHELL_LINE, docs)).length === 0) {
      undocumented.push(`${name} (${docs.join(`, `) || `no doc`})`)
    }
  }
  expect(undocumented).toEqual([])
})
