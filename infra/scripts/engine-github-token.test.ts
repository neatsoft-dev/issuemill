import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { KEPT_ENV } from "../../libs/server/engine-runs/+lib.ts"

/** The token file every unit that runs `gh` reads; docs/homelab-engine-jobs.md says how to write it. */
const TOKEN_FILE = `%h/.config/issuemill/github.env`

/** The values of `key` in a unit file, in order. */
function values(unit: string, key: string): string[] {
  return [...unit.matchAll(new RegExp(`^${key}=(.*)$`, `gm`))].map((match) => match[1])
}

/** Whether a task's command may run `gh`: a bare `--allow-run`, or one whose list names it. */
function runsGh(command: string): boolean {
  return /--allow-run(\s|$)|--allow-run=\S*\bgh\b/.test(command)
}

/** Each engine unit whose `deno task` may run `gh`, with its text. */
async function ghUnits(): Promise<{ name: string; text: string }[]> {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const units = []
  for await (const entry of Deno.readDir(`infra/systemd`)) {
    if (!entry.name.endsWith(`.service`)) continue
    const text = await Deno.readTextFile(`infra/systemd/${entry.name}`)
    const tasks = values(text, `ExecStart`).map((line) =>
      line.match(/deno task (?:--\S+ )*([\w:-]+)/)?.[1]
    )
    if (tasks.some((task) => task && runsGh(config.tasks[task].command))) {
      units.push({ name: entry.name, text })
    }
  }
  return units.sort((a, b) => a.name.localeCompare(b.name))
}

Deno.test(`every engine unit that runs gh signs in from the token file, which needs no login keyring`, async () => {
  const units = await ghUnits()
  // A unit that drops out of this list has stopped running gh.
  expect(units.map((unit) => unit.name)).toEqual([
    `issuemill-engine-direction-review.service`,
    `issuemill-engine-dispatcher.service`,
    `issuemill-engine-docs.service`,
    `issuemill-engine-import.service`,
    `issuemill-engine-report.service`,
    `issuemill-engine-review.service`,
    `issuemill-engine-update.service`,
    `issuemill-engine-weekly.service`,
    `issuemill-website-numbers.service`,
  ])
  for (const unit of units) {
    // `-`: a missing file falls back to the keyring instead of failing the unit.
    expect(values(unit.text, `EnvironmentFile`)).toEqual([`-${TOKEN_FILE}`])
  }
})

Deno.test(`every engine unit that runs gh logs one line naming the token file when GH_TOKEN is unset`, async () => {
  for (const unit of await ghUnits()) {
    const [check] = values(unit.text, `ExecStartPre`)
    // `-`: the check never fails the unit; the line goes to the journal.
    expect(check.startsWith(`-/bin/sh -c 'test -n "$$GH_TOKEN" || echo "github: `)).toBe(true)
    expect(check).toContain(TOKEN_FILE)
    expect(check).toContain(`GitHub sign-in after a reboot`)
  }
})

Deno.test(`a lead run's unit never gets GH_TOKEN, so the token stays off systemd-run's argument list`, () => {
  // The engine passes each kept variable to `systemd-run` as an argument, which `ps` shows.
  expect(KEPT_ENV as readonly string[]).not.toContain(`GH_TOKEN`)
})
