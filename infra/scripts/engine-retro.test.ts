import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { PERMISSIONS } from "./engine-retro.ts"
import {
  DEPLOYED_PLACE,
  RETRO_ALLOW,
  RETRO_COMMANDS,
  RETRO_TEMPLATE,
} from "../../libs/server/engine-lessons/retro.ts"
import { SECRET_READS } from "../../libs/server/engine-runs/claude-args.ts"
import { retroBrief } from "../../libs/server/engine-lessons/brief.ts"
import { type IssueCliDeps, main as issueCli } from "../../libs/server/engine-lessons/issue.ts"
import { fillInstall } from "../../libs/server/engine-runs/harness.ts"
import { LESSON_KINDS } from "../../libs/server/engine-lessons/lessons.ts"
import { KINDS } from "../../libs/server/engine-lessons/testing/facts.ts"

Deno.test(`the engine:retro task reaches only Postgres, writes only the runs folder and runs only systemctl and systemd-run`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const words = config.tasks[`engine:retro`].command.replace(/--env-file=\$\(.*?\) /, ``).split(` `)
  const flags = words.filter((word) => word.startsWith(`-`) && !word.startsWith(`--env-file=`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([
    `--no-prompt`,
    `-E`,
    `-N=$DB_HOST:$DB_PORT`,
    `-R`,
    `-W=$HOME/.local/state/issuemill/runs`,
    `--allow-run=systemctl,systemd-run`,
  ])
})

Deno.test(`the retro unit only starts the run, with claude on its PATH`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-retro.service`)
  expect(unit).toMatch(/^TimeoutStartSec=2min$/m)
  expect(unit).toMatch(/^Environment=PATH=%h\/\.local\/bin:/m)
  expect(unit).not.toMatch(/shadow/i)
})

Deno.test(`the retro's timer fires every 15 minutes from 00:05 and catches up after a boot`, async () => {
  const timer = await Deno.readTextFile(`infra/systemd/issuemill-engine-retro.timer`)
  expect(timer.match(/^OnCalendar=.*$/gm)).toEqual([`OnCalendar=*-*-* *:05/15`])
  expect(timer).toMatch(/^Persistent=true$/m)
})

Deno.test(`the retro unit reads this repository's brief, which names only tasks defined here`, async () => {
  const unit = await Deno.readTextFile(`infra/systemd/issuemill-engine-retro.service`)
  // %Y is the unit file's real folder, the installation's infra/systemd.
  const dir = unit.match(/^Environment=ENGINE_BRIEFS_DIR=%Y\/\.\.\/\.\.\/(.+)$/m)?.[1]
  expect(dir).toBe(`libs/server/engine-lessons`)
  const brief = await Deno.readTextFile(`${dir}/${RETRO_TEMPLATE}`)
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as { tasks: Record<string, unknown> }
  const tasks = [...`${brief}\n${RETRO_COMMANDS}`.matchAll(/deno task ([\w:-]+)/g)].map((m) => m[1])
  expect(tasks.length).toBeGreaterThan(0)
  expect(tasks.filter((task) => !(task in config.tasks))).toEqual([])
  // The old engine's commands and database, which this engine does not have.
  for (const old of [/(^|[^:])agent-run (gh-post|experiment|report|lesson)/m, /sqlite3/]) {
    expect(brief).not.toMatch(old)
  }
})

