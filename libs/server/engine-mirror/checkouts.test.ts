/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { runtimeFileSystem } from "@spy4x/platform/server/runtime-fs"
import { type CheckoutFiles, hasRemote, scanCheckouts } from "./checkouts.ts"

const config = (url: string, section = `remote "origin"`) =>
  `[core]\n\tbare = false\n[${section}]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`

/** Writes `<root>/<name>/.git/config` with `text`. */
async function checkout(root: string, name: string, text: string): Promise<void> {
  await Deno.mkdir(`${root}/${name}/.git`, { recursive: true })
  await Deno.writeTextFile(`${root}/${name}/.git/config`, text)
}

/** A temporary code root, removed afterwards. */
async function withRoot(body: (root: string) => Promise<void>): Promise<void> {
  const root = await Deno.makeTempDir()
  try {
    await body(root)
  } finally {
    await Deno.remove(root, { recursive: true })
  }
}

describe(`hasRemote`, () => {
  it(`finds spy4x/<name> over SSH or HTTPS, with or without .git`, () => {
    for (
      const url of [
        `git@github.com:spy4x/pursekin.git`,
        `git@github.com:spy4x/pursekin`,
        `https://github.com/spy4x/pursekin.git`,
        `https://github.com/spy4x/pursekin`,
      ]
    ) {
      expect(hasRemote(config(url), `pursekin`), url).toBe(true)
    }
  })

  it(`refuses another owner, another name, another case and a host that is not GitHub`, () => {
    expect(hasRemote(config(`git@github.com:someone/pursekin.git`), `pursekin`)).toBe(false)
    expect(hasRemote(config(`git@github.com:spy4x/pursekin-old.git`), `pursekin`)).toBe(false)
    expect(hasRemote(config(`git@github.com:spy4x/Pursekin.git`), `pursekin`)).toBe(false)
    expect(hasRemote(config(`https://gitlab.com/spy4x/pursekin.git`), `pursekin`)).toBe(false)
    expect(hasRemote(config(`https://example.com/https://github.com/spy4x/pursekin`), `pursekin`))
      .toBe(false)
  })

  it(`reads a url only inside a [remote "…"] section`, () => {
    expect(hasRemote(config(`git@github.com:spy4x/pursekin.git`, `submodule "x"`), `pursekin`))
      .toBe(false)
    expect(hasRemote(config(`git@github.com:spy4x/pursekin.git`, `remote "upstream"`), `pursekin`))
      .toBe(true)
  })
})

describe(`scanCheckouts`, () => {
  it(`lists the folders whose config names their own spy4x remote, sorted in any listing order`, async () => {
    // The folder listed as it is and reversed: of the two, at least one order is not sorted.
    const reversed: CheckoutFiles = {
      exists: (path) => runtimeFileSystem.exists(path),
      readText: (path) => runtimeFileSystem.readText(path),
      readDir: async (path) => [...await runtimeFileSystem.readDir(path)].reverse(),
    }
    await withRoot(async (root) => {
      await checkout(root, `seed`, config(`https://github.com/spy4x/seed.git`))
      await checkout(root, `pursekin`, config(`git@github.com:spy4x/pursekin.git`))
      await checkout(root, `antonshubin.com`, config(`git@github.com:spy4x/antonshubin.com.git`))
      for (const files of [runtimeFileSystem, reversed]) {
        expect(await scanCheckouts(files, `${root}/`)).toEqual([
          `antonshubin.com`,
          `pursekin`,
          `seed`,
        ])
      }
    })
  })

  it(`refuses a wrong remote, no .git, a worktree, a file, a symlink and names like ..`, async () => {
    await withRoot(async (root) => {
      await checkout(root, `seed`, config(`git@github.com:spy4x/seed.git`))
      // Its remote names another repository, so the name is not the folder's.
      await checkout(root, `fork`, config(`git@github.com:spy4x/seed.git`))
      await Deno.mkdir(`${root}/plain`)
      // A worktree: `.git` is a file pointing elsewhere.
      await Deno.mkdir(`${root}/tree`)
      await Deno.writeTextFile(`${root}/tree/.git`, `gitdir: ${root}/seed/.git/worktrees/tree\n`)
      await Deno.writeTextFile(`${root}/notes.txt`, `not a folder`)
      // A symlink to a valid checkout, under the name its remote names.
      await Deno.mkdir(`${root}/elsewhere`)
      await checkout(`${root}/elsewhere`, `linked`, config(`git@github.com:spy4x/linked.git`))
      await Deno.symlink(`${root}/elsewhere/linked`, `${root}/linked`)
      // Names the rule refuses, each with a config naming exactly that name.
      for (const name of [`.hidden`, `-rf`, `..x`]) {
        await checkout(root, name, config(`git@github.com:spy4x/${name}.git`))
      }
      expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([`seed`])
    })
  })

  it(`refuses a folder whose config cannot be read`, async () => {
    await withRoot(async (root) => {
      // `.git/config` is a folder: reading it fails, which is a refusal, never a crash.
      await Deno.mkdir(`${root}/odd/.git/config`, { recursive: true })
      await checkout(root, `seed`, config(`git@github.com:spy4x/seed.git`))
      expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([`seed`])
    })
  })

  it(`throws on a root that does not exist, so a wrong path never empties the list`, async () => {
    await withRoot(async (root) => {
      await expect(scanCheckouts(runtimeFileSystem, `${root}/missing`)).rejects.toThrow(
        `does not exist`,
      )
    })
  })

  it(`answers an empty list for an empty root`, async () => {
    await withRoot(async (root) => {
      expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([])
    })
  })
})
