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

/** Answers the docs among `paths` whose text contains `text`, read from disk, tracked or not. */
async function docsContaining(text: string, paths: string[]): Promise<string[]> {
  const matches = []
  for (const path of paths) {
    if ((await Deno.readTextFile(path)).includes(text)) matches.push(path)
  }
  return matches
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

Deno.test(`a doc that git does not track yet still counts by its text`, async () => {
  const dir = await Deno.makeTempDir({ dir: `tests`, prefix: `untracked-doc-` })
  try {
    const doc = `${dir}/new-doc.md`
    await Deno.writeTextFile(doc, `Run it from a host shell: ${HOST_SHELL_LINE} deno task x\n`)
    expect(await docsContaining(HOST_SHELL_LINE, [doc])).toEqual([doc])
    await Deno.writeTextFile(doc, `Nothing about the host shell here.\n`)
    expect(await docsContaining(HOST_SHELL_LINE, [doc])).toEqual([])
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})
