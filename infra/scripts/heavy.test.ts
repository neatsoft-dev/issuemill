import { expect } from "@std/expect"
import { parse } from "@std/jsonc"

const WRAPPER = new URL(`./heavy.sh`, import.meta.url).pathname
const THROWAWAY = new URL(`../../tests/integration/run-throwaway.sh`, import.meta.url).pathname
const CONFIG = new URL(`../../deno.jsonc`, import.meta.url)

Deno.test("starts the full check, guards, browser, screenshot and Lighthouse tasks through the wrapper", async () => {
  const { tasks } = parse(await Deno.readTextFile(CONFIG)) as {
    tasks: Record<string, { command: string }>
  }
  const heavy = [`check`, `e2e`, `e2e:local`, `screens`, `lighthouse`]
  expect(heavy.filter((name) => !tasks[name].command.startsWith(`bash infra/scripts/heavy.sh `)))
    .toEqual([])
  // A typo in a guide or a stale migration should fail before waiting for a heavy slot.
  const [early, suite, ...extra] = tasks.guards.command.split(` && `)
  expect(early).toMatch(/^deno run [^;&|]+ infra\/scripts\/early-guards\.ts$/)
  expect(suite.startsWith(`bash infra/scripts/heavy.sh deno task test `)).toBe(true)
  expect(extra).toEqual([])
})

/** Runs the wrapper with HEAVY_SH set to `limiter` and returns its exit code and output. */
async function wrap(limiter: string, ...args: string[]) {
  const { code, stdout } = await new Deno.Command(`bash`, {
    args: [WRAPPER, ...args],
    env: { HEAVY_SH: limiter },
    stdout: `piped`,
  }).output()
  return { code, stdout: new TextDecoder().decode(stdout) }
}

/** Gives `test` a temp dir and removes it afterwards. */
async function inTempDir(test: (dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir()
  try {
    await test(dir)
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test("runs the command through an executable limiter, with its arguments", async () => {
  await inTempDir(async (dir) => {
    const limiter = `${dir}/limiter`
    await Deno.writeTextFile(limiter, `#!/usr/bin/env bash\necho "limiter: $*"\nexit 7\n`)
    await Deno.chmod(limiter, 0o755)
    expect(await wrap(limiter, `echo`, `a b`, `--c`)).toEqual({
      code: 7,
      stdout: `limiter: echo a b --c\n`,
    })
  })
})

Deno.test("runs the command plainly, passing its exit code, when the limiter is missing", async () => {
  await inTempDir(async (dir) => {
    expect(await wrap(`${dir}/missing`, `sh`, `-c`, `echo plain "$0"; exit 3`, `x`)).toEqual({
      code: 3,
      stdout: `plain x\n`,
    })
  })
})

Deno.test("runs the command plainly when the limiter is not executable", async () => {
  await inTempDir(async (dir) => {
    const limiter = `${dir}/limiter`
    await Deno.writeTextFile(limiter, `#!/usr/bin/env bash\necho limiter\n`)
    await Deno.chmod(limiter, 0o644)
    expect(await wrap(limiter, `echo`, `plain`)).toEqual({ code: 0, stdout: `plain\n` })
  })
})

Deno.test("the throwaway integration suite takes one slot, and a run of named files none", async () => {
  await inTempDir(async (dir) => {
    const limiter = `${dir}/limiter`
    await Deno.writeTextFile(limiter, `#!/usr/bin/env bash\necho "limiter: $*"\nexec "$@"\n`)
    await Deno.chmod(limiter, 0o755)
    const run = async (...args: string[]) => {
      const { stdout } = await new Deno.Command(`bash`, {
        args: [THROWAWAY, ...args],
        // `false` starts no container, so the script ends right after the slot.
        env: { HEAVY_SH: limiter, CONTAINER_PROVIDER: `false` },
        stdout: `piped`,
      }).output()
      return new TextDecoder().decode(stdout)
    }
    expect(await run()).toBe(`limiter: bash tests/integration/run-throwaway.sh\n`)
    expect(await run(`tests/integration/db.integration.test.ts`)).toBe(``)
  })
})
