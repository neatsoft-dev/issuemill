import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import type { FileSystemPort } from "@spy4x/platform/server"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { RunMode } from "@domain/engine"
import { claudeArgs, HEADLESS_RULE, hookSettings, UNUSABLE_TOOLS } from "./claude-args.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import {
  fillInstall,
  type Harness,
  harnessDir,
  INSTALL_PLACE,
  MEMORY_PLACE,
  OWNER_PLACE,
  readHarness,
  rulesThenBrief,
  SHIPPED_HARNESS_DIR,
  WOODPECKER_PLACE,
} from "./harness.ts"
import { LEAD_BRIEF_FILE } from "@server/engine-queue/+lib.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { RUN as SAMPLE } from "./testing/sample.ts"

const RUN = { ...SAMPLE, account: `team-2` }

const FLAG = `/state/runs/id/stop`
const MESSAGES = `/state/runs/id/messages`
const LEAD = { ...RUN, mode: RunMode.Lead, model: `opus`, effort: `medium` }
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]
const env = (value?: string) => ({
  get: (name: string) => name === `ENGINE_HARNESS` ? value : undefined,
})

/**
 * A file system holding exactly `files` and the symbolic links `links`, by absolute path. Like the
 * runtime's, it lists a link as neither a file nor a folder, and a missing folder as empty.
 */
function fakeFs(
  files: Record<string, string>,
  links: string[] = [],
): Pick<FileSystemPort, `readDir` | `readText`> {
  return {
    readText: (path) => Promise.resolve(files[path] ?? null),
    readDir(path) {
      const prefix = `${path}/`
      const listed = (paths: string[], isFile: boolean) =>
        paths.filter((file) => file.startsWith(prefix)).map((file) => ({
          name: file.slice(prefix.length),
          isFile,
          isDirectory: false,
          isSymlink: !isFile,
        }))
      return Promise.resolve([...listed(Object.keys(files), true), ...listed(links, false)])
    },
  }
}

const AGENT =
  `---\nname: checker\ndescription: Checks things\ntools: Read, Grep\n---\n\nCheck it.\n`

/**
 * The briefs a run's text starts from: the lead's, the planner's, the retro's, the chats' and the
 * direction review's.
 */
const BRIEFS = [
  `../engine-queue/lead-brief.md`,
  `../engine-queue/plan-brief.md`,
  `../engine-lessons/retro-brief.md`,
  `./chat-brief.md`,
  `./chat-follow-up.md`,
  `./chat-general.md`,
  `../engine-review/direction-brief.md`,
].map((path) => fromFileUrl(new URL(path, import.meta.url)))

/** The page of rules by kind of change that the lead brief sends a lead to. */
const LEAD_BRIEF_PAGE = new URL(`../../../docs/engine-lead-brief.md`, import.meta.url)
/** Every kind of change the page holds rules for, as its items title them. */
const LEAD_BRIEF_KINDS = [
  `A \`design\` issue`,
  `A flaky test`,
  `An end-to-end test`,
  `A port, a parser or decision logic`,
  `A screen`,
  `A change a person sees`,
  `Focus, keyboard, form validation, overflow or layout`,
  `Code moved into another process`,
  `A demo video`,
  `A change that uses a shared library`,
  `A library bump`,
  `A generated file, a size budget or a renamed test`,
  `A library child`,
  `A library proposal`,
  `A new member of an exported \`ts-libs\` or \`preact-components\` type`,
]

Deno.test(`an unset or empty ENGINE_HARNESS picks the shipped harness`, () => {
  expect(harnessDir(env())).toBe(SHIPPED_HARNESS_DIR)
  expect(harnessDir(env(` `))).toBe(SHIPPED_HARNESS_DIR)
  expect(harnessDir(env(`shipped`))).toBe(SHIPPED_HARNESS_DIR)
})

Deno.test(`ENGINE_HARNESS=machine passes no harness`, () => {
  expect(harnessDir(env(`machine`))).toBeNull()
})

Deno.test(`ENGINE_HARNESS names a folder of the installation's own by its absolute path`, () => {
  expect(harnessDir(env(`/srv/my-harness/`))).toBe(`/srv/my-harness`)
})

