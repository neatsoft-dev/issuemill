import { expect } from "@std/expect"
import { fromFileUrl, join } from "@std/path"
import { GH_SHIM_DIR } from "../../libs/server/engine-runs/lifecycle.ts"

const SHIM = fromFileUrl(new URL(`../bin/gh`, import.meta.url))
const FILE = `GH_TOKEN=file-token\n`

/** A folder a test puts on `PATH`: `ours` is `infra/bin`, `copy` another checkout's. */
type Entry = `harness` | `ours` | `copy` | `link` | `real`

interface Options {
  path?: Entry[]
  /** The text of `github.env`; `null` writes none, `dir` makes a folder of that name. */
  file?: string | null | { dir: true }
  args?: string[]
  stdin?: string
  /** Variables over the default ones; `undefined` leaves one out. */
  env?: Record<string, string | undefined>
  /** Runs the shim itself under `sh -x`. */
  trace?: boolean
}

/**
 * Runs `gh` from a plain `sh`, as a run's script does, in a temporary home with only the given
 * folders on `PATH`. The real gh is a fake that records what it got and exits 3. The harness shim
 * is a fake that finds the next gh as the owner's does, and exits 99 on its fifth start, so a loop
 * ends. The external commands the shim may use are wrappers that record their arguments and
 * environment; any other command is not found and shows on stderr.
 */
