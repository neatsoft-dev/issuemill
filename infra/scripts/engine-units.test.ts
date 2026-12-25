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

/** The prefix that sets DB_HOST and DB_PORT from the installation's env file. */
const DB_ENV = `/bin/sh %Y/../scripts/engine-db-env.sh `

Deno.test(`every engine command reaches the database the installation's env file names, never a fixed one`, async () => {
  const units = (await services()).filter(({ name }) => name.startsWith(`issuemill-engine-`))
  expect(units.length).toBeGreaterThan(0)
  for (const { name, text } of units) {
    const lines = text.split(`\n`).filter((line) => !line.startsWith(`#`))
    const fixed = lines.filter((line) => /^Environment=.*\bDB_(HOST|PORT)=/.test(line))
    // A pass or a push that loads the env file needs the host's Postgres address, not Compose's.
    const direct = lines.filter((line) =>
      /^Exec\w+=/.test(line) &&
      /deno task |engine-update-failed\.sh failed|engine-dispatcher-failed\.sh/.test(line) &&
      !line.replace(/^Exec\w+=-?/, ``).startsWith(DB_ENV)
    )
    expect({ name, fixed, direct }).toEqual({ name, fixed: [], direct: [] })
  }
})
