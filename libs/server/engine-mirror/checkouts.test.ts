import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { readInstall, setInstall } from "@server/engine-settings/install.ts"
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
  it(`finds acme/<name> over SSH or HTTPS, with or without .git`, () => {
    for (
      const url of [
        `git@github.com:acme/shop.git`,
        `git@github.com:acme/shop`,
        `https://github.com/acme/shop.git`,
        `https://github.com/acme/shop`,
      ]
    ) {
      expect(hasRemote(config(url), `shop`), url).toBe(true)
    }
  })

  it(`refuses another owner, another name, another case and a host that is not GitHub`, () => {
    expect(hasRemote(config(`git@github.com:someone/shop.git`), `shop`)).toBe(false)
    expect(hasRemote(config(`git@github.com:acme/shop-old.git`), `shop`)).toBe(false)
    expect(hasRemote(config(`git@github.com:acme/Shop.git`), `shop`)).toBe(false)
    expect(hasRemote(config(`https://gitlab.com/acme/shop.git`), `shop`)).toBe(false)
    expect(hasRemote(config(`https://example.com/https://github.com/acme/shop`), `shop`))
      .toBe(false)
  })

  it(`reads a url only inside a [remote "…"] section`, () => {
    expect(hasRemote(config(`git@github.com:acme/shop.git`, `submodule "x"`), `shop`))
      .toBe(false)
    expect(hasRemote(config(`git@github.com:acme/shop.git`, `remote "upstream"`), `shop`))
      .toBe(true)
  })
})

describe(`scanCheckouts`, () => {
  it(`records a renamed folder only under the configured repository with a matching remote`, async () => {
    const vars: Record<string, string> = {
      ENGINE_OWNER: `acme`,
      ENGINE_CODE_ROOT: `/code`,
      ENGINE_CHECKOUTS: `team/ShopApp=shop-app`,
    }
    setInstall(readInstall({ get: (key) => vars[key] }))
    try {
      await withRoot(async (root) => {
        await checkout(root, `shop-app`, config(`git@github.com:team/ShopApp.git`))
        expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([`ShopApp`])
        await checkout(root, `ShopApp`, config(`git@github.com:acme/ShopApp.git`))
        await checkout(root, `shop-app`, config(`git@github.com:acme/shop-app.git`))
        expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([])
      })
    } finally {
      setInstall(TEST_INSTALL)
    }
  })

  it(`lists the folders whose config names their own acme remote, sorted in any listing order`, async () => {
    // The folder listed as it is and reversed: of the two, at least one order is not sorted.
    const reversed: CheckoutFiles = {
      exists: (path) => runtimeFileSystem.exists(path),
      readText: (path) => runtimeFileSystem.readText(path),
      readDir: async (path) => [...await runtimeFileSystem.readDir(path)].reverse(),
    }
    await withRoot(async (root) => {
      await checkout(root, `seed`, config(`https://github.com/acme/seed.git`))
      await checkout(root, `shop`, config(`git@github.com:acme/shop.git`))
      await checkout(root, `antonshubin.com`, config(`git@github.com:acme/antonshubin.com.git`))
      for (const files of [runtimeFileSystem, reversed]) {
        expect(await scanCheckouts(files, `${root}/`)).toEqual([
          `antonshubin.com`,
          `seed`,
          `shop`,
        ])
      }
    })
  })

  it(`refuses a wrong remote, no .git, a worktree, a file, a symlink and names like ..`, async () => {
    await withRoot(async (root) => {
      await checkout(root, `seed`, config(`git@github.com:acme/seed.git`))
      // Its remote names another repository, so the name is not the folder's.
      await checkout(root, `fork`, config(`git@github.com:acme/seed.git`))
      await Deno.mkdir(`${root}/plain`)
      // A worktree: `.git` is a file pointing elsewhere.
      await Deno.mkdir(`${root}/tree`)
      await Deno.writeTextFile(`${root}/tree/.git`, `gitdir: ${root}/seed/.git/worktrees/tree\n`)
      await Deno.writeTextFile(`${root}/notes.txt`, `not a folder`)
      // A symlink to a valid checkout, under the name its remote names.
      await Deno.mkdir(`${root}/elsewhere`)
      await checkout(`${root}/elsewhere`, `linked`, config(`git@github.com:acme/linked.git`))
      await Deno.symlink(`${root}/elsewhere/linked`, `${root}/linked`)
      // Names the rule refuses, each with a config naming exactly that name.
      for (const name of [`.hidden`, `-rf`, `..x`]) {
        await checkout(root, name, config(`git@github.com:acme/${name}.git`))
      }
      expect(await scanCheckouts(runtimeFileSystem, root)).toEqual([`seed`])
    })
  })

  it(`refuses a folder whose config cannot be read`, async () => {
    await withRoot(async (root) => {
      // `.git/config` is a folder: reading it fails, which is a refusal, never a crash.
      await Deno.mkdir(`${root}/odd/.git/config`, { recursive: true })
      await checkout(root, `seed`, config(`git@github.com:acme/seed.git`))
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
