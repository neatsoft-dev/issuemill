import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { buildPlan, type Issue, type Milestone } from "../../libs/server/engine-queue/+lib.ts"
import {
  issueBody,
  issueTitle,
  LABELS,
  main,
  MARKER,
  mondayOf,
  PERMISSIONS,
  REPO,
} from "./website-numbers-issue.ts"

/** Wednesday 2026-12-02, 10:00 in the engine's zone (UTC+7). */
const NOW = new Date(`2026-12-02T03:00:00Z`)

const ok = (stdout: string): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

/** An open issue as `gh issue list` prints it. */
function listed(number: number, body: string, createdAt: string, login = `acme`) {
  return { number, body, author: { login }, createdAt }
}

const milestones: Milestone[] = [
  { number: 2, title: `Later`, due_on: `2027-02-01T00:00:00Z`, open_issues: 1, closed_issues: 0 },
  { number: 3, title: `Undated`, due_on: null, open_issues: 1, closed_issues: 0 },
  { number: 1, title: `Soon`, due_on: `2026-12-20T00:00:00Z`, open_issues: 1, closed_issues: 0 },
]

/** A fake `gh` answering the list and milestones, recording every call and each body it reads. */
function fakeGh(open: ReturnType<typeof listed>[], open_milestones = milestones) {
  const calls: string[][] = []
  const bodies = new Map<string, string>()
  const removed: string[] = []
  return {
    calls,
    removed,
    bodies,
    deps: {
      exec: (argv: string[]) => {
        calls.push(argv)
        if (argv[1] === `issue` && argv[2] === `list`) {
          return Promise.resolve(ok(JSON.stringify(open)))
        }
        if (argv[1] === `api`) return Promise.resolve(ok(JSON.stringify(open_milestones)))
        if (argv[1] === `issue` && argv[2] === `create`) {
          return Promise.resolve(ok(`https://github.com/${REPO}/issues/700\n`))
        }
        return Promise.resolve(ok(``))
      },
      writeTemp: (text: string) => {
        const path = `/tmp/fake-${bodies.size}/body.md`
        bodies.set(path, text)
        return Promise.resolve(path)
      },
      remove: (path: string) => {
        removed.push(path)
        return Promise.resolve()
      },
      now: () => NOW,
    },
  }
}

/** The value after `flag` in `argv`. */
const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]

Deno.test(`the website:numbers-issue task runs only gh and writes only its temporary body`, async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = config.tasks[`website:numbers-issue`].command.replace(/--env-file=\$\(.*?\) /, ``)
    .split(` `)
    .filter((word) => word.startsWith(`-`))
  expect(flags).toEqual([...PERMISSIONS])
  expect(flags).toEqual([`--no-prompt`, `-E`, `-W`, `--allow-run=gh`])
})

Deno.test(`the week is named by its Monday in the engine's zone`, () => {
  expect(mondayOf(NOW, `Asia/Ho_Chi_Minh`)).toBe(`2026-11-30`)
  expect(mondayOf(new Date(`2026-11-30T02:00:00Z`), `Asia/Ho_Chi_Minh`)).toBe(`2026-11-30`)
  // Sunday 23:30 UTC is already Monday in UTC+7.
  expect(mondayOf(new Date(`2026-11-29T17:30:00Z`), `Asia/Ho_Chi_Minh`)).toBe(`2026-11-30`)
  expect(mondayOf(new Date(`2026-11-29T16:30:00Z`), `Asia/Ho_Chi_Minh`)).toBe(`2026-11-23`)
})

Deno.test(`the body starts with the agent mark, the marker and the owner's request`, () => {
  const lines = issueBody(`2026-11-30`).split(`\n`)
  expect(lines.slice(0, 4)).toEqual([
    `<!-- agent -->`,
    `<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"weekly","why":"The website needs fresh weekly figures."} -->`,
    MARKER,
    `Asked for by the owner, 2026-12-01:`,
  ])
  const body = lines.join(`\n`)
  expect(body).toContain(`> I'm okay to share such numbers`)
  expect(body).toContain(`DB_HOST=127.0.0.1 DB_PORT=5442 deno task website:numbers`)
  for (const heading of [`In short`, `Why it matters`, `What I suggest`, `Done when`]) {
    expect(body).toContain(`## ${heading}`)
  }
})