Deno.test(`the retro may run exactly the agent-run commands its brief names, so never done`, () => {
  const named = RETRO_COMMANDS.match(/engine:agent-run`, with the commands (.+?);/)?.[1]
    .split(/, | and /)
  expect(named).toEqual([`note`, `link`, `push`, `lesson`])
  expect(RETRO_ALLOW.filter((rule) => rule.includes(`engine:agent-run`)))
    .toEqual(named!.map((command) => `Bash(deno task engine:agent-run ${command}:*)`))
})

Deno.test(`the retro's brief names the new engine's tables as today's source, every lesson kind and both repositories`, async () => {
  const template = await Deno.readTextFile(`libs/server/engine-lessons/${RETRO_TEMPLATE}`)
  const brief = retroBrief(
    fillInstall(template, `/opt/ringmaster`).replaceAll(DEPLOYED_PLACE, `The live commit.`),
    { database: `installed database`, state: `/state/runs`, commands: RETRO_COMMANDS },
    KINDS,
  )
  expect(brief).toContain(`installed database`)
  expect(brief).not.toContain(`{{`)
  for (const table of [`runs`, `run_events`, `queue_items`, `tick_load_holds`, `tick_red_mains`]) {
    expect(brief).toContain(`\`${table}\``)
  }
  for (
    const view of [`v_goal`, `v_output`, `v_slow_steps`, `v_waste`, `v_stalls`, `v_tool_stats`]
  ) {
    expect(brief).toContain(`\`${view}\``)
  }
  // A frozen table is named only in the sentence that calls it history.
  const frozen = /`engine_(runs|queue|lessons|load_holds|red_mains)`/
  const lines = brief.split(/(?<=\.)\s+/).filter((sentence) => frozen.test(sentence))
  expect(lines.length).toBe(1)
  expect(lines[0]).toContain(`frozen at the switch`)
  expect(brief).toContain(`summed over that kind's \`minutes\` in \`lessons\``)
  for (const [kind, meaning] of Object.entries(LESSON_KINDS)) {
    expect(brief).toContain(`- \`${kind}\`: ${meaning}`)
  }
  for (const repo of [`acme/issuemill`, `acme/ringmaster-prototype`]) {
    expect(brief).toContain(`gh pr list -R ${repo} --state merged`)
  }
  expect(brief).toContain(`gh issue list -R acme/issuemill --state open`)
  expect(brief).toContain(`\`-R acme/ringmaster-prototype\``)
  expect(brief).toContain(`acme/issuemill at \`p1-tooling\``)
  expect(brief).toContain(`deno task engine:issue close <n> -R acme/issuemill <<'EOF'`)
  expect(/gh issue (create|comment|close)/.test(brief)).toBe(false)
  expect(brief).not.toMatch(/shadow/i)
})

Deno.test(`the retro's brief names the repositories by their names after the rename`, async () => {
  const template = await Deno.readTextFile(`libs/server/engine-lessons/${RETRO_TEMPLATE}`)
  // ringmaster-next became ringmaster, now issuemill, whose old name GitHub's search does not
  // follow; the old engine's repository is the prototype.
  expect(template.match(/\{\{owner\}\}\/ringmaster(?!-prototype\b)\S*/g)).toBeNull()
  expect(template.includes(`{{owner}}/issuemill`)).toBe(true)
  expect(template.includes(`archived, so it is read only`)).toBe(true)
})

Deno.test(`the retro's brief posts every issue body on standard input, never inline`, async () => {
  const template = await Deno.readTextFile(`libs/server/engine-lessons/${RETRO_TEMPLATE}`)
  // Booleans, so a failure does not print the whole brief.
  const has = (text: string) => template.includes(text)
  expect(
    has(`deno task engine:issue create -R {{owner}}/issuemill --title "<t>" --label <l> <<'EOF'`),
  ).toBe(true)
  expect(has(`deno task engine:issue comment <n> -R {{owner}}/issuemill <<'EOF'`)).toBe(true)
  expect(has(`--body-file -`)).toBe(false)
  expect(has(`inline in single quotes`)).toBe(false)
  expect(has(`--body '`)).toBe(false)
})

Deno.test(`every post command the retro's brief names is allowed and, with a multi-line body, not refused by the read runs' guard`, async () => {
  const template = await Deno.readTextFile(`libs/server/engine-lessons/${RETRO_TEMPLATE}`)
  const brief = retroBrief(
    fillInstall(template, `/opt/ringmaster`),
    { database: `installed database`, state: `/state/runs`, commands: RETRO_COMMANDS },
    KINDS,
  )
  const commands = /`(deno task engine:issue [^`]*-R [^`]*)`/g
  const posts = [...brief.matchAll(commands)]
    .map((match) => `${match[1]}\n<!-- agent -->\n## In short\nThe tick waits.\nEOF`)
  expect(posts.filter((post) => post.includes(` create `)).length).toBeGreaterThan(0)
  expect(posts.filter((post) => post.includes(` comment `)).length).toBeGreaterThan(0)
  expect(posts.filter((post) => post.includes(` close `)).length).toBeGreaterThan(0)
  // Claude Code's rules: `Bash(<prefix>:*)` allows a command that starts with the prefix, and
  // `Bash(<glob>)` refuses one the whole glob matches, `*` standing for any text.
  const prefixes = RETRO_ALLOW.filter((rule) => rule.endsWith(`:*)`))
    .map((rule) => rule.slice(`Bash(`.length, -`:*)`.length))
  const refusals = SECRET_READS.filter((rule) => rule.startsWith(`Bash(`))
    .map((rule) => rule.slice(`Bash(`.length, -1).split(`*`).map(RegExp.escape).join(`.*`))
    .map((glob) => new RegExp(`^${glob}$`, `s`))
  expect(refusals.length).toBe(3)
  for (const post of posts) {
    expect({ post, allowed: prefixes.some((prefix) => post.startsWith(prefix)) })
      .toEqual({ post, allowed: true })
    expect({ post, refusedBy: refusals.filter((glob) => glob.test(post)).map(String) })
      .toEqual({ post, refusedBy: [] })
  }
})

Deno.test(`engine:issue accepts the repository of every post command in the retro's brief under a renamed registry`, async () => {
  const template = await Deno.readTextFile(`libs/server/engine-lessons/${RETRO_TEMPLATE}`)
  const brief = retroBrief(
    fillInstall(template, `/opt/ringmaster`),
    { database: `installed database`, state: `/state/runs`, commands: RETRO_COMMANDS },
    KINDS,
  )
  const posts = [...brief.matchAll(/`deno task engine:issue (\w+) [^`]*-R (\S+)[^`]*`/g)]
  expect(new Set(posts.map(([, action]) => action)))
    .toEqual(new Set([`create`, `comment`, `close`]))
  const deps: IssueCliDeps = {
    repos: () => Promise.resolve([`acme/ringmaster`]),
    currentNames: (repos) =>
      Promise.resolve(repos.map((repo) => repo === `acme/ringmaster` ? `acme/issuemill` : repo)),
    readStdin: () => Promise.resolve(new TextEncoder().encode(`<!-- agent -->\nThe tick waits.\n`)),
    scan: () => Promise.resolve(true),
    exec: () => Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` }),
  }
  for (const [, action, repo] of posts) {
    const words = action === `create` ? [action, `--title`, `t`] : [action, `7`]
    const { body } = await issueCli([...words, `-R`, repo], deps)
    expect({ action, repo, body }).toEqual({ action, repo, body: { success: true, output: `` } })
  }
})
