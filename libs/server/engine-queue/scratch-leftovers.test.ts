import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { clearScratchTrees } from "./scratch-leftovers.ts"
import {
  runtimeScratchFiles,
  type ScratchFiles,
  type ScratchPorts,
  scratchRoot,
} from "./scratch-tree.ts"

/**
 * The clearing of the scratch folders a killed dispatcher left, on real git in a temporary home.
 * Needs `--allow-read --allow-write --allow-run=git` (`infra/scripts/test.ts`).
 */

/** A main checkout with one commit, the scratch folder, and ports that record every command. */
async function rig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `code`) })
  const main = join(home, `code`, `shop`)
  await Deno.mkdir(main, { recursive: true })
  const git = async (...args: string[]) => {
    const identity = [`user.name=Test`, `user.email=test@example.com`, `commit.gpgsign=false`]
    const out = await runCommand([
      `git`,
      `-C`,
      main,
      ...identity.flatMap((value) => [`-c`, value]),
      ...args,
    ])
    if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
    return out.stdout
  }
  await git(`init`, `-q`, `-b`, `main`)
  await git(`commit`, `-q`, `--allow-empty`, `-m`, `first`)
  const pins = scratchRoot(home)
  await Deno.mkdir(pins, { recursive: true })
  const calls: string[][] = []
  const files: ScratchFiles = {
    ...runtimeScratchFiles,
    // Sorted, so a test knows which folder comes first.
    readDir: async (path) =>
      (await runtimeScratchFiles.readDir(path)).sort((a, b) => a.name.localeCompare(b.name)),
  }
  const ports: ScratchPorts = {
    run: (argv, options) => {
      calls.push(argv)
      return runCommand(argv, options)
    },
    files,
    home,
  }
  /** A folder in the scratch folder, named as the scratch code names one unless `name` is given. */
  const folder = async (name?: string) => {
    if (!name) return await runtimeScratchFiles.makeTempDir(pins)
    await Deno.mkdir(join(pins, name))
    return join(pins, name)
  }
  return {
    pins,
    ports,
    calls,
    git,
    folder,
    /** A folder holding a registered worktree of the main checkout, as a killed run leaves it. */
    async leftover(name?: string) {
      const temp = await folder(name)
      await git(`worktree`, `add`, `-q`, `--detach`, join(temp, `tree`), `HEAD`)
      return temp
    },
    /** How many worktrees git records, the main checkout among them. */
    async records() {
      return (await git(`worktree`, `list`, `--porcelain`)).split(`\n`)
        .filter((line) => line.startsWith(`worktree `)).length
    },
    /** The names in the scratch folder. */
    async names() {
      return (await files.readDir(pins)).map((entry) => entry.name)
    },
    cleanup: () => Deno.remove(home, { recursive: true }),
  }
}

/** Runs `test` on a fresh rig, removed afterwards. */
function withRig(name: string, test: (r: Awaited<ReturnType<typeof rig>>) => Promise<void>) {
  Deno.test(name, async () => {
    const r = await rig()
    try {
      await test(r)
    } finally {
      await r.cleanup()
    }
  })
}

const cleared = (folder: string) => `cleared the leftover scratch folder ${folder}`

withRig(`a leftover folder goes, and so does git's record of its worktree`, async (r) => {
  const temp = await r.leftover()
  expect(await r.records()).toBe(2)
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(temp)])
  expect(await r.names()).toEqual([])
  expect(await r.records()).toBe(1)
})

withRig(`a record left locked "initializing" goes with its folder`, async (r) => {
  const temp = await r.leftover()
  await r.git(`worktree`, `lock`, `--reason`, `initializing`, join(temp, `tree`))
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(temp)])
  expect(await r.names()).toEqual([])
  expect(await r.records()).toBe(1)
})

withRig(`an empty leftover folder, killed during the fetch, goes`, async (r) => {
  const temp = await r.folder()
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(temp)])
  expect(await r.names()).toEqual([])
})

withRig(`names with fewer than 16 hex digits, and Node's tmp- names, are cleared`, async (r) => {
  const short = await r.leftover(`0123456789abcde`)
  const node = await r.leftover(`tmp-Ab3xY9`)
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(short), cleared(node)])
  expect(await r.names()).toEqual([])
  expect(await r.records()).toBe(1)
})

