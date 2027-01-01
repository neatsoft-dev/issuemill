/**
 * Exercises CI's integration command and Postgres startup with fake tools.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"

const ROOT = new URL(`../`, import.meta.url)
const read = (path: string) => Deno.readTextFile(fromFileUrl(new URL(path, ROOT)))

/**
 * A scratch folder under `tests/`, which the task grants: the OS temp folder moves with `TMPDIR`,
 * which a permission flag cannot follow.
 */
function tempDir(): Promise<string> {
  return Deno.makeTempDir({ dir: fromFileUrl(new URL(`.`, import.meta.url)), prefix: `.scratch-` })
}

Deno.test(`CI integration runs 1 to 16 files per agent and defaults to four`, async () => {
  const { steps } = parse(await read(`.woodpecker/ci.yml`)) as {
    steps: { integration: { commands: string[] } }
  }
  const dir = await tempDir()
  const file = `${dir}/workers`
  const command = steps.integration.commands.at(-1)!.replaceAll(`$$`, `$`)
    .replaceAll(`/etc/issuemill-integration-workers`, file)
  try {
    await Deno.writeTextFile(`${dir}/deno`, `#!/bin/sh\necho "$DENO_JOBS $*"\n`, { mode: 0o755 })
    const rows: [string | null, number, boolean?][] = [[null, 4], [`16`, 4, true]]
    for (let count = 1; count <= 16; count++) {
      rows.push([String(count), count], [`${count}\n`, count])
    }
    const invalid = [``, `0`, `17`, `-1`, `+1`, `01`, ` 2`, `2 `, `2\r\n`, `2\n3`, `16\n\n`]
    invalid.push(`2\x00`, `bad`, `$(echo 9)`, `16; exit 1`, `16\n${`9`.repeat(4096)}`)
    for (const value of invalid) rows.push([value, 4])
    for (const [value, expected, unreadable] of rows) {
      if (value !== null) await Deno.writeTextFile(file, value)
      // Root can still read a mode-000 file in CI. Simulate the failed read instead.
      const script = unreadable ? `head() { return 1; }\n${command}` : command
      const { success, stdout } = await new Deno.Command(`bash`, {
        args: [`-c`, `exec sh -ec "$1"`, `bash`, script],
        clearEnv: true,
        env: { PATH: `${dir}:/usr/bin:/bin`, DENO_JOBS: `32` },
      }).output()
      expect(success).toBe(true)
      expect(new TextDecoder().decode(stdout), JSON.stringify(value)).toBe(
        `${expected} task test:integration --parallel --no-check\n`,
      )
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})

Deno.test(`CI Postgres budgets 512 locks per transaction and uses /dev/shm with 1 GiB free`, async () => {
  const dir = await tempDir()
  try {
    const fakes = {
      stat: `[ "$*" = "-f -c %a /dev/shm" ] && [ -n "$FREE_PAGES" ] && echo "$FREE_PAGES"`,
      "docker-entrypoint.sh": `printf '%s\n' "$$" "\${PGDATA:-image default}" "$@"`,
    }
    for (const [name, body] of Object.entries(fakes)) {
      await Deno.writeTextFile(`${dir}/${name}`, `#!/usr/bin/env bash\n${body}\n`)
      await Deno.chmod(`${dir}/${name}`, 0o755)
    }
    const files = [`ci.yml`, `ci-browser.yml`, `e2e-nightly.yml`]
    for (const file of files.map((name) => `.woodpecker/${name}`)) {
      const { services } = parse(await read(file)) as {
        services: Record<string, { entrypoint: string[] }>
      }
      // Bash replaces itself with a script's last command even without `exec`, and the image's shell
      // may not. A command after it leaves only a real `exec` to do that.
      const entrypoint = services.postgres.entrypoint.with(
        -1,
        `${services.postgres.entrypoint.at(-1)}\n:`,
      )
      // An empty answer stands for a `stat` that fails; 16384 pages are Docker's default 64 MB.
      for (
        const [pages, data] of [
          [``, `image default`],
          [`16384`, `image default`],
          [`262143`, `image default`],
          [`262144`, `/dev/shm/postgres`],
        ]
      ) {
        const child = new Deno.Command(`bash`, {
          args: [`-c`, `exec "$@"`, `bash`, ...entrypoint],
          clearEnv: true,
          env: { PATH: `${dir}:/usr/bin:/bin`, FREE_PAGES: pages },
          // Bash reads ~/.bashrc, which can change PATH, when its input is a socket.
          stdin: `null`,
          stdout: `piped`,
          stderr: `null`,
        }).spawn()
        const { stdout } = await child.output()
        const [pid, pgdata, ...args] = new TextDecoder().decode(stdout).trimEnd().split(`\n`)
        expect({ file, pages, pgdata }).toEqual({ file, pages, pgdata: data })
        // The same process, so the server gets the stop signal and no shell is left to ignore it.
        expect(Number(pid), `${file}: start the server with exec`).toBe(child.pid)
        expect(args[0]).toBe(`postgres`)
        // Postgres' own 1 GB default could fill the memory.
        expect(args).toContain(`max_wal_size=256MB`)
        expect(args).toContain(`max_locks_per_transaction=512`)
      }
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})
