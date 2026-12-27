import { expect } from "@std/expect"
import { FINDINGS_MARKER, type GhExec, pullReads, wordingLines } from "./pulls.ts"

const SINCE = new Date(`2026-12-01T00:00:00Z`)
const ok = (rows: unknown[]) => ({
  success: true,
  code: 0,
  stdout: rows.map((row) => JSON.stringify(row)).join(`\n`),
  stderr: ``,
})
const row = (number: number, merged: string | null, over: Record<string, unknown> = {}) => ({
  number,
  title: `t`,
  merged_at: merged,
  updated_at: merged ?? `2026-12-02T00:00:00Z`,
  ref: `fix/a`,
  ...over,
})

/** `gh` answering `pages` in turn, with the paths it was asked for. */
function fakeGh(pages: unknown[][]) {
  const asked: string[] = []
  const exec: GhExec = (argv) => {
    asked.push(argv[2])
    return Promise.resolve(ok(pages[asked.length - 1] ?? []))
  }
  return { exec, asked }
}

Deno.test(`merged pull requests since a moment come oldest first, without unmerged and own ones`, async () => {
  const { exec } = fakeGh([[
    row(5, `2026-12-02T05:00:00Z`),
    row(4, null),
    row(3, `2026-12-02T03:00:00Z`, { ref: `docs/nightly-x` }),
    row(2, `2026-12-02T02:00:00Z`),
    row(1, `2026-11-30T02:00:00Z`, { updated_at: `2026-12-02T01:00:00Z` }),
  ]])
  const found = await pullReads(exec).mergedSince(`acme/app`, SINCE)
  expect(found.map(({ number }) => number)).toEqual([2, 5])
})

Deno.test(`the search reads on until a page ends before the moment`, async () => {
  const full = Array.from({ length: 100 }, (_, i) => row(i + 1, `2026-12-02T05:00:00Z`))
  const old = Array.from({ length: 100 }, (_, i) => row(i + 200, `2026-11-02T05:00:00Z`))
  const { exec, asked } = fakeGh([full, old, full])
  expect(await pullReads(exec).mergedSince(`acme/app`, SINCE)).toHaveLength(100)
  expect(asked).toHaveLength(2)
})

Deno.test(`a failed read throws instead of answering an empty list`, async () => {
  const reads = pullReads(() =>
    Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 502` })
  )
  await expect(reads.mergedSince(`acme/app`, SINCE)).rejects.toThrow(`HTTP 502`)
})

Deno.test(`only the owner's marked comments give findings`, async () => {
  const body = `<!-- agent -->\n${FINDINGS_MARKER}\n### Wording to correct\n\n- \`a.md:1\`: Say so.`
  const { exec } = fakeGh([[
    { login: `owner`, body },
    { login: `stranger`, body },
    { login: `owner`, body: body.replace(`<!-- agent -->\n`, ``) },
    { login: `owner`, body: `<!-- agent -->\n- \`b.md:1\`: No marker.` },
    { login: null, body: null },
  ]])
  expect(await pullReads(exec).findings(`acme/app`, 1, `owner`)).toEqual([`- \`a.md:1\`: Say so.`])
})

Deno.test(`a pull request's comments come in order with their authors, an empty one as no text`, async () => {
  const { exec, asked } = fakeGh([[{ login: `owner`, body: `a` }, { login: null, body: null }]])
  expect(await pullReads(exec).comments(`acme/app`, 7)).toEqual([
    { author: { login: `owner` }, body: `a` },
    { author: null, body: `` },
  ])
  expect(asked).toEqual([`repos/acme/app/issues/7/comments?per_page=100`])
})

Deno.test(`a wrapped finding is one line, and one about the PR body or a commit is left out`, () => {
  const body =
    `${FINDINGS_MARKER}\n- \`a.md:1\`: Say\n  so.\n- \`PR body\`: x\n- commit message: y\n`
  expect(wordingLines(body)).toEqual([`- \`a.md:1\`: Say so.`])
})
