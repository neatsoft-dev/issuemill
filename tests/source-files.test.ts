import { expect } from "@std/expect"
import { dirname, join, relative, toFileUrl } from "@std/path"
import { sourceFiles } from "./source-files.ts"

Deno.test("sourceFiles skips built folders below the root, never names in the root's own path", async () => {
  const tmp = await Deno.makeTempDir()
  try {
    // `build` above the root, plus a space and a regex special character in it.
    const root = join(tmp, `build`, `a+b c`)
    for (
      const file of [
        `apps/a.ts`,
        `apps/deep/b.tsx`,
        `apps/builder/c.ts`,
        `apps/notes.md`,
        `apps/build/built.ts`,
        `apps/deep/dist/bundled.ts`,
        `apps/node_modules/x/dependency.ts`,
        `apps/.vite/cached.ts`,
      ]
    ) {
      await Deno.mkdir(dirname(join(root, file)), { recursive: true })
      await Deno.writeTextFile(join(root, file), ``)
    }
    const found = await sourceFiles(toFileUrl(`${root}/`), `apps`)
    expect(found.map((path) => relative(root, path)).sort()).toEqual([
      `apps/a.ts`,
      `apps/builder/c.ts`,
      `apps/deep/b.tsx`,
    ])
  } finally {
    await Deno.remove(tmp, { recursive: true })
  }
})