async function gh(options: Options = {}) {
  const dir = await Deno.makeTempDir()
  try {
    const home = join(dir, `home`)
    const bins: Record<Entry, string> = {
      harness: join(home, GH_SHIM_DIR),
      ours: join(SHIM, `..`),
      copy: join(dir, `copy`),
      link: join(dir, `link`),
      real: join(dir, `real`),
    }
    const work = join(dir, `work`)
    const tools = join(dir, `tools`)
    const seen = join(dir, `seen`)
    const folders = [bins.harness, bins.copy, bins.link, bins.real, work, tools, seen]
    for (const folder of folders) await Deno.mkdir(folder, { recursive: true })
    // Executing a freshly written helper can fail with ETXTBSY if a writer is still open.
    const fixtures = fromFileUrl(new URL(`./engine-gh-shim/`, import.meta.url))
    await Deno.copyFile(SHIM, join(bins.copy, `gh`))
    await Deno.symlink(SHIM, join(bins.link, `gh`))
    await Deno.symlink(join(fixtures, `real.sh`), join(bins.real, `gh`))
    await Deno.symlink(join(fixtures, `harness.sh`), join(bins.harness, `gh`))
    for (const tool of [`head`, `grep`, `readlink`]) {
      await Deno.symlink(join(fixtures, `tool.sh`), join(tools, tool))
    }

    const file = options.file === undefined ? FILE : options.file
    const tokenFile = join(home, `.config`, `issuemill`, `github.env`)
    await Deno.mkdir(join(tokenFile, `..`), { recursive: true })
    if (typeof file === `string`) await Deno.writeTextFile(tokenFile, file)
    else if (file) await Deno.mkdir(tokenFile)

    // The variables a run's scripts keep (`KEPT_ENV`), with a session bus nobody answers on.
    const env = {
      PATH: [...(options.path ?? [`ours`, `real`]).map((name) => bins[name]), tools].join(`:`),
      HOME: home,
      USER: `lead`,
      XDG_RUNTIME_DIR: dir,
      DBUS_SESSION_BUS_ADDRESS: `unix:path=/nonexistent`,
      ...options.env,
    }
    const start = options.trace ? [`-x`, SHIM] : [`-c`, `gh "$@"`, `sh`]
    const child = new Deno.Command(`/bin/sh`, {
      args: [...start, ...(options.args ?? [`api`, `user`])],
      cwd: work,
      env: Object.fromEntries(
        Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
      ),
      clearEnv: true,
      stdin: `piped`,
      stdout: `piped`,
      stderr: `piped`,
      signal: AbortSignal.timeout(20_000),
    }).spawn()
    // A shim that finds no gh exits without reading, which breaks the pipe.
    const writer = child.stdin.getWriter()
    await writer.write(new TextEncoder().encode(options.stdin ?? ``))
      .then(() => writer.close()).catch(() => {})
    const output = await child.output()

    const read = (name: string) => Deno.readTextFile(join(seen, name)).catch(() => ``)
    const starts = async (name: string) => (await read(name)).split(`\n`).length - 1
    return {
      code: output.code,
      printed: new TextDecoder().decode(output.stdout) + new TextDecoder().decode(output.stderr),
      args: (await read(`args`)).split(`\0`).slice(0, -1),
      stdin: await read(`stdin`),
      /** `GH_TOKEN` and `GITHUB_TOKEN` as the real gh got them. */
      tokens: await read(`tokens`),
      /** The arguments and environment of every other process the shim started. */
      others: await read(`others`),
      probes: await starts(`probes`),
      realRuns: await starts(`real`),
      harnessRuns: await starts(`harness`),
      left: [...Deno.readDirSync(work)].map((entry) => entry.name),
    }
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

Deno.test(`gh signs in from the token file, with arguments, stdin and exit code untouched`, async () => {
  const args = [`issue`, `a  b`, `it's "q"`, ``, `two\nlines`, `$(touch x)`, `*`, ``]
  const result = await gh({ args, stdin: `body\nwith no last newline` })
  expect(result).toMatchObject({
    code: 3,
    printed: ``,
    args,
    stdin: `body\nwith no last newline`,
    tokens: `file-token unset`,
    left: [],
  })
})

Deno.test(`only the real gh gets the token: no argument, no other process, no output`, async () => {
  for (const path of [[`harness`, `ours`, `real`], [`ours`, `harness`, `real`]] as Entry[][]) {
    const result = await gh({ path })
    expect(result.tokens).toBe(`file-token unset`)
    expect(result.args).toEqual([`api`, `user`])
    // Proves the record works before its silence means anything.
    expect(result.others).toContain(`agent-run-gh-shim`)
    expect(result.others).not.toContain(`file-token`)
    expect(result.printed).toBe(``)
  }
})

Deno.test(`a traced shim never prints the token, from the file or from the environment`, async () => {
  for (const env of [{}, { GH_TOKEN: `own-token` }, { GITHUB_TOKEN: `own-token` }]) {
    const result = await gh({ trace: true, env })
    expect(result.tokens).toMatch(/file-token|own-token/)
    expect(result.printed).toContain(`+ `)
    expect(result.printed).not.toMatch(/file-token|own-token/)
  }
})

Deno.test(`without a token to read, gh runs as before and nothing is printed`, async () => {
  const cases: Record<string, Options> = {
    "no file": { file: null },
    "a folder in the file's place": { file: { dir: true } },
    "an empty file": { file: `` },
    "no token line": { file: `OTHER=x\n` },
    "an empty value": { file: `GH_TOKEN=\n` },
    "an empty quoted value": { file: `GH_TOKEN=""\n` },
    "a last line that empties it": { file: `GH_TOKEN=old\nGH_TOKEN=\n` },
    // A Codex read run gets no HOME (`childEnv`), so it gets no login.
    "no HOME": { env: { HOME: undefined } },
    "no HOME, behind the harness shim": {
      env: { HOME: undefined },
      path: [`harness`, `ours`, `real`],
    },
  }
  for (const [name, options] of Object.entries(cases)) {
    const { code, printed, tokens } = await gh(options)
    expect({ code, printed, tokens }, name).toEqual({
      code: 3,
      printed: ``,
      tokens: `unset unset`,
    })
  }
})

Deno.test(`a token already in the environment is kept and the file ignored`, async () => {
  expect((await gh({ env: { GH_TOKEN: `own-token` } })).tokens).toBe(`own-token unset`)
  expect((await gh({ env: { GITHUB_TOKEN: `own-token` } })).tokens).toBe(`unset own-token`)
})

Deno.test(`the token file is read as data: quotes, comments, several lines, hostile text`, async () => {
  const cases: [file: string, token: string][] = [
    [`GH_TOKEN="file-token"\n`, `file-token`],
    [`GH_TOKEN='file-token'\n`, `file-token`],
    [`GH_TOKEN=""file-token""\n`, `"file-token"`],
    [`GH_TOKEN=file-token`, `file-token`],
    [
      `# GH_TOKEN=no\n;GH_TOKEN=no\n\nMY_GH_TOKEN=no\nGH_TOKEN=file-token\nOTHER=no\n`,
      `file-token`,
    ],
    [`GH_TOKEN=old\nGH_TOKEN=file-token\n`, `file-token`],
    ["GH_TOKEN=$(touch x)`touch y`;touch z\\n*\n", "$(touch x)`touch y`;touch z\\n*"],
  ]
  for (const [file, token] of cases) {
    const { printed, tokens, left } = await gh({ file })
    expect({ printed, tokens, left }, file).toEqual({
      printed: ``,
      tokens: `${token} unset`,
      left: [],
    })
  }
})

Deno.test(`the harness shim runs exactly once wherever it is on PATH, then the real gh once`, async () => {
  const orders: Entry[][] = [
    [`harness`, `ours`, `real`],
    [`harness`, `ours`, `real`, `harness`],
    [`ours`, `harness`, `real`],
    [`ours`, `real`, `harness`],
    [`ours`, `copy`, `harness`, `real`],
    [`harness`, `link`, `ours`, `copy`, `real`],
  ]
  for (const path of orders) {
    // Without HOME the folder must still be recognised, or the two shims start each other forever.
    for (const env of [{}, { HOME: undefined }]) {
      const { code, printed, harnessRuns, realRuns } = await gh({ path, env })
      expect({ code, printed, harnessRuns, realRuns }, path.join(`:`)).toEqual({
        code: 3,
        printed: ``,
        harnessRuns: 1,
        realRuns: 1,
      })
    }
  }
})

Deno.test(`every copy of the shim is skipped, a symlinked one too`, async () => {
  for (const path of [[`ours`, `real`], [`link`, `ours`, `copy`, `real`]] as Entry[][]) {
    const { code, tokens, realRuns } = await gh({ path })
    expect({ code, tokens, realRuns }).toEqual({ code: 3, tokens: `file-token unset`, realRuns: 1 })
  }
})

for (const tool of [`head`, `grep`]) {
  Deno.test(`when ${tool} fails, gh stops before retrying, forwarding or exposing the token`, async () => {
    const result = await gh({ trace: true, env: { FAIL_ONCE: tool } })
    expect(result.probes).toBe(1)
    expect(result.code).toBeGreaterThan(0)
    expect(result.printed).toContain(`gh: cannot inspect`)
    expect(result.printed).not.toContain(`file-token`)
    expect(result.others).not.toContain(`file-token`)
    expect(result.realRuns).toBe(0)
  })
}

Deno.test(`with no other gh on PATH the shim says so and exits 127`, async () => {
  for (const path of [[`ours`, `copy`], [`harness`, `ours`], [`ours`, `harness`]] as Entry[][]) {
    const { code, printed } = await gh({ path })
    expect(code).toBe(127)
    expect(printed).toContain(`gh: no gh on PATH besides the agent-run wrapper`)
  }
})
