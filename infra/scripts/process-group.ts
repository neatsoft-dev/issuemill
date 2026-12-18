/**
 * A `runCommand` spawner that kills a child's whole process group on abort, not only the child.
 * `bash -c 'sleep 6 | cat'` killed alone leaves `sleep` running. Started with `detached: true`, the
 * child leads a session and a process group of its own, and an abort signals the group: `SIGTERM`,
 * then `SIGKILL` after {@link KILL_GRACE_MS} for a member that ignores it. A grandchild that starts
 * a session of its own leaves the group and is not reached.
 *
 * Nothing is signalled once the child's output has resolved: the child is reaped by then, and when
 * no member is left its group id may already name a new process group. While the output is still
 * pending, the child is not yet reaped or a member still holds its pipes, and either keeps the
 * group id from being reused. The cost: a member that ignores `SIGTERM` and closed its pipes, with
 * the child gone within the grace period, is no longer reached.
 *
 * The same option is on its way into `@spy4x/platform/server/run-command`; this module goes when
 * that release is in.
 *
 * @module
 */
import type { CommandSpawner } from "@spy4x/platform/server/run-command"

/** How long a group has after `SIGTERM` before it gets `SIGKILL`. */
export const KILL_GRACE_MS = 5_000

/**
 * A spawner that runs `program` as the leader of a new process group, whose id is the child's pid,
 * and signals the group on abort with `kill`, which takes a negated group id as `Deno.kill` does.
 * With `env`, the child gets exactly that environment, none of the parent's.
 */
export function groupSpawnerWith(
  kill: (pid: number, signal: Deno.Signal) => void,
  env?: Record<string, string>,
): CommandSpawner {
  /** Signals the group `pid` leads; a group already gone is no error. */
  const killGroup = (pid: number, signal: Deno.Signal) => {
    try {
      kill(-pid, signal)
    } catch {
      // Every member has exited already.
    }
  }
  return (program, { signal, ...options }) => ({
    async output() {
      const child = new Deno.Command(program, {
        ...options,
        ...(env && { env, clearEnv: true }),
        detached: true,
      }).spawn()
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
      }
    },
  })
}

/** Runs `program` as the leader of a new process group, signalled with `Deno.kill`. */
export const groupSpawner: CommandSpawner = groupSpawnerWith(Deno.kill)