withRig(`a folder holding a file the scratch code does not make stays`, async (r) => {
  const temp = await r.folder(`0123456789abcdef`)
  await Deno.writeTextFile(join(temp, `notes.txt`), `mine`)
  expect(await clearScratchTrees(r.ports)).toEqual([])
  expect(await r.names()).toEqual([`0123456789abcdef`])
  expect(await Deno.readTextFile(join(temp, `notes.txt`))).toBe(`mine`)
})

withRig(`a link named like a scratch folder or its tree stays`, async (r) => {
  const elsewhere = join(r.pins, `elsewhere`)
  await Deno.mkdir(elsewhere)
  await Deno.symlink(elsewhere, join(r.pins, `aaaa`))
  await Deno.symlink(elsewhere, join(await r.folder(`bbbb`), `tree`))
  expect(await clearScratchTrees(r.ports)).toEqual([])
  expect(await r.names()).toEqual([`aaaa`, `bbbb`, `elsewhere`])
})

withRig(`a folder named another way stays, and so does worktree-sweep.json`, async (r) => {
  await r.leftover(`keep`)
  await Deno.writeTextFile(join(r.pins, `worktree-sweep.json`), `{}`)
  expect(await clearScratchTrees(r.ports)).toEqual([])
  expect(await r.names()).toEqual([`keep`, `worktree-sweep.json`])
  expect(await r.records()).toBe(2)
})

withRig(`a folder whose lock is held stays until the holder lets go`, async (r) => {
  const temp = await r.leftover()
  const path = join(temp, `lock`)
  const held = await runtimeFileSystem.lock!(path)
  expect(held).not.toBeNull()
  try {
    expect(await runtimeFileSystem.lock!(path)).toBeNull()
    expect(await clearScratchTrees(r.ports)).toEqual([
      `kept the scratch folder ${temp}: a live process uses it`,
    ])
    expect(await r.records()).toBe(2)
    expect((await r.names()).length).toBe(1)
  } finally {
    await held!.release()
  }
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(temp)])
  expect(await r.records()).toBe(1)
})

withRig(`a failed removal is a line, keeps its folder and lets the next one go`, async (r) => {
  const broken = await r.folder(`0000000000000000`)
  await Deno.mkdir(join(broken, `tree`))
  await Deno.writeTextFile(join(broken, `tree`, `.git`), `gitdir: /nowhere/.git/worktrees/tree\n`)
  const next = await r.leftover(`ffffffffffffffff`)
  const lines = await clearScratchTrees(r.ports).catch((error) => `threw ${error}`)
  expect(lines).toEqual([
    expect.stringContaining(
      `kept the scratch folder ${broken}: removing the worktree failed: fatal:`,
    ),
    cleared(next),
  ])
  expect(await r.names()).toEqual([`0000000000000000`])
  // The kept folder's lock was released: the next start takes it again.
  const again = await runtimeFileSystem.lock!(join(broken, `lock`))
  expect(again).not.toBeNull()
  await again!.release()
})

withRig(`a tree with a missing or malformed .git goes without a git command`, async (r) => {
  const missing = await r.folder(`0000000000000000`)
  await Deno.mkdir(join(missing, `tree`))
  const malformed = await r.folder(`1111111111111111`)
  await Deno.mkdir(join(malformed, `tree`))
  await Deno.writeTextFile(join(malformed, `tree`, `.git`), `gitdir: ../elsewhere\n`)
  expect(await clearScratchTrees(r.ports)).toEqual([cleared(missing), cleared(malformed)])
  expect(await r.names()).toEqual([])
  expect(r.calls).toEqual([])
})

withRig(`a missing scratch folder is silent and an unreadable one is a line`, async (r) => {
  await Deno.remove(r.pins)
  expect(await clearScratchTrees(r.ports)).toEqual([])
  const readDir = () => Promise.reject(new Error(`no read access`))
  const lines = clearScratchTrees({ ...r.ports, files: { ...r.ports.files, readDir } })
  await expect(lines).resolves.toEqual([
    `could not read the scratch folder ${r.pins}: Error: no read access`,
  ])
})

withRig(`an aborted signal removes nothing`, async (r) => {
  const temp = await r.leftover()
  expect(await clearScratchTrees(r.ports, AbortSignal.abort())).toEqual([])
  expect(await r.names()).toEqual([temp.slice(r.pins.length + 1)])
  expect(await r.records()).toBe(2)
})

withRig(`a second run finds nothing to clear`, async (r) => {
  await r.leftover()
  await r.folder()
  expect((await clearScratchTrees(r.ports)).length).toBe(2)
  r.calls.length = 0
  expect(await clearScratchTrees(r.ports)).toEqual([])
  expect(r.calls).toEqual([])
})
