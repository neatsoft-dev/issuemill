import "../../libs/server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parse } from "@std/jsonc"
import { hostFiles, hostGh, projectsDir, spareGh } from "./engine-import.ts"

const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] })

Deno.test("the host files list a folder, stat a file and read a byte range, and a missing path is empty", async () => {
  const dir = await Deno.makeTempDir()
  try {
    await Deno.mkdir(`${dir}/project`)
    await Deno.writeTextFile(`${dir}/project/s.jsonl`, `0123456789`)
    await Deno.utime(`${dir}/project/s.jsonl`, 1, 1_762_000_000.5678)

    expect(await hostFiles.readDir(dir)).toEqual([
      { name: `project`, isFile: false, isDirectory: true },
    ])
    // Whole milliseconds, as the old engine stored them. Deno gives them whole already, so only Node,
    // which adds a fraction, needs the adapter's rounding down.
    expect(await hostFiles.stat(`${dir}/project/s.jsonl`)).toEqual({
      size: 10,
      mtimeMs: 1_762_000_000_567,
    })
    const read = await hostFiles.readFrom(`${dir}/project/s.jsonl`, 3, 4)
    expect(new TextDecoder().decode(read!)).toBe(`3456`)
    // Past the end: what is there, not an error.
    expect((await hostFiles.readFrom(`${dir}/project/s.jsonl`, 8, 100))!.length).toBe(2)

    expect(await hostFiles.readDir(`${dir}/gone`)).toEqual([])
    expect(await hostFiles.stat(`${dir}/gone`)).toBeNull()
    expect(await hostFiles.readFrom(`${dir}/gone`, 0, 1)).toBeNull()
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test("the transcripts folder is CLAUDE_PROJECTS_DIR, else ~/.claude/projects, else an error", () => {
  expect(projectsDir(env({ CLAUDE_PROJECTS_DIR: `/x`, HOME: `/h` }))).toBe(`/x`)
  expect(projectsDir(env({ HOME: `/h` }))).toBe(`/h/.claude/projects`)
  expect(() => projectsDir(env({}))).toThrow(`CLAUDE_PROJECTS_DIR`)
})

Deno.test("#3528 the import asks GitHub nothing while its requests run low", async () => {
  const now = new Date(`2027-01-02T05:00:00.000Z`)
  const gh = (value: unknown) =>
    spareGh({ get: () => Promise.resolve(value === null ? null : JSON.stringify(value)) }, now)
  const low = { reset: now.getTime() + 1, usedUp: false, pushed: false }
  expect(await gh(low)).toBeUndefined()
  expect(await gh({ ...low, reset: now.getTime() })).toBe(hostGh)
  expect(await gh(null)).toBe(hostGh)
  expect(await gh(`unreadable`)).toBe(hostGh)
})

Deno.test("the engine:import task may run gh and no other program", async () => {
  const config = parse(await Deno.readTextFile(`deno.jsonc`)) as {
    tasks: Record<string, { command: string }>
  }
  const flags = config.tasks[`engine:import`].command.split(` `)
    .filter((word) => word.startsWith(`--allow-run`) || word.startsWith(`-A`))
  expect(flags).toEqual([`--allow-run=gh`])
})
