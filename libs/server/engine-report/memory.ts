/**
 * The owner's memory checkout (`~/sync/code/ai-memory`): where it is, and how far it is from
 * `origin/main`, for the digest. Reads only: a fetch updates its remote refs and nothing else.
 *
 * @module
 */
import type { EnvReader } from "@spy4x/platform/server/process"
import { type Exec, GH_TIMEOUT_MS } from "@server/engine-queue/github.ts"
import type { MemoryState } from "./digest.ts"

/** The memory checkout: `ENGINE_MEMORY_DIR`, or `~/sync/code/ai-memory`; throws when neither is absolute. */
export function memoryDir(env: EnvReader): string {
  const home = env.get(`HOME`)
  const dir = env.get(`ENGINE_MEMORY_DIR`) ?? (home && `${home}/sync/code/ai-memory`)
  if (!dir || !dir.startsWith(`/`)) throw new Error(`ENGINE_MEMORY_DIR (or HOME) must be absolute`)
  return dir.replace(/\/+$/, ``)
}

/**
 * The checkout's uncommitted changes and the commits it lacks from `origin/main`. A failed or
 * stalled fetch counts against the last known `origin/main`; `null` when git cannot read the
 * checkout, so the digest still goes out.
 */
export async function readMemory(
  exec: Exec,
  dir: string,
  timeoutMs = GH_TIMEOUT_MS,
): Promise<MemoryState | null> {
  const git = (...args: string[]) =>
    exec([`git`, `-C`, dir, ...args], { signal: AbortSignal.timeout(timeoutMs) })
  try {
    await git(`fetch`, `-q`, `origin`, `main`)
    const status = await git(`status`, `--porcelain`)
    const behind = await git(`rev-list`, `--count`, `HEAD..origin/main`)
    if (!status.success || !behind.success || !/^\d+$/.test(behind.stdout.trim())) return null
    return {
      dirty: status.stdout.split(`\n`).filter((line) => line.trim()).length,
      behind: Number(behind.stdout.trim()),
    }
  } catch {
    return null
  }
}
