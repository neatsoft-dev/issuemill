/// <reference lib="deno.ns" />
import { expect } from "@std/expect"

/** Every service unit in infra/systemd, with its text. */
async function services(): Promise<{ name: string; text: string }[]> {
  const units = []
  for await (const entry of Deno.readDir(`infra/systemd`)) {
    if (!entry.name.endsWith(`.service`)) continue
    units.push({ name: entry.name, text: await Deno.readTextFile(`infra/systemd/${entry.name}`) })
  }
  return units.sort((a, b) => a.name.localeCompare(b.name))
}

Deno.test(`every engine unit finds the installation from its own file, so any install folder works`, async () => {
  const units = await services()
  expect(units.length).toBeGreaterThan(0)
  for (const { name, text } of units) {
    const lines = text.split(`\n`).filter((line) => !line.startsWith(`#`))
    // A fixed folder would tie the unit to one owner's layout.
    expect({
      name,
      fixed: lines.filter((line) => /%h\/(apps|sync)\b|^WorkingDirectory=/.test(line)),
    })
      .toEqual({ name, fixed: [] })
    // `deno task` without --config would look for a deno.jsonc in the home folder.
    const tasks = lines.flatMap((line) => [...line.matchAll(/deno task (\S+)/g)].map((m) => m[1]))
    const loose = tasks.filter((first) =>
      first !== `--config=%Y/../../deno.jsonc` && !first.startsWith(`--env-file=%Y/../envs/`)
    )
    expect({ name, loose }).toEqual({ name, loose: [] })
  }
})