Deno.test(`a relative path or any other ENGINE_HARNESS value stops the engine`, () => {
  for (const value of [`harness`, `./harness`, `Machine`, `~/harness`, `/a\nb`]) {
    expect(() => harnessDir(env(value))).toThrow(`ENGINE_HARNESS must be`)
  }
})

Deno.test(`the machine's own setup starts claude with no harness arguments, only the headless rule`, () => {
  expect(claudeArgs(LEAD, FLAG, MESSAGES, null)).toEqual([
    `claude-as`,
    `team-2`,
    `-p`,
    `--output-format`,
    `stream-json`,
    `--verbose`,
    `--json-schema`,
    JSON.stringify(RESULT_JSON_SCHEMA),
    `--model`,
    `opus`,
    `--effort`,
    `medium`,
    `--max-turns`,
    `3`,
    `--max-budget-usd`,
    `0.5`,
    `--name`,
    `sample`,
    `--session-id`,
    RUN.id,
    `--settings`,
    JSON.stringify(hookSettings(FLAG, MESSAGES)),
    `--permission-mode`,
    `bypassPermissions`,
    `--disallowedTools`,
    ...UNUSABLE_TOOLS,
    `--append-system-prompt`,
    HEADLESS_RULE,
  ])
})

Deno.test(`a lead run on the shipped harness gets its agents, its rules file and the headless rule`, async () => {
  const harness = await readHarness(SHIPPED_HARNESS_DIR, runtimeFileSystem)
  const args = claudeArgs(LEAD, FLAG, MESSAGES, harness)
  expect(after(args, `--append-system-prompt-file`)).toBe(`${SHIPPED_HARNESS_DIR}/rules.md`)
  expect(after(args, `--append-system-prompt`)).toBe(HEADLESS_RULE)
  const agents = JSON.parse(after(args, `--agents`))
  expect(Object.keys(agents).sort()).toEqual([`implementer`, `reviewer`])
  expect(agents.reviewer.description).toContain(`reviewer`)
  expect(agents.reviewer.prompt).toContain(`VERDICT: pass`)
  expect(agents.reviewer.tools).toContain(`Bash`)
  expect(agents.implementer.disallowedTools).toEqual([`Agent`])
})

Deno.test(`the shipped rules define every skill and agent the lead brief names`, async () => {
  const rules = await runtimeFileSystem.readText(`${SHIPPED_HARNESS_DIR}/rules.md`)
  for (const heading of [`## git-flow`, `## issues`, `## tests`, `## wave`, `## shared-libs`]) {
    expect(rules).toContain(`\n${heading}\n`)
  }
  expect(rules).toContain(`<!-- gate-passed <full head commit> -->`)
})

Deno.test(`the shipped rules give one parseable Issuemill origin for incidental issues`, async () => {
  const rules = await Deno.readTextFile(`${SHIPPED_HARNESS_DIR}/rules.md`)
  const examples = [...rules.matchAll(/<!-- issue-origin (.+?) -->/g)]
  const fix = `Give one hidden JSON issue-origin example for incidental issues in harness/rules.md.`
  expect(examples, fix).toHaveLength(1)
  expect(JSON.parse(examples[0][1]), fix).toEqual({
    v: 1,
    provider: `unknown`,
    model: `unknown`,
    effort: `unknown`,
    actor: `issuemill`,
    trigger: `incidental`,
    why: expect.stringMatching(/\S/),
  })
})

Deno.test(`a write run gets the harness, and a read or planning run never does`, () => {
  const harness: Harness = { agents: {}, rulesFile: `/h/rules.md`, rules: `# Rules\n` }
  expect(claudeArgs({ ...LEAD, mode: RunMode.Write }, FLAG, MESSAGES, harness))
    .toContain(`--agents`)
  for (const mode of [RunMode.Read, RunMode.Plan]) {
    const args = claudeArgs({ ...RUN, mode }, FLAG, MESSAGES, harness)
    expect(args).not.toContain(`--agents`)
    expect(args).not.toContain(`--append-system-prompt-file`)
  }
})

