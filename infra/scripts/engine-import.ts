/**
 * `deno task engine:import`: one pass of the transcript import (docs/engine-import.md). Reads what
 * the Claude Code transcripts under `CLAUDE_PROJECTS_DIR` (`~/.claude/projects` by default) gained
 * since the last pass into the `engine_*` transcript tables of the Postgres the `DB_*` variables
 * name, then reads the linked PRs' state from GitHub with `gh`. Prints one JSON line, and exits
 * with 1 when the pass fails; a PR stats failure only adds a line on standard error.
 *
 * The only module that touches `node:fs` and runs `gh`: the import takes both as ports.
 *
 * @module
 */
import { open, readdir, stat } from "node:fs/promises"
import { join } from "@std/path"
import {
  type EnvReader,
  exitProcess,
  processEnv,
  writeStderr,
} from "@spy4x/platform/server/process"
import { runCommand } from "@spy4x/platform/server/run-command"
import {
  type Gh,
  importTranscripts,
  type TranscriptFiles,
} from "../../libs/server/engine-import/+lib.ts"
import {
  type PushMarks,
  readGithubShortage,
  sqlMarks,
} from "../../libs/server/engine-queue/+lib.ts"
import { createHostSql, HOST_LOCK_POOL_MAX } from "../../libs/server/db/host-sql.ts"

/** Runs `read`, answering null when the path does not exist. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch (error) {
    if ((error as { code?: string }).code === `ENOENT`) return null
    throw error
  }
}

/** {@link TranscriptFiles} over `node:fs`, which Deno, Node and Bun all have. */
export const hostFiles: TranscriptFiles = {
  async readDir(path) {
    const entries = await orNull(() => readdir(path, { withFileTypes: true }))
    return (entries ?? []).map((entry) => ({
      name: entry.name,
      isFile: entry.isFile(),
      isDirectory: entry.isDirectory(),
    }))
  },
  async stat(path) {
    const info = await orNull(() => stat(path))
    // Whole milliseconds, as the old engine stored them; Node adds a fraction.
    return info && { size: info.size, mtimeMs: Math.trunc(info.mtimeMs) }
  },
  async readFrom(path, offset, length) {
    const file = await orNull(() => open(path, `r`))
    if (file === null) return null
    try {
      const buffer = new Uint8Array(length)
      let size = 0
      while (size < length) {
        const { bytesRead } = await file.read(buffer, size, length - size, offset + size)
        if (bytesRead === 0) break
        size += bytesRead
      }
      return buffer.subarray(0, size)
    } finally {
      await file.close()
    }
  },
}

/** `gh` on this host's `PATH`, killed when `signal` aborts. The task grants `--allow-run=gh` only. */
export const hostGh: Gh = (args, signal) => runCommand([`gh`, ...args], { signal })

/** {@link hostGh}, or none while GitHub's requests run low: merges need the rest. */
export const spareGh = async (marks: Pick<PushMarks, `get`>, now: Date): Promise<Gh | undefined> =>
  await readGithubShortage(marks, now) ? undefined : hostGh

/** The transcripts folder: `CLAUDE_PROJECTS_DIR`, or `~/.claude/projects`. */
export function projectsDir(env: EnvReader): string {
  const dir = env.get(`CLAUDE_PROJECTS_DIR`)
  if (dir) return dir
  const home = env.get(`HOME`)
  if (!home) throw new Error(`Missing environment variable: CLAUDE_PROJECTS_DIR (or HOME)`)
  return join(home, `.claude`, `projects`)
}

/** One pass; answers the exit code. */
export async function main(env: EnvReader = processEnv): Promise<number> {
  const sql = createHostSql(env, HOST_LOCK_POOL_MAX)
  if (!sql) {
    writeStderr(`Missing environment variable: DB_HOST\n`)
    return 1
  }
  try {
    const result = await importTranscripts({
      files: hostFiles,
      sql,
      projectsDir: projectsDir(env),
      now: () => new Date(),
      gh: await spareGh(sqlMarks(sql), new Date()),
    })
    console.log(JSON.stringify({ msg: `engine-import`, ...result.output }))
    if (result.prStatsError) {
      const line = { msg: `engine-import PR stats skipped`, error: result.prStatsError }
      writeStderr(`${JSON.stringify(line)}\n`)
    }
    if (result.mainCiError) {
      const line = { msg: `engine-import main CI skipped`, error: result.mainCiError }
      writeStderr(`${JSON.stringify(line)}\n`)
    }
    if (!result.success) {
      writeStderr(`${JSON.stringify({ msg: `engine-import failed`, error: result.error })}\n`)
      return 1
    }
    return 0
  } catch (error) {
    writeStderr(`${JSON.stringify({ msg: `engine-import failed`, error: String(error) })}\n`)
    return 1
  } finally {
    await sql.end({ timeout: 5 })
  }
}

if (import.meta.main) exitProcess(await main())
