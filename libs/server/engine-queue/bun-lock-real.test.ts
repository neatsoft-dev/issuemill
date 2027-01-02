import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { dirname, join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { MainMerged, mergeMainer } from "./merge-main.ts"
import { installBunFrozen, runtimeScratchFiles, scrubbedRun, stepsOf } from "./scratch-tree.ts"

/**
 * End-to-end `bun.lock` settlement with real `bun` and `scrubbedRun`. Verifies that `--ignore-scripts`
 * prevents `postinstall` from running and `BUN_INSTALL_CACHE_DIR` overrides `bunfig.toml`'s
 * `install.cache.dir`. Skips cleanly when `bun` is not installed (e.g. in CI's `template-ci-tools`).
 */

function findBun(): string | null {
  const candidates: string[] = []
  for (const dir of (Deno.env.get(`PATH`) ?? ``).split(`:`)) {
    if (dir) candidates.push(join(dir, `bun`))
  }
  const home = Deno.env.get(`HOME`)
  if (home) candidates.push(join(home, `.bun`, `bin`, `bun`))
  for (const path of candidates) {
    try {
      if (Deno.statSync(path).isFile) return path
    } catch {
      // absent
    }
  }
  return null
}

const BUN_BIN = findBun()
const IDENTITY = [
  `-c`,
  `user.name=Test`,
  `-c`,
  `user.email=test@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path)
    return true
  } catch {
    return false
  }
}

Deno.test({
  name:
    `real bun settles a bun.lock conflict without running postinstall or writing to bunfig cache dir`,
  ignore: !BUN_BIN,
  async fn() {
    const home = await Deno.makeTempDir()
    setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
    const main = join(home, `sync`, `code`, `shop`)
    const bare = join(home, `origin.git`)
    const outsideCache = join(home, `outside-bun-cache`)
    const bunDir = dirname(BUN_BIN!)
    const pathEnv = `${bunDir}:${Deno.env.get(`PATH`) ?? `/usr/bin:/bin`}`
    const env = {
      get: (name: string) => {
        if (name === `PATH`) return pathEnv
        if (name === `HOME`) return home
        return undefined
      },
    }
    const baseRun = scrubbedRun(env)
    const run: typeof baseRun = (argv, options) => {
      if (argv[0] === `git`) {
        return baseRun([argv[0], ...IDENTITY, ...argv.slice(1)], options)
      }
      return baseRun(argv, options)
    }
    const writeJson = (path: string, value: unknown) =>
      Deno.writeTextFile(path, `${JSON.stringify(value, null, 2)}\n`)
    const refreshLock = async () => {
      const out = await runCommand(
        [`timeout`, `60s`, `bun`, `install`, `--lockfile-only`, `--ignore-scripts`],
        {
          cwd: main,
          env: {
            HOME: home,
            PATH: pathEnv,
            BUN_INSTALL_CACHE_DIR: join(home, `.bun`, `install`, `cache`),
          },
          clearEnv: true,
        },
      )
      if (!out.success) throw new Error(`bun install failed: ${out.stderr || out.stdout}`)
    }
    try {
      await Deno.mkdir(join(main, `packages`, `a`), { recursive: true })
      await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
      await git(main, `init`, `-q`, `-b`, `main`)
      await git(main, `remote`, `add`, `origin`, bare)
      await Deno.writeTextFile(
        join(main, `bunfig.toml`),
        `[install.cache]\ndir = ${JSON.stringify(outsideCache)}\n`,
      )
      await writeJson(join(main, `packages`, `a`, `package.json`), {
        name: `pkg-a`,
        version: `1.0.0`,
      })
      await writeJson(join(main, `package.json`), {
        name: `bun-fixture`,
        private: true,
        workspaces: [`packages/*`],
        scripts: {
          postinstall: `bun -e "await Bun.write('pwned.txt', '1')"`,
        },
        dependencies: {
          "pkg-a": `workspace:*`,
        },
      })
      await refreshLock()
      await git(main, `add`, `-A`)
      await git(main, `commit`, `-q`, `-m`, `base`)
      await git(main, `push`, `-q`, `origin`, `main`)

      // Branch adds workspace pkg-b and updates bun.lock.
      await git(main, `checkout`, `-q`, `-b`, `feat/thing`)
      await Deno.mkdir(join(main, `packages`, `b`), { recursive: true })
      await writeJson(join(main, `packages`, `b`, `package.json`), {
        name: `pkg-b`,
        version: `1.0.0`,
      })
      await refreshLock()
      await git(main, `add`, `-A`)
      await git(main, `commit`, `-q`, `-m`, `add pkg-b`)
      await git(main, `push`, `-q`, `origin`, `feat/thing`)
      const head = await git(main, `rev-parse`, `HEAD`)

      // Main adds workspace pkg-c and updates bun.lock, causing a real bun.lock conflict.
      await git(main, `checkout`, `-q`, `main`)
      await Deno.mkdir(join(main, `packages`, `c`), { recursive: true })
      await writeJson(join(main, `packages`, `c`, `package.json`), {
        name: `pkg-c`,
        version: `1.0.0`,
      })
      await refreshLock()
      await git(main, `add`, `-A`)
      await git(main, `commit`, `-q`, `-m`, `add pkg-c`)
      await git(main, `push`, `-q`, `origin`, `main`)
      await git(main, `checkout`, `-q`, `--detach`)

      const merge = mergeMainer({
        run,
        files: runtimeScratchFiles,
        home,
        withoutCi: () => Promise.resolve(false),
      })
      const merged = await merge({
        pr: `acme/shop#12`,
        head,
        base: `main`,
        branch: `feat/thing`,
        fork: false,
      })
      expect(merged).toEqual({
        kind: MainMerged.Pushed,
        head: await git(bare, `rev-parse`, `refs/heads/feat/thing`),
        lock: true,
        locks: [`bun.lock`],
      })
      const settledLock = await git(bare, `show`, `refs/heads/feat/thing:bun.lock`)
      expect(settledLock).toContain(`pkg-b`)
      expect(settledLock).toContain(`pkg-c`)
      await expect(git(bare, `show`, `refs/heads/feat/thing:pwned.txt`)).rejects.toThrow()
      expect(await exists(outsideCache)).toBe(false)

      // Also exercise installBunFrozen with real bun on the same postinstall fixture.
      await installBunFrozen(stepsOf(run), main)
      expect(await exists(join(main, `node_modules`))).toBe(true)
      expect(await exists(join(main, `pwned.txt`))).toBe(false)
      expect(await exists(outsideCache)).toBe(false)
    } finally {
      await Deno.remove(home, { recursive: true })
    }
  },
})
