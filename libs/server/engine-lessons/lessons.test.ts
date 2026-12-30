import "@server/engine-settings/testing.ts"
import { digestText } from "@server/engine-report/digest.ts"
import { QUIET } from "@server/engine-report/testing/facts.ts"
import { expect } from "@std/expect"
import {
  DENIALS_MAX,
  DENIED_COMMAND_MAX,
  DENIED_REASON_MAX,
  DENIED_TOOL_MAX,
  deniedCalls,
  deniedLesson,
  lessonLines,
  refusalReason,
} from "./lessons.ts"

const group = { kind: `k`, open: 2, minutes: 0, tokens: 0, newest: `2026-11-12`, details: [`d`] }

Deno.test(`the brief and digest always show the open count and omit zero costs`, () => {
  const cases = [
    [0, 0, 0, `0 open`],
    [2, 0, 0, `2 open`],
    [2, 40, 0, `2 open, 40 min`],
    [2, 0, 7, `2 open, 7 tokens`],
    [2, 40, 5000, `2 open, 40 min, 5000 tokens`],
  ] as const
  for (const [open, minutes, tokens, cost] of cases) {
    const lesson = { ...group, open, minutes, tokens }
    expect(lessonLines([lesson])).toBe(`- k: ${cost}, newest 2026-11-12. Newest: "d"`)
    const lessons = [{ ...lesson, detail: `d`, runId: null }]
    expect(digestText({ ...QUIET, lessons }).split(`\n`)).toContain(`- k (${cost}): "d"`)
  }
})

Deno.test(`a lesson line cannot start a second line, whatever its detail holds`, () => {
  const line = lessonLines([{ ...group, details: [`a\n- forged: 9 open`, `"b"`] }])
  expect(line.split(`\n`)).toHaveLength(1)
  expect(line).toBe(`- k: 2 open, newest 2026-11-12. Newest: "a - forged: 9 open"; "\\"b\\""`)
})

Deno.test(`no open lessons read as None yet`, () => {
  expect(lessonLines([])).toBe(`None yet.`)
})

const details = (denials: unknown) => deniedCalls(denials).map((call) => call.detail)

Deno.test(`a denied lesson keeps the tool and its command or file path, on one line, once`, () => {
  expect(deniedCalls([
    {
      tool_name: `Bash`,
      tool_use_id: `toolu_1`,
      tool_input: { command: `git  push\n--force`, description: `secret` },
    },
    { tool_name: `Bash`, tool_use_id: `toolu_2`, tool_input: { command: `git push --force` } },
    { tool_name: `Read`, tool_use_id: `bad id!`, tool_input: { file_path: `/runs/a` } },
    { tool_name: `WebFetch`, tool_input: { url: `https://example.com/?token=secret` } },
    { tool_input: { command: 7 } },
    null,
  ])).toEqual([
    { id: `toolu_1`, detail: `Bash: git push --force` },
    { id: null, detail: `Read: /runs/a` },
    { id: null, detail: `WebFetch` },
    { id: null, detail: `?` },
  ])
})

Deno.test(`a long refused command is kept whole up to the size cap`, () => {
  const long = `cd /work && for args in ${
    `"a b" `.repeat(60)
  }; do deno task engine:agent-run $args; done`
  expect(long.length).toBeGreaterThan(300)
  expect(details([{ tool_name: `Bash`, tool_input: { command: long } }])).toEqual([`Bash: ${long}`])
  const huge = `echo ${`x`.repeat(DENIED_COMMAND_MAX * 2)}`
  expect(details([{ tool_name: `Bash`, tool_input: { command: huge } }])[0])
    .toBe(`Bash: ${huge.slice(0, DENIED_COMMAND_MAX)}`)
})

/** A GitHub token of the real shape: `ghp_` and 36 letters or digits. */
const GITHUB_TOKEN = `ghp_${`S1cret`.repeat(6)}`

/** The kept detail of one refused Bash command. */
const keptCommand = (command: string) =>
  details([{ tool_name: `Bash`, tool_input: { command } }])[0]

// One test per secret shape a `denied` lesson masks. `scrubCommand` (`@spy4x/platform`) does the
// masking and has its own tests; these prove a refused command goes through it.
for (
  const [shape, command, kept] of [
    [`a prefixed token`, `echo ${GITHUB_TOKEN} done`, `Bash: echo <REDACTED> done`],
    [
      `a secret-named assignment`,
      `GH_TOKEN=s1cret gh pr list`,
      `Bash: GH_TOKEN=<REDACTED> gh pr list`,
    ],
    [`a secret flag`, `gh api --token s1cret x`, `Bash: gh api --token <REDACTED> x`],
    [`user and password`, `curl -u admin:s1cret x`, `Bash: curl -u <REDACTED> x`], // gitleaks:allow
    [
      `an Authorization header`,
      `curl -H "Authorization: Bearer s1cret" x\necho next`,
      `Bash: curl -H "Authorization: <REDACTED> echo next`,
    ],
    [
      `URL credentials`,
      `git clone https://u:s1cret@example.com/r`,
      `Bash: git clone https://example.com/r`,
    ],
  ] as const
) {
  Deno.test(`a denied lesson masks ${shape} in the refused command`, () => {
    expect(keptCommand(command)).toBe(kept)
  })
}

