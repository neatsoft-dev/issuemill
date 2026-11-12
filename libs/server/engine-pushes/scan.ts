/**
 * The secret scan every push passes before it is sent, as the old engine's: `gitleaks` on the
 * push's title and body, written to a private file in the engine's own folder and removed after.
 *
 * @module
 */
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { uuidV7 } from "@spy4x/platform/universal/uuid"

/** Whether `text` is safe to send. A scan that cannot run answers false. */
export type SecretScan = (text: string) => Promise<boolean>

/** How long one scan may take. */
export const SCAN_TIMEOUT_MS = 60_000

/** What {@link gitleaksScan} needs from the machine. */
export interface ScanDeps {
  /** Writes a file only its owner may read (mode 600). */
  writePrivate(path: string, text: string): Promise<void>
  /** Removes a file; a missing one is not an error. */
  remove(path: string): Promise<void>
  /** Runs a command to its end, killed when `signal` aborts. May throw when it cannot start. */
  exec(argv: string[], signal: AbortSignal): Promise<RunCommandResult>
  /** The engine's own folder, where the text waits for the scan. */
  dir: string
  timeoutMs?: number
}

/**
 * A {@link SecretScan} with `gitleaks detect --no-git`: clean only when it exits 0. A finding (exit
 * 1), a missing binary, a timeout or a file that cannot be written all answer false.
 */
export function gitleaksScan(deps: ScanDeps): SecretScan {
  return async (text) => {
    const file = `${deps.dir}/push-${uuidV7()}.txt`
    try {
      await deps.writePrivate(file, text)
      const signal = AbortSignal.timeout(deps.timeoutMs ?? SCAN_TIMEOUT_MS)
      const argv = [`gitleaks`, `detect`, `--no-git`, `--no-banner`, `--exit-code`, `1`]
      const scan = await deps.exec([...argv, `--source`, file], signal)
      return scan.success && scan.code === 0
    } catch {
      return false
    } finally {
      await deps.remove(file).catch(() => {})
    }
  }
}
