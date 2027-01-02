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

Deno.test(`the mirror, import, report and weekly message start nothing while the engine is held, and the update still runs`, async () => {
  const held = `ExecCondition=/usr/bin/test ! -e %h/.local/state/issuemill/deploy-held`
  const holding = (await services())
    .filter(({ text }) => text.split(`\n`).includes(held))
    .map(({ name }) => name)
  expect(holding).toEqual([
    `issuemill-engine-import.service`,
    `issuemill-engine-mirror.service`,
    `issuemill-engine-report.service`,
    `issuemill-engine-weekly.service`,
  ])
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
      /^Exec\w+=/.test(line) && /deno task /.test(line) &&
      !line.replace(/^Exec\w+=-?/, ``).startsWith(DB_ENV)
    )
    expect({ name, fixed, direct }).toEqual({ name, fixed: [], direct: [] })
  }
})

/** The units that report another's failure: the journal is where their own shows. */
const HANDLERS = [
  `issuemill-engine-dispatcher-failed.service`,
  `issuemill-engine-failed@.service`,
]

Deno.test(`every service has a failure handler that exists, unless it is one`, async () => {
  const units = await services()
  const names = units.map(({ name }) => name)
  expect(names).toEqual(expect.arrayContaining(HANDLERS))
  for (const { name, text } of units) {
    const handler = text.match(/^OnFailure=(.*)$/m)?.[1].replace(`@%N.`, `@.`) ?? null
    expect({ name, handled: HANDLERS.includes(name) || names.includes(handler ?? ``) })
      .toEqual({ name, handled: true })
  }
})

Deno.test(`the chat starter's handler starts when systemd gives up, not at every crash`, async () => {
  const chat = await Deno.readTextFile(`infra/systemd/issuemill-engine-chat.service`)
  expect(chat).toMatch(/^RestartMode=direct$/m)
})

Deno.test(`every job that reports to the shared handler ends its streak when a run passes`, async () => {
  const jobs = (await services()).filter(({ text }) =>
    text.includes(`OnFailure=issuemill-engine-failed@%N.service`) && /^Type=oneshot$/m.test(text)
  )
  expect(jobs.length).toBeGreaterThan(0)
  for (const { name, text } of jobs) {
    expect({ name, ok: text.match(/^ExecStartPost=.*engine-unit-failed.*$/m)?.[0] }).toEqual({
      name,
      ok: `ExecStartPost=-/bin/sh %Y/../scripts/engine-unit-failed.sh ok %N`,
    })
  }
})

Deno.test(`the weekly message runs Mondays at 09:30 and catches up after downtime (#3463)`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-weekly.timer`)
  expect(timer).toMatch(/^OnCalendar=Mon \*-\*-\* 09:30$/m)
  expect(timer).toMatch(/^Persistent=true$/m)
  expect(timer).toMatch(/^WantedBy=timers\.target$/m)
  const service = await Deno.readTextFile(`infra/systemd/issuemill-engine-weekly.service`)
  expect(service).toMatch(/^Type=oneshot$/m)
  expect(service).toMatch(/^ExecStart=.*\/deno\.jsonc engine:weekly$/m)
})

Deno.test(`every engine unit with ~/.local/bin on PATH also puts ~/.bun/bin after ~/.deno/bin`, async () => {
  const units = (await services()).filter(({ text }) =>
    /^Environment=PATH=.*%h\/\.local\/bin/m.test(text)
  )
  expect(units.length).toBeGreaterThanOrEqual(9)
  for (const { name, text } of units) {
    const pathLine = text.match(/^Environment=PATH=(.*)$/m)?.[1] ?? ``
    expect({
      name,
      hasBunAfterDeno: /(?:^|:)%h\/\.deno\/bin:%h\/\.bun\/bin(?::|$)/.test(pathLine),
    }).toEqual({
      name,
      hasBunAfterDeno: true,
    })
  }
})
