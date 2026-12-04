/**
 * The owner's memory checkout (`ENGINE_MEMORY_DIR`): where it is, and how far it is from
 * `origin/main`, for the digest. Reads only: a fetch updates its remote refs and nothing else.
 *
 * @module
 */
import { type Exec, GH_TIMEOUT_MS } from "@server/engine-queue/github.ts"
import { install } from "@server/engine-settings/install.ts"
import type { MemoryState } from "./digest.ts"

/** The memory checkout: `ENGINE_MEMORY_DIR`, or `memory` in `ENGINE_CODE_ROOT` (`install.ts`). */
export const memoryDir = (): string => install().memoryDir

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