Deno.test(`a refused command is masked before it is cut, so a token across the cut is gone`, () => {
  const before = `echo ${`x`.repeat(DENIED_COMMAND_MAX - 15)} `
  const kept = keptCommand(`${before}${GITHUB_TOKEN} done`)
  expect(kept).toBe(`Bash: ${`${before}<REDACTED> done`.slice(0, DENIED_COMMAND_MAX)}`)
  expect(kept).not.toContain(`ghp_`)
})

Deno.test(`a refusal reason is its first line without the CLI's advice, secrets masked`, () => {
  expect(refusalReason(
    `Permission to use Bash has been denied because Claude Code is running in don't ask mode. ` +
      `IMPORTANT: You *may* attempt to accomplish this action using other tools`,
  )).toBe(
    `Permission to use Bash has been denied because Claude Code is running in don't ask mode.`,
  )
  expect(refusalReason(`PreToolUse:Bash hook error: refused TOKEN=s1cret\nmore`))
    .toBe(`PreToolUse:Bash hook error: refused TOKEN=<REDACTED>`)
  expect(refusalReason(`  \nsecond line`)).toBe(null)
})

Deno.test(`a refusal reason keeps only its first sentence`, () => {
  expect(refusalReason(
    `Claude Code can't be sure it read this command the way the shell will. This requires ` +
      `explicit approval.  A command that deletes nothing passes.`,
  )).toBe(`Claude Code can't be sure it read this command the way the shell will.`)
  expect(refusalReason(`Refused near ./a.ts and v1.2.\tMore`)).toBe(`Refused near ./a.ts and v1.2.`)
})

Deno.test(`a refusal reason with no sentence end is cut to its cap`, () => {
  expect(DENIED_REASON_MAX).toBe(160)
  expect(refusalReason(`r`.repeat(DENIED_REASON_MAX * 2))).toBe(`r`.repeat(DENIED_REASON_MAX))
})

const listing = { id: `toolu_1`, detail: `Bash: ls /runs` }

Deno.test(`a denied lesson names the guard and the reason before the command`, () => {
  expect(
    deniedLesson(listing, { guard: `safetyCheck`, reason: `Not sure how the shell reads it.` }),
  )
    .toBe(`Bash (refused by safetyCheck: Not sure how the shell reads it.): ls /runs`)
})

Deno.test(`a denied lesson with a reason and no guard names the reason before the command`, () => {
  const reason = refusalReason(`PreToolUse:Bash hook error: blocked GH_TOKEN=s1`) ?? undefined
  expect(deniedLesson(listing, { reason }))
    .toBe(`Bash (refused: PreToolUse:Bash hook error: blocked GH_TOKEN=<REDACTED>): ls /runs`)
})

Deno.test(`a denied lesson with a guard and no reason names the guard before the command`, () => {
  expect(deniedLesson(listing, { guard: `mode` })).toBe(`Bash (refused by mode): ls /runs`)
})

Deno.test(`a denied lesson with neither guard nor reason is the call alone`, () => {
  expect(deniedLesson(listing, undefined)).toBe(`Bash: ls /runs`)
  expect(deniedLesson(listing, {})).toBe(`Bash: ls /runs`)
})

Deno.test(`a denied lesson of a call with no command names why after the tool`, () => {
  const call = { id: `toolu_1`, detail: `WebFetch` }
  expect(deniedLesson(call, { guard: `mode`, reason: `No.` })).toBe(
    `WebFetch (refused by mode: No.)`,
  )
  expect(deniedLesson(call, { reason: `No.` })).toBe(`WebFetch (refused: No.)`)
  expect(deniedLesson(call, {})).toBe(`WebFetch`)
})

Deno.test(`denials that are no list give no denied lesson`, () => {
  expect(deniedCalls(undefined)).toEqual([])
  expect(deniedCalls({ tool_name: `Bash` })).toEqual([])
  expect(deniedCalls(`Bash`)).toEqual([])
})

Deno.test(`a run's denials give at most the cap of distinct lessons, each tool name cut`, () => {
  const many = Array.from({ length: 5000 }, (_, i) => ({
    tool_name: `T`.repeat(DENIED_TOOL_MAX + 50),
    tool_input: { command: `cmd ${i}` },
  }))
  const kept = details(many)
  expect(kept).toHaveLength(DENIALS_MAX)
  expect(kept[0]).toBe(`${`T`.repeat(DENIED_TOOL_MAX)}: cmd 0`)
})