Deno.test(`the body's steps copy the key and decrypt the env files before the numbers task`, () => {
  const body = issueBody(`2026-11-30`)
  const commands = [
    `deno run --allow-read --allow-write --allow-run=git ` +
    `<dotfiles>/tools/env-key-copy.ts`,
    `deno task env:decrypt`,
    `DB_HOST=127.0.0.1 DB_PORT=5442 deno task website:numbers`,
  ]
  const at = commands.map((command) => body.indexOf(`\`${command}\``))
  expect(at.every((index) => index >= 0)).toBe(true)
  expect(at).toEqual([...at].sort((a, b) => a - b))
  expect(body.match(/^\d+\. /gm)).toEqual([`1. `, `2. `, `3. `, `4. `, `5. `])
})

Deno.test(`creates the issue with both labels in the milestone due first when none is open`, async () => {
  const gh = fakeGh([listed(9, `unrelated`, `2026-11-01T00:00:00Z`)])
  const result = await main(gh.deps)
  expect(result).toEqual({
    success: true,
    output: { action: `created`, issue: `https://github.com/${REPO}/issues/700` },
  })
  const create = gh.calls.find((argv) => argv[1] === `issue` && argv[2] === `create`)!
  expect(after(create, `-R`)).toBe(REPO)
  expect(after(create, `--title`)).toBe(issueTitle(`2026-11-30`))
  expect(after(create, `--milestone`)).toBe(`Soon`)
  expect(create.filter((_, i) => create[i - 1] === `--label`)).toEqual([
    ...LABELS,
    `origin-review`,
  ])
  expect(gh.calls.find((argv) => argv[1] === `label`)).toEqual([
    `gh`,
    `label`,
    `create`,
    `origin-review`,
    `-R`,
    REPO,
    `--color`,
    `BFD4F2`,
    `--description`,
    `Filed by a daily or weekly review`,
  ])
  expect(create).not.toContain(`--body`)
  const path = after(create, `--body-file`)
  expect(gh.bodies.get(path)).toBe(issueBody(`2026-11-30`))
  expect(gh.removed).toEqual([path])
  expect(gh.calls.some((argv) => argv[2] === `edit`)).toBe(false)
})

Deno.test(`creates the issue without a milestone when none is open`, async () => {
  const gh = fakeGh([], [])
  await main(gh.deps)
  const create = gh.calls.find((argv) => argv[1] === `issue` && argv[2] === `create`)!
  expect(create).not.toContain(`--milestone`)
})

Deno.test(`edits the open refresh issue's title and body instead of opening a second`, async () => {
  const gh = fakeGh([listed(41, `<!-- agent -->\n${MARKER}\nold`, `2026-11-23T02:00:00Z`)])
  const result = await main(gh.deps)
  expect(result).toEqual({ success: true, output: { action: `edited`, issue: `${REPO}#41` } })
  expect(gh.calls.some((argv) => argv[1] === `issue` && argv[2] === `create`)).toBe(false)
  const edit = gh.calls.find((argv) => argv[2] === `edit`)!
  expect(edit[3]).toBe(`41`)
  expect(after(edit, `--title`)).toBe(issueTitle(`2026-11-30`))
  expect(gh.bodies.get(after(edit, `--body-file`))).toBe(
    issueBody(`2026-11-30`).replace(/^<!-- issue-origin .* -->\n/m, ``),
  )
  expect(after(edit, `--milestone`)).toBe(`Soon`)
  expect(gh.removed).toHaveLength(1)
})

