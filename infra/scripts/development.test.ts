import { parse } from "@std/jsonc"

Deno.test(`docs/development.md lists every root task in the Task column`, async () => {
  const { tasks } = parse(
    await Deno.readTextFile(new URL(`../../deno.jsonc`, import.meta.url)),
  ) as {
    tasks: Record<string, unknown>
  }
  const doc = await Deno.readTextFile(new URL(`../../docs/development.md`, import.meta.url))
  const table = doc.match(/^## Tasks\s+((?:\|.*\n)+)/m)?.[1] ?? ``
  const names = new Set<string>()
  for (const [, cell] of table.matchAll(/^\|([^|\n]+)\|/gm)) {
    for (const [, name] of cell.matchAll(/`([^`]+)`/g)) names.add(name)
  }
  const missing = Object.keys(tasks).filter((task) => !names.has(task))
  if (missing.length) {
    throw new Error(
      `Add these root tasks to the Task column in docs/development.md: ${missing.join(`, `)}`,
    )
  }
})
