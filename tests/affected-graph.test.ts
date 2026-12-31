/**
 * Holds `infra/scripts/affected.ts`'s table to the real import graph: every file a deployed part
 * loads must mark that part as affected, or a change to it would ship stale code.
 */
import { expect } from "@std/expect"
import { dirname, fromFileUrl, relative, toFileUrl } from "@std/path"
import { affectedBy, TABLE, type Target, TARGETS } from "../infra/scripts/affected.ts"

const ROOT = fromFileUrl(new URL(`../`, import.meta.url))

/** The non-test TypeScript files under `folder`, read from disk so a new one is never missed. */
function sources(folder: string): string[] {
  return Array.from(Deno.readDirSync(`${ROOT}${folder}`)).flatMap((entry) => {
    const path = `${folder}/${entry.name}`
    if (entry.isDirectory) return sources(path)
    return /(?<!\.test)\.tsx?$/.test(entry.name) ? [path] : []
  })
}

/** The files each part is built or started from. */
const ENTRIES: Record<Target, string[]> = {
  api: [
    `apps/api/+main.ts`,
    ...[`+main`, `operator-create`, `user-role`, `subscribers-send`]
      .map((name) => `apps/worker/${name}.ts`),
    `infra/scripts/seed-data.ts`,
    `infra/scripts/db-migrate.ts`,
  ],
  spa: [`apps/spa/src/main.tsx`, `apps/spa/vite.config.ts`],
  admin: [
    `apps/admin/src/main.tsx`,
    `apps/admin/vite.config.ts`,
    // Bundled through `import.meta.glob` in post-figures.tsx, which `deno info` does not follow.
    ...sources(`apps/mpa/islands/post`),
  ],
  mpa: [
    ...[`main`, `client`, `server-entry`, `start`, `vite.config`].map((name) =>
      `apps/mpa/${name}.ts`
    ),
    ...sources(`apps/mpa/routes`),
    ...sources(`apps/mpa/islands`),
  ],
  engine: Array.from(Deno.readDirSync(`${ROOT}infra/scripts`))
    .filter((entry) => /^engine-.*(?<!\.test)\.ts$/.test(entry.name))
    .map((entry) => `infra/scripts/${entry.name}`),
}

interface Graph {
  modules: {
    specifier: string
    error?: string
    dependencies?: { code?: { error?: string } }[]
  }[]
}

/** The repository's files that `entries` load, as paths from its root. */
async function localFiles(entries: string[]): Promise<string[]> {
  const entry = await Deno.makeTempFile({ suffix: `.ts` })
  try {
    await Deno.writeTextFile(
      entry,
      entries.map((path) => `import "${toFileUrl(`${ROOT}${path}`)}"\n`).join(``),
    )
    const { success, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
      args: [`info`, `--json`, `--config`, `deno.jsonc`, entry],
      cwd: ROOT,
    }).output()
    expect(success, new TextDecoder().decode(stderr)).toBe(true)
    const { modules }: Graph = JSON.parse(new TextDecoder().decode(stdout))
    // Deno cannot load a stylesheet; anything else that fails would hide the files behind it.
    const errors = modules.flatMap((module) =>
      [
        module.error,
        ...(module.dependencies ?? []).map((dependency) => dependency.code?.error),
      ].filter((error) => error && !module.specifier.endsWith(`.css`))
    )
    expect(errors).toEqual([])
    const loaded = new Set(modules.map((module) => module.specifier))
    expect(entries.filter((path) => !loaded.has(toFileUrl(`${ROOT}${path}`).href))).toEqual([])
    const root = toFileUrl(ROOT).href
    return modules.map((module) => module.specifier)
      .filter((specifier) => specifier.startsWith(root) && !specifier.includes(`/node_modules/`))
      .map((specifier) => relative(ROOT, fromFileUrl(specifier)))
  } finally {
    await Deno.remove(entry)
  }
}

for (const target of TARGETS) {
  Deno.test(`every file the ${target} part loads marks it as affected`, async () => {
    const files = await localFiles(ENTRIES[target])
    // Far below any part's real size: a smaller graph means the loading itself broke.
    expect(files.length).toBeGreaterThan(50)
    const missed = files.filter((path) => !affectedBy([path]).has(target))
    expect(
      missed,
      `give ${target} to these files' rows in TABLE of infra/scripts/affected.ts`,
    ).toEqual([])
  })
}

Deno.test(`every row of the affected table names something on disk`, () => {
  const dead = Object.keys(TABLE).filter((prefix) => {
    if (prefix.endsWith(`-`)) {
      const start = prefix.slice(prefix.lastIndexOf(`/`) + 1)
      return !Array.from(Deno.readDirSync(`${ROOT}${dirname(prefix)}`))
        .some((entry) => entry.name.startsWith(start))
    }
    try {
      Deno.statSync(`${ROOT}${prefix}`)
      return false
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return true
      throw error
    }
  })
  expect(dead, `remove or rename these rows of TABLE in infra/scripts/affected.ts`).toEqual([])
})