Deno.test(`a folder of the installation's own passes its own agents and rules`, async () => {
  const dir = `/srv/my-harness`
  const fs = fakeFs({ [`${dir}/rules.md`]: `# Mine\n`, [`${dir}/agents/checker.md`]: AGENT })
  const harness = await readHarness(harnessDir(env(dir))!, fs)
  const args = claudeArgs(LEAD, FLAG, MESSAGES, harness)
  expect(after(args, `--append-system-prompt-file`)).toBe(`${dir}/rules.md`)
  expect(harness.rules).toBe(`# Mine\n`)
  expect(JSON.parse(after(args, `--agents`))).toEqual({
    checker: { description: `Checks things`, tools: [`Read`, `Grep`], prompt: `Check it.` },
  })
})

Deno.test(`an agent without a rules flag reads the rules, a line that ends them, then the brief`, () => {
  const prompt = rulesThenBrief(`# Rules\n\nReview first.\n`, `# Brief\n\nFix it.`)
  expect(prompt).toBe(
    `# Rules\n\nReview first.\n\n---\n\nThe rules end here. Your brief follows.\n\n# Brief\n\nFix it.`,
  )
})

Deno.test(`a harness folder without rules, without agents or with a broken agent fails`, async () => {
  const dir = `/srv/h`
  await expect(readHarness(dir, fakeFs({}))).rejects.toThrow(`has no rules.md`)
  const unreadable = {
    ...fakeFs({ [`${dir}/rules.md`]: `x` }),
    readDir: () => Promise.reject(new Error(`no folder`)),
  }
  await expect(readHarness(dir, unreadable)).rejects.toThrow(`has no agents folder`)
  const broken = { [`${dir}/rules.md`]: `x`, [`${dir}/agents/a.md`]: `no front matter` }
  await expect(readHarness(dir, fakeFs(broken))).rejects.toThrow(`a.md`)
  const twice = {
    [`${dir}/rules.md`]: `x`,
    [`${dir}/agents/a.md`]: AGENT,
    [`${dir}/agents/b.md`]: AGENT,
  }
  await expect(readHarness(dir, fakeFs(twice))).rejects.toThrow(`name checker`)
})

Deno.test(`an agent file that is a symbolic link fails, naming the file`, async () => {
  const dir = `/srv/h`
  const files = { [`${dir}/rules.md`]: `x`, [`${dir}/agents/checker.md`]: AGENT }
  await expect(readHarness(dir, fakeFs(files, [`${dir}/agents/linked.md`])))
    .rejects.toThrow(`the agent file linked.md in ${dir}/agents is not a regular file`)
})

Deno.test(`a harness whose agents folder is missing, empty or holds no .md file fails`, async () => {
  const dir = `/srv/h`
  const rules = { [`${dir}/rules.md`]: `x` }
  await expect(readHarness(dir, fakeFs(rules))).rejects.toThrow(`has no agent files`)
  const notes = { ...rules, [`${dir}/agents/notes.txt`]: AGENT }
  await expect(readHarness(dir, fakeFs(notes))).rejects.toThrow(`has no agent files`)
})

Deno.test(`a missing harness folder fails`, async () => {
  await expect(readHarness(`/nonexistent/harness`, runtimeFileSystem)).rejects.toThrow()
})

Deno.test(`the install place in a brief is filled with the installation's folder`, async () => {
  const brief = await runtimeFileSystem.readText(BRIEFS[0])
  expect(brief).toContain(INSTALL_PLACE)
  const filled = fillInstall(brief!, `/opt/ringmaster`)
  expect(filled).not.toContain(INSTALL_PLACE)
  expect(filled).toContain(`/opt/ringmaster/infra/scripts/engine-agent-run.ts`)
})

Deno.test(`the owner and memory places are filled from the installation's settings`, () => {
  const filled = fillInstall(`${OWNER_PLACE}/ringmaster and ${MEMORY_PLACE}`, `/opt/ringmaster`)
  expect(filled).toBe(`acme/ringmaster and acme/memory`)
})

