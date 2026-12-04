import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { projectSpend } from "./spend.ts"

const row = (project: string | null, dollars: number, sessions = 1) => ({
  project,
  micros: dollars * 1_000_000,
  sessions,
})

describe(`projectSpend`, () => {
  it(`adds up the slugs of one project: its worktrees and subfolders`, () => {
    const rows = projectSpend([
      row(`-home-u-sync-code-seed`, 2, 3),
      row(`-home-u-sync-code-worktrees-seed-feat-x`, 1, 2),
      row(`-home-u-sync-code-seed-apps`, 0.5),
    ], [`seed`])
    expect(rows).toEqual([{ project: `seed`, micros: 3_500_000, sessions: 6 }])
  })

  it(`reads a dashed name only when a known project has it`, () => {
    const slug = `-home-u-sync-code-caldav-mcp`
    expect(projectSpend([row(slug, 1)], [`caldav-mcp`])[0].project).toBe(`caldav-mcp`)
    expect(projectSpend([row(slug, 1)], [])[0].project).toBe(`caldav`)
  })

  it(`names sessions with no slug or outside /home/u/sync/code as other, and /home/u/sync/code as workspace`, () => {
    const rows = projectSpend([row(null, 1), row(`-tmp-x`, 1), row(`-home-u-sync-code`, 3)], [])
    expect(rows).toEqual([
      { project: `workspace`, micros: 3_000_000, sessions: 1 },
      { project: `other`, micros: 2_000_000, sessions: 2 },
    ])
  })

  it(`keeps the eight costliest, ties by name`, () => {
    const names = [`i`, `h`, `g`, `f`, `e`, `d`, `c`, `b`, `a`, `j`]
    const rows = projectSpend(
      names.map((name, i) => row(`-home-u-sync-code-${name}`, i === 9 ? 5 : 1)),
      [],
    )
    expect(rows.map((r) => r.project)).toEqual([`j`, `a`, `b`, `c`, `d`, `e`, `f`, `g`])
  })
})