Deno.test(`a weekly refresh keeps the original attribution on an existing issue`, async () => {
  const body = issueBody(`2026-11-23`).replace(`fresh weekly figures`, `updated figures`)
  expect(body).toContain(`updated figures`)
  const gh = fakeGh([listed(41, body, `2026-11-23T02:00:00Z`)])
  await main(gh.deps)
  const edit = gh.calls.find((argv) => argv[2] === `edit`)!
  expect(gh.bodies.get(after(edit, `--body-file`))).toBe(
    issueBody(`2026-11-30`).replace(`fresh weekly figures`, `updated figures`),
  )
})

Deno.test(`finds the issue by its marker, not its title, and only the owner's`, async () => {
  const gh = fakeGh([
    listed(5, `Refresh the website's numbers, week of 2026-11-23`, `2026-11-01T00:00:00Z`),
    listed(6, `${MARKER} copied by someone else`, `2026-11-02T00:00:00Z`, `stranger`),
  ])
  expect((await main(gh.deps)).output?.action).toBe(`created`)
})

Deno.test(`edits the oldest when two are open and warns about the other`, async () => {
  const gh = fakeGh([
    listed(52, `${MARKER} newer`, `2026-11-30T02:00:00Z`),
    listed(41, `${MARKER} older`, `2026-11-23T02:00:00Z`),
  ])
  const result = await main(gh.deps)
  expect(result.output?.issue).toBe(`${REPO}#41`)
  expect(result.output?.warning).toContain(`#52`)
  const edits = gh.calls.filter((argv) => argv[2] === `edit`)
  expect(edits.map((argv) => argv[3])).toEqual([`41`])
})

Deno.test(`answers a failed result and leaves no body file behind when gh fails`, async () => {
  const gh = fakeGh([])
  const exec = gh.deps.exec
  gh.deps.exec = (argv: string[]) => {
    if (argv[1] === `issue` && argv[2] === `create`) {
      gh.calls.push(argv)
      return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 401` })
    }
    return exec(argv)
  }
  const result = await main(gh.deps)
  expect(result.success).toBe(false)
  expect(result.error).toContain(`HTTP 401`)
  expect(gh.calls.filter((argv) => argv[1] === `issue` && argv[2] === `create`)).toHaveLength(1)
  expect(gh.removed).toHaveLength(1)
})

Deno.test(`retries create and edit without origin-review when GitHub refuses a label`, async () => {
  for (const open of [[], [listed(41, `<!-- agent -->\n${MARKER}\nold`, `2026-11-23T02:00:00Z`)]]) {
    const gh = fakeGh(open)
    const exec = gh.deps.exec
    gh.deps.exec = (argv: string[]) => {
      if (argv[1] === `label`) {
        gh.calls.push(argv)
        return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `forbidden` })
      }
      if (argv[1] === `issue` && argv.includes(`origin-review`)) {
        gh.calls.push(argv)
        return Promise.resolve({
          success: false,
          code: 1,
          stdout: ``,
          stderr: `could not add label: 'origin-review' not found`,
        })
      }
      return exec(argv)
    }
    const result = await main(gh.deps)
    expect(result.success).toBe(true)
    const writes = gh.calls.filter((argv) => argv[1] === `issue` && argv[2] !== `list`)
    const flag = open.length === 0 ? `--label` : `--add-label`
    expect(writes.map((argv) => argv.filter((_, i) => argv[i - 1] === flag))).toEqual([
      [...LABELS, `origin-review`],
      [...LABELS],
    ])
  }
})

Deno.test(`the refresh issue in the milestone due first is a candidate of the engine's plan`, () => {
  const issue: Issue = {
    number: 700,
    title: issueTitle(`2026-11-30`),
    labels: LABELS.map((name) => ({ name })),
    author: { login: `acme` },
    milestone: { title: `Soon` },
    createdAt: `2026-11-30T02:00:00Z`,
    updatedAt: `2026-11-30T02:00:00Z`,
  }
  const plan = buildPlan({ repo: REPO, issues: [issue], milestones }, [], new Set())
  expect(plan).toEqual([{ issue: `${REPO}#700`, title: issue.title, source: `milestone:Soon` }])
})
