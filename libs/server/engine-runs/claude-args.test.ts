import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import {
  claudeArgs,
  deadlineWrapText,
  fetchHookCommand,
  filingHookCommand,
  handoffText,
  HEADLESS_RULE,
  hookSettings,
  messageHookCommand,
  READ_RUN_REFUSED,
  UNUSABLE_TOOLS,
} from "./claude-args.ts"
import { RESULT_JSON_SCHEMA } from "./answer.ts"
import { AGE_KEY, RunMode } from "@domain/engine"
import { dirname } from "@std/path"
import { RUN as SAMPLE } from "./testing/sample.ts"
import { reviewAllow } from "@server/engine-review/+lib.ts"

const RUN = { ...SAMPLE, account: `team-2` }

const FLAG = `/state/runs/id/stop`
const MESSAGES = `/state/runs/id/messages`
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

Deno.test(`a read run cannot write or read env files: dontAsk, no prompts, those refused`, () => {
  const args = claudeArgs(RUN, FLAG, MESSAGES, null)
  expect(after(args, `--permission-mode`)).toBe(`dontAsk`)
  expect(after(args, `--permission-prompts`)).toBe(`none`)
  expect(args.slice(args.indexOf(`--disallowedTools`) + 1)).toEqual([...READ_RUN_REFUSED])
  expect(args.slice(args.indexOf(`--allowedTools`) + 1, args.indexOf(`--disallowedTools`)))
    .toEqual(RUN.allow)
  expect(args).not.toContain(`bypassPermissions`)
})

Deno.test(`a read run is refused the write tools, every .env file, the age key's folder and sending a file as a body`, () => {
  const refused = claudeArgs(RUN, FLAG, MESSAGES, null).slice(-READ_RUN_REFUSED.length)
  expect(refused).toEqual([
    `Edit`,
    `Write`,
    `NotebookEdit`,
    `Read(**/.env)`,
    `Read(**/.env.*)`,
    `Read(//**/.env)`,
    `Read(//**/.env.*)`,
    `Read(**/${dirname(AGE_KEY)}/**)`,
    `Read(//**/${dirname(AGE_KEY)}/**)`,
    `Bash(* --body-file*)`,
    `Bash(* -F*)`,
    `Bash(* --recover*)`,
  ])
})

Deno.test(`only a read run whose one edit rule is its own folder may edit, and nothing else is lifted`, () => {
  const refused = (allow: string[], mode = RunMode.Read) => {
    const args = claudeArgs({ ...RUN, allow, mode }, FLAG, MESSAGES, null)
    return args.slice(args.indexOf(`--disallowedTools`) + 1)
  }
  expect(refused([`Read(./**)`, `Edit(./**)`]))
    .toEqual(READ_RUN_REFUSED.map((rule) => rule === `Edit` ? `Edit(**/.*)` : rule))
  for (const rule of [`Edit`, `Edit(//**)`, `Edit(~/**)`, `Edit(../**)`, `Write(./**)`]) {
    expect(refused([rule])).toEqual([...READ_RUN_REFUSED])
    if (rule.startsWith(`Edit`)) {
      expect(refused([`Edit(./**)`, rule])).toEqual([...READ_RUN_REFUSED])
    }
  }
  expect(refused([`Edit(./**)`], RunMode.Plan)).toEqual([...READ_RUN_REFUSED])
})

Deno.test(`a run held to its own folder gets only those tools, and nothing of the machine's own settings`, () => {
  const args = (allow: string[], mode = RunMode.Read) =>
    claudeArgs({ ...RUN, allow, mode }, FLAG, MESSAGES, null)
  const writing = args([`Read(./**)`, `Grep(./**)`, `Glob(./**)`, `Edit(./**)`])
  expect(after(writing, `--tools`)).toBe(`Read,Grep,Glob,Edit`)
  expect(after(writing, `--setting-sources`)).toBe(``)
  expect(writing).toContain(`--strict-mcp-config`)
  expect(after(args([`Read(./**)`]), `--tools`)).toBe(`Read`)
  for (const allow of [[], [`Read(./**)`, `Bash(gh pr view:*)`], [`Read`], [`Write(./**)`]]) {
    for (const flag of [`--tools`, `--setting-sources`, `--strict-mcp-config`]) {
      expect(args(allow)).not.toContain(flag)
    }
  }
  expect(args([`Read(./**)`], RunMode.Write)).not.toContain(`--setting-sources`)
})