Deno.test(`the lead brief's watch address names the installation's Woodpecker, or a stand-in without one`, async () => {
  const brief = await Deno.readTextFile(LEAD_BRIEF_FILE)
  expect(brief).toContain(`"${WOODPECKER_PLACE}/repos/<id>/pipeline/<n>"`)
  expect(fillInstall(brief)).toContain(`"https://ci.example.com/repos/<id>/pipeline/<n>"`)
  setInstall({ ...TEST_INSTALL, woodpeckerUrl: null })
  try {
    expect(fillInstall(brief)).toContain(`"https://<your Woodpecker>/repos/<id>/pipeline/<n>"`)
  } finally {
    setInstall(TEST_INSTALL)
  }
})

Deno.test(`the lead brief links issues only for a needed result, not the same source module`, async () => {
  const brief = fillInstall(await Deno.readTextFile(LEAD_BRIEF_FILE))
  const steps = [...brief.matchAll(/`agent-run link ([^<\s`]+) --blocked-by ([^<\s`]+)`/g)]
  expect(steps).toHaveLength(2)
  const [[, first, a], [, second, b]] = steps
  expect(first).toBe(second)
  expect(new Set([first, a, b]).size).toBe(3)
  expect(brief).not.toContain(`agent-run link <later> --blocked-by <earlier>`)
  expect(brief).toContain(`agent-run link <new> --blocked-by <open>`)
  expect(brief).toContain(`Step of <owner/repo#n>`)
  expect(brief).not.toContain(`changing the same source module`)
  expect(brief).toContain(`code, data or`)
  expect(brief).toContain(`decision`)
})

Deno.test(`the lead brief merges origin/main before review only in four cases and always runs engine-facts`, async () => {
  const brief = await Deno.readTextFile(LEAD_BRIEF_FILE)
  const normalized = brief.replace(/\s+/g, ` `)
  expect(normalized).not.toContain(`Right before each review round, merge \`origin/main\``)
  expect(normalized).toContain(`only on a conflict`)
  expect(normalized).toContain(`a file \`origin/main\` also changed`)
  expect(normalized).toContain(`a red check fixed on \`origin/main\``)
  expect(normalized).toContain(`generator input, generated file or size-budgeted artifact`)
  expect(normalized).toContain(
    `Always push and run \`engine-facts <pr> <facts-file> --worktree <the PR's worktree>\` until exit 0 before any reviewer`,
  )
})

Deno.test(`the lead brief stays within 18,000 characters, because every turn of every run re-reads it`, async () => {
  const brief = await Deno.readTextFile(LEAD_BRIEF_FILE)
  expect(brief.length).toBeLessThanOrEqual(18_000)
})

