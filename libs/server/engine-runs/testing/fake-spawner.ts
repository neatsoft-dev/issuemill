/**
 * A fake `runCommand` spawner: records every command and answers from a script, so the systemd
 * adapter is tested without `--allow-run`.
 *
 * @module
 */
import type { CommandSpawner } from "@spy4x/platform/server/run-command"

/** What the fake answers one command. */
export interface FakeReply {
  code?: number
  stdout?: string
  stderr?: string
}

/** The spawner and the commands it was given, program first. */
export function fakeSpawner(reply: (argv: string[]) => FakeReply = () => ({})) {
  const calls: string[][] = []
  const spawn: CommandSpawner = (command, options) => ({
    output() {
      const argv = [command, ...options.args]
      calls.push(argv)
      const { code = 0, stdout = ``, stderr = `` } = reply(argv)
      return Promise.resolve({
        success: code === 0,
        code,
        stdout: new TextEncoder().encode(stdout),
        stderr: new TextEncoder().encode(stderr),
        signal: null,
      })
    },
  })
  return { spawn, calls }
}