Deno.test(`a read run allowed to fetch one host also gets the hook that holds it there, and no other run does`, () => {
  const allow = [`Read(./**)`, `WebFetch(domain:example.com)`]
  const plain = hookSettings(FLAG, MESSAGES)
  const settings = (run: Partial<typeof RUN>) =>
    JSON.parse(after(claudeArgs({ ...RUN, ...run }, FLAG, MESSAGES, null), `--settings`))
  expect(settings({ allow })).toEqual({
    hooks: {
      ...plain.hooks,
      PreToolUse: [{
        matcher: `WebFetch`,
        hooks: [{ type: `command`, command: fetchHookCommand([`example.com`]) }],
      }],
    },
  })
  expect(settings({ allow: [`Read(./**)`] })).toEqual(plain)
  expect(settings({ allow, mode: RunMode.Write })).toEqual(plain)
})

Deno.test(`a read run with a review's filing rules gets the hook that holds filing to their repositories, and no other run does`, () => {
  const plain = hookSettings(FLAG, MESSAGES)
  const settings = (run: Partial<typeof RUN>) =>
    JSON.parse(after(claudeArgs({ ...RUN, ...run }, FLAG, MESSAGES, null), `--settings`)).hooks
  const allow = [
    `Bash(gh issue create --repo globex/* *)`,
    `Bash(gh issue comment --repo globex/* *)`,
    `Bash(gh issue create --repo acme/widgets *)`,
    `Bash(gh issue comment --repo acme/widgets *)`,
  ]
  const command = filingHookCommand([`globex/*`, `acme/widgets`])
  const filing = { matcher: `Bash`, hooks: [{ type: `command`, command }] }
  expect(settings({ allow })).toEqual({ ...plain.hooks, PreToolUse: [filing] })
  const both = settings({ allow: [...allow, `WebFetch(domain:example.com)`] })
  expect(both.PostToolUse).toEqual(plain.hooks.PostToolUse)
  expect(both.PreToolUse).toEqual([
    {
      matcher: `WebFetch`,
      hooks: [{ type: `command`, command: fetchHookCommand([`example.com`]) }],
    },
    filing,
  ])
  const daily = settings({ allow: reviewAllow(`seed`) })
  expect(daily).toEqual({
    ...plain.hooks,
    PreToolUse: [{
      matcher: `Bash`,
      hooks: [{ type: `command`, command: filingHookCommand([`acme/seed`]) }],
    }],
  })
  const reads = [`Bash(gh issue list:*)`, `Bash(gitleaks stdin --redact)`]
  expect(settings({ allow: reads })).toEqual(plain.hooks)
  for (const mode of [RunMode.Write, RunMode.Lead, RunMode.Plan]) {
    expect(settings({ allow, mode })).toEqual(plain.hooks)
  }
})

Deno.test(`a read run with nothing allowed passes no allowed tools`, () => {
  expect(claudeArgs({ ...RUN, allow: [] }, FLAG, MESSAGES, null)).not.toContain(`--allowedTools`)
})

Deno.test(`a read run with no tools gets an empty --tools list, no settings or MCP and still the refused tools`, () => {
  const args = claudeArgs({ ...RUN, allow: [], noTools: true }, FLAG, MESSAGES, null)
  expect(after(args, `--tools`)).toBe(``)
  expect(args[args.indexOf(`--tools`) + 2]).toMatch(/^--/)
  expect(after(args, `--setting-sources`)).toBe(``)
  expect(args).toContain(`--strict-mcp-config`)
  expect(args.slice(args.indexOf(`--disallowedTools`) + 1)).toEqual([...READ_RUN_REFUSED])
  expect(args).not.toContain(`--add-dir`)
})

const IMAGE_DIR = `/state/runs/id`

Deno.test(`a read run with an image adds its run folder and keeps its tools`, () => {
  const args = claudeArgs({ ...RUN, allow: [], imageDir: IMAGE_DIR }, FLAG, MESSAGES, null)
  expect(after(args, `--add-dir`)).toBe(IMAGE_DIR)
  expect(args[args.indexOf(`--add-dir`) + 2]).toMatch(/^--/)
  expect(args).not.toContain(`--tools`)
  expect(args.slice(args.indexOf(`--disallowedTools`) + 1)).toEqual([...READ_RUN_REFUSED])
})