Deno.test(`#3527 the lead brief tells leads to add Refs for a PR repairing a red default branch for another issue`, async () => {
  const brief = await Deno.readTextFile(LEAD_BRIEF_FILE)
  expect(brief).toMatch(/Refs #<[^>]+>.*red|red.*Refs #<[^>]+>/i)
})

Deno.test(`the lead brief sends a lead to the installation's page of rules by kind of change`, async () => {
  const brief = fillInstall(await Deno.readTextFile(LEAD_BRIEF_FILE), `/opt/ringmaster`)
  expect(brief).toContain(`/opt/ringmaster/docs/engine-lead-brief.md\`,\n"By kind of change"`)
  const page = await runtimeFileSystem.readText(fromFileUrl(LEAD_BRIEF_PAGE))
  expect(page).toContain(`\n## By kind of change\n`)
  const kindsSection = page!.split(`\n## By kind of change\n`)[1].split(`\n## `)[0]
  const kindsSentence = brief.split(`The issue is one of these kinds`)[1].split(`\n#`)[0]
    .replace(/\s+/g, ` `)
  for (const kind of LEAD_BRIEF_KINDS) {
    expect({ kind, onPage: kindsSection.includes(`\n- **${kind}`) })
      .toEqual({ kind, onPage: true })
    expect({ kind, inBrief: kindsSentence.includes(`${kind[0].toLowerCase()}${kind.slice(1)}`) })
      .toEqual({ kind, inBrief: true })
  }
})

Deno.test(`the lead brief sends leads to the Checks lines rules for engine:facts`, async () => {
  const brief = fillInstall(await Deno.readTextFile(LEAD_BRIEF_FILE), `/opt/ringmaster`)
  expect(brief).toContain(`"Checks lines for engine:facts"`)
  expect(brief).toContain(`/opt/ringmaster/docs/engine-lead-brief.md`)
  expect(brief).not.toContain(`Each "What changed" or "Checks" bullet ends with`)
  expect(brief).not.toContain(`run the guards task and the check`)

  const page = (await runtimeFileSystem.readText(fromFileUrl(LEAD_BRIEF_PAGE)))!
  expect(page).toContain(`\n## Checks lines for engine:facts\n`)
  const section = page.split(`\n## Checks lines for engine:facts\n`)[1].split(`\n## `)[0]
  const commands = [
    `deno test`,
    `deno lint`,
    `deno check`,
    `deno fmt --check`,
    `deno task`,
    `go test`,
    `go vet`,
    `cargo test`,
    `cargo check`,
    `cargo clippy`,
    `npm test`,
    `pytest`,
    `ruff check`,
    `ruff format --check`,
    `tsc --noEmit`,
    `vitest run`,
    `bun run`,
    `bun test`,
    `oxlint`,
    `dprint check`,
  ]
  for (const command of commands) {
    expect({ command, present: section.includes(command) }).toEqual({ command, present: true })
  }
  expect(section).toContain(`(fact: none)`)
  expect(section).toContain(`"What changed"`)
  expect(section).toContain(`180 seconds`)
  expect(section).toContain(`50 minutes`)
  expect(section).toContain(`test:integration`)
  expect(section).toContain(`outside "Checks"`)
  expect(section).toContain(`once through \`engine-facts\``)
})

Deno.test(`the deploy copies every file a brief names under the install`, async () => {
  const root = new URL(`../../../`, import.meta.url)
  const read = (path: string) => runtimeFileSystem.readText(fromFileUrl(new URL(path, root)))
  const listed = new Set((await read(`infra/deploy/include.txt`))!.split(`\n`))
  // The deploy writes this file on the server itself, from the env file it was given.
  const WRITTEN_BY_DEPLOY = `infra/envs/.env`
  const named = new Set<string>()
  for (const brief of BRIEFS) {
    const text = (await runtimeFileSystem.readText(brief))!
    for (const [, path] of text.matchAll(/\{\{install\}\}\/([A-Za-z0-9_./-]+)/g)) {
      named.add(path.replace(/\.$/, ``))
    }
  }
  expect(named.size).toBeGreaterThan(0)
  for (const path of named) {
    if (path === WRITTEN_BY_DEPLOY) continue
    // A path outside this test's read grant fails here, loudly: widen the grant in
    // infra/scripts/test.ts.
    expect({ path, exists: await read(path) !== null }).toEqual({ path, exists: true })
    const parts = path.split(`/`)
    const folders = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join(`/`))
    const covered = folders.some((folder) => listed.has(`${folder}/***`)) ||
      [...folders.map((folder) => `${folder}/`), path].every((line) => listed.has(line))
    expect({ path, deployed: covered }).toEqual({ path, deployed: true })
  }
})

Deno.test(`no shipped brief or harness file names a path of one machine or its owner`, async () => {
  const harnessFiles = [
    `${SHIPPED_HARNESS_DIR}/rules.md`,
    `${SHIPPED_HARNESS_DIR}/agents/reviewer.md`,
    `${SHIPPED_HARNESS_DIR}/agents/implementer.md`,
  ]
  for (const file of [...BRIEFS, ...harnessFiles]) {
    const text = await runtimeFileSystem.readText(file)
    expect(text).not.toBeNull()
    for (const owned of [`$HOME/apps`, `/home/`, `/srv`]) {
      expect({ file, has: text!.includes(owned) }).toEqual({ file, has: false })
    }
  }
  for (const file of harnessFiles) {
    const text = await runtimeFileSystem.readText(file)
    expect({ file, has: text!.includes(`acme`) }).toEqual({ file, has: false })
  }
})
