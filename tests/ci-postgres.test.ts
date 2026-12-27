/**
 * Guards where CI's Postgres keeps its data: in `/dev/shm` when it is large enough, else on the
 * agent's disk.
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

Deno.test(`CI's Postgres keeps its data in /dev/shm only when 1 GiB is free there`, async () => {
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
      }
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
})