Deno.test(`a no-tools run with an image gets Read alone, its run folder and no checkout`, () => {
  const run = { ...RUN, allow: [], noTools: true, imageDir: IMAGE_DIR, cwd: `/home/u/apps/im` }
  const args = claudeArgs(run, FLAG, MESSAGES, null)
  expect(after(args, `--tools`)).toBe(`Read`)
  expect(args[args.indexOf(`--tools`) + 2]).toMatch(/^--/)
  expect(after(args, `--setting-sources`)).toBe(``)
  expect(args).toContain(`--strict-mcp-config`)
  expect(after(args, `--add-dir`)).toBe(IMAGE_DIR)
  expect(args.slice(args.indexOf(`--disallowedTools`) + 1)).toEqual([
    ...READ_RUN_REFUSED,
    `Read(//home/u/apps/im/**)`,
    `Read(~/.claude/projects/**)`,
  ])
})

Deno.test(`a write, lead or plan run ignores an image folder`, () => {
  for (const mode of [RunMode.Write, RunMode.Lead, RunMode.Plan]) {
    expect(claudeArgs({ ...RUN, mode, imageDir: IMAGE_DIR }, FLAG, MESSAGES, null))
      .not.toContain(`--add-dir`)
  }
})

Deno.test(`a read run without noTools, and any other run, passes no --tools`, () => {
  expect(claudeArgs({ ...RUN, allow: [] }, FLAG, MESSAGES, null)).not.toContain(`--tools`)
  expect(claudeArgs({ ...RUN, allow: [] }, FLAG, MESSAGES, null)).not.toContain(`--add-dir`)
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    expect(claudeArgs({ ...RUN, mode, noTools: true }, FLAG, MESSAGES, null))
      .not.toContain(`--tools`)
  }
})

Deno.test(`a write run bypasses permissions and refuses no tool but the unusable ones`, () => {
  const args = claudeArgs({ ...RUN, mode: RunMode.Write }, FLAG, MESSAGES, null)
  expect(after(args, `--permission-mode`)).toBe(`bypassPermissions`)
  expect(args).not.toContain(`dontAsk`)
})

Deno.test(`a planning run gets no tool and asks for no permission, whatever its other fields say`, () => {
  const plan = { ...RUN, mode: RunMode.Plan }
  for (const run of [plan, { ...plan, allow: [], noTools: true, imageDir: IMAGE_DIR }]) {
    const args = claudeArgs(run, FLAG, MESSAGES, null)
    expect(args.slice(args.indexOf(`--permission-mode`))).toEqual([
      `--permission-mode`,
      `dontAsk`,
      `--permission-prompts`,
      `none`,
      `--tools`,
      ``,
      `--setting-sources`,
      ``,
      `--strict-mcp-config`,
      `--disallowedTools`,
      ...READ_RUN_REFUSED,
    ])
    expect(args).not.toContain(`--allowedTools`)
    expect(args).not.toContain(`--append-system-prompt`)
  }
})

Deno.test(`a write or lead run leaves out the tools a headless run cannot use`, () => {
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    const args = claudeArgs({ ...RUN, mode }, FLAG, MESSAGES, null)
    expect(args.slice(args.indexOf(`--disallowedTools`) + 1, args.indexOf(`--disallowedTools`) + 3))
      .toEqual([...UNUSABLE_TOOLS])
    expect(UNUSABLE_TOOLS).toEqual([`Workflow`, `ScheduleWakeup`])
    expect(args[args.indexOf(`--disallowedTools`) + 3]).toMatch(/^--/)
    expect(args.filter((a) => a === `--disallowedTools`)).toHaveLength(1)
  }
  expect(claudeArgs(RUN, FLAG, MESSAGES, null)).not.toContain(`Workflow`)
})

Deno.test(`a write run without a harness is told to keep its subagents in the foreground`, () => {
  const args = claudeArgs({ ...RUN, mode: RunMode.Write }, FLAG, MESSAGES, null)
  expect(after(args, `--append-system-prompt`)).toBe(HEADLESS_RULE)
  expect(HEADLESS_RULE).toContain(`run_in_background: false`)
})

