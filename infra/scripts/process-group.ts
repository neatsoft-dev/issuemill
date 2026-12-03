/**
 * A `runCommand` spawner that kills a child's whole process group on abort, not only the child.
 * `bash -c 'sleep 6 | cat'` killed alone leaves `sleep` running. Started with `detached: true`, the
 * child leads a session and a process group of its own, and an abort signals the group: `SIGTERM`,
 * then `SIGKILL` after {@link KILL_GRACE_MS} for a member that ignores it, and `SIGKILL` again once
 * the child is gone, for a member that closed its pipes. A grandchild that starts a session of its
 * own leaves the group and is not reached.
 *
 * The same option is on its way into `@spy4x/platform/server/run-command`; this module goes when
 * that release is in.
 *
 * @module
 */
import type { CommandSpawner } from "@spy4x/platform/server/run-command"

/** How long a group has after `SIGTERM` before it gets `SIGKILL`. */
export const KILL_GRACE_MS = 5_000

/** Signals the group `pid` leads; a group already gone is no error. */
function killGroup(pid: number, signal: Deno.Signal): void {
  try {
    Deno.kill(-pid, signal)
  } catch {
    // Every member has exited already.
  }
}

/** Runs `program` as the leader of a new process group, whose id is the child's pid. */
export const groupSpawner: CommandSpawner = (program, { signal, ...options }) => ({
  async output() {
    const child = new Deno.Command(program, { ...options, detached: true }).spawn()
    let late: ReturnType<typeof setTimeout> | undefined
    const onAbort = () => {
      killGroup(child.pid, `SIGTERM`)
      late = setTimeout(() => killGroup(child.pid, `SIGKILL`), KILL_GRACE_MS)
    }
    signal?.addEventListener(`abort`, onAbort, { once: true })
    try {
      return await child.output()
    } finally {
      signal?.removeEventListener(`abort`, onAbort)
      clearTimeout(late)
      if (signal?.aborted) killGroup(child.pid, `SIGKILL`)
    }
  },
})
