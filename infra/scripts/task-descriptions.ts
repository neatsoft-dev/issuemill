/// <reference lib="deno.ns" />
import { gitAt } from "./git-at.ts"
import { parse } from "jsr:@std/jsonc@1.0.3"

const [base, tip, path] = Deno.args
const git = gitAt(`.`)

/** Compare only committed blobs. A missing or unreadable side makes the hook run everything. */
async function manifest(ref: string) {
  const source = await git([`cat-file`, `blob`, `${ref}:${path}`])
  const config = parse(source) as { tasks?: Record<string, string | { description?: string }> }
  const descriptions = []
  for (const task of Object.values(config.tasks ?? {})) {
    if (typeof task === `object` && typeof task.description === `string`) {
      descriptions.push(task.description)
      delete task.description
    }
  }
  return { config: JSON.stringify(config), descriptions: JSON.stringify(descriptions) }
}

const before = await manifest(base)
const after = await manifest(tip)
if (before.config !== after.config || before.descriptions === after.descriptions) Deno.exit(1)