Deno.test(`every run that may start agents gets the headless rule, read runs do not`, () => {
  for (const mode of [RunMode.Write, RunMode.Lead]) {
    const args = claudeArgs({ ...RUN, mode }, FLAG, MESSAGES, null)
    expect(after(args, `--append-system-prompt`)).toBe(HEADLESS_RULE)
  }
  expect(claudeArgs(RUN, FLAG, MESSAGES, null)).not.toContain(`--append-system-prompt`)
})

Deno.test(`the run's limits, model and id reach claude`, () => {
  const args = claudeArgs(RUN, FLAG, MESSAGES, null)
  expect(args.slice(0, 6)).toEqual([
    `claude-as`,
    `team-2`,
    `-p`,
    `--output-format`,
    `stream-json`,
    `--verbose`,
  ])
  expect(after(args, `--model`)).toBe(`haiku`)
  expect(after(args, `--effort`)).toBe(`low`)
  expect(after(args, `--max-turns`)).toBe(`3`)
  expect(after(args, `--max-budget-usd`)).toBe(`0.5`)
  expect(after(args, `--session-id`)).toBe(RUN.id)
  expect(JSON.parse(after(args, `--json-schema`))).toEqual(RESULT_JSON_SCHEMA)
})

Deno.test(`a run that resumes another forks that session under its own id`, () => {
  const resumed = `0197a1b2-c3d4-7e5f-8a9b-000000000001`
  const args = claudeArgs({ ...RUN, resumeId: resumed }, FLAG, MESSAGES, null)
  expect(after(args, `--resume`)).toBe(resumed)
  expect(args).toContain(`--fork-session`)
  expect(after(args, `--session-id`)).toBe(RUN.id)
})

Deno.test(`a fresh run resumes no session`, () => {
  const args = claudeArgs(RUN, FLAG, MESSAGES, null)
  expect(args).not.toContain(`--resume`)
  expect(args).not.toContain(`--fork-session`)
})

Deno.test(`every run gets a PostToolUse hook that reads its own stop flag, unchanged`, () => {
  const args = claudeArgs(RUN, `/state/it's/stop`, `/state/it's/messages`, null)
  const settings = JSON.parse(after(args, `--settings`))
  expect(settings).toEqual(hookSettings(`/state/it's/stop`, `/state/it's/messages`))
  const [entry] = settings.hooks.PostToolUse
  expect(entry.matcher).toBe(`*`)
  expect(entry.hooks[0]).toEqual({
    type: `command`,
    command: `f='/state/it'\\''s/stop'; [ -e "$f" ] || exit 0; cat "$f" >&2; exit 2`,
  })
})

Deno.test(`every run gets a second PostToolUse hook that shows its own messages folder`, () => {
  const args = claudeArgs(RUN, FLAG, `/state/it's/messages`, null)
  const [entry] = JSON.parse(after(args, `--settings`)).hooks.PostToolUse
  expect(entry.hooks).toHaveLength(2)
  expect(entry.hooks[1]).toEqual({
    type: `command`,
    command: messageHookCommand(`/state/it's/messages`),
  })
  expect(entry.hooks[1].command).toMatch(/^d='\/state\/it'\\''s\/messages'; /)
})

Deno.test(`the wrap-up text names when it was asked and when the run is cut, and asks to park`, () => {
  const text = deadlineWrapText(
    new Date(`2026-11-12T11:45:00.000Z`),
    new Date(`2026-11-12T12:00:00.000Z`),
  )
  expect(text).toContain(`asked to wrap up at 2026-11-12T11:45:00.000Z.`)
  expect(text).toContain(`Start no new work.`)
  expect(text).toContain(`Commit and push the work in progress`)
  expect(text).toContain(`comment on the issue`)
  expect(text).toContain(`end with status parked and a full handoff`)
  expect(text).toContain(`The run is cut at 2026-11-12T12:00:00.000Z.`)
})

Deno.test(`the handoff text names the time and tells a lead to park and a subagent to go on`, () => {
  const text = handoffText(new Date(`2026-11-12T11:30:00.000Z`))
  expect(text).toContain(`This run passed 90 minutes at 2026-11-12T11:30:00.000Z.`)
  expect(text).toContain(`A subagent: ignore this and finish your task.`)
  expect(text).toContain(`start no new subagent or review round`)
  expect(text).toContain(`end\nwith status parked and a full handoff`)
})
