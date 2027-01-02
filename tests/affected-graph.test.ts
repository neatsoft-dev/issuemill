/**
 * Holds `infra/scripts/affected.ts`'s table to the real import graph: every file a deployed part
 * loads must mark that part as affected, or a change to it would ship stale code. It also holds each
 * production Dockerfile's `COPY` lines to the same inputs: all of them copied, and nothing copied
 * that would leave its image unaffected.
 */
import { expect } from "@std/expect"
import { dirname, fromFileUrl, relative, toFileUrl } from "@std/path"
import {
  affectedBy,
  SHOWN_ONLY,
  stepsFor,
  TABLE,
  type Target,
  TARGETS,
} from "../infra/scripts/affected.ts"
import { TIERS } from "../infra/scripts/e2e-local-plan.ts"
import { VIDEO_FILES } from "../apps/mpa/routes/video/[file].ts"
import { instructions } from "./dockerfiles.test.ts"
import { isIgnored } from "./dockerignore.test.ts"
import { trackedFiles } from "./tracked-files.ts"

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
    // Compose's health check of this image, and of the website's.
    `apps/healthcheck.ts`,
  ],
  spa: [`apps/spa/src/main.tsx`, `apps/spa/src/sw.ts`, `apps/spa/vite.config.ts`],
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
    `apps/healthcheck.ts`,
  ],
  engine: [
    ...Array.from(Deno.readDirSync(`${ROOT}infra/scripts`))
      .filter((entry) => /^engine-.*(?<!\.test)\.ts$/.test(entry.name))
      .map((entry) => `infra/scripts/${entry.name}`),
    `infra/scripts/scan-projects.ts`,
    `infra/scripts/website-numbers-issue.ts`,
  ],
}

interface Graph {
  modules: {
    specifier: string
    error?: string
    dependencies?: {
      code?: { error?: string; specifier?: string }
      type?: { specifier?: string }
    }[]
  }[]
}

/** The module graph of `entries`, paths from the repository's root. */
async function graphOf(entries: string[]): Promise<Graph[`modules`]> {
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
    return modules
  } finally {
    await Deno.remove(entry)
  }
}

/** A module's path from the repository's root, or none when it is not one of its files. */
function localPath(specifier = ``): string[] {
  return specifier.startsWith(toFileUrl(ROOT).href) && !specifier.includes(`/node_modules/`)
    ? [relative(ROOT, fromFileUrl(specifier))]
    : []
}

/** The repository's files that `entries` load, as paths from its root. */
async function localFiles(entries: string[]): Promise<string[]> {
  return (await graphOf(entries)).flatMap(({ specifier }) => localPath(specifier))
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

type Image = Exclude<Target, `engine`>

const DOCKERFILES: Record<Image, string> = {
  api: `apps/api/dockerfile`,
  spa: `apps/spa/dockerfile.prod`,
  admin: `apps/admin/dockerfile.prod`,
  mpa: `apps/mpa/dockerfile.prod`,
}
const IMAGES = Object.keys(DOCKERFILES) as Image[]

/** A file or folder an image needs that no import shows. */
interface Input {
  path: string
  why: string
  /** Narrows a folder to the files that are read. */
  only?: RegExp
  /** Written by a task and ignored by git, so it may be absent. */
  generated?: boolean
}

const TAILWIND: Input = { path: `libs/ui`, why: `Tailwind scans it as text (sources.css)` }

/** What a Vite app's build reads beside its imports, and the nginx that serves it. */
const nginxApp = (app: `spa` | `admin`): Input[] => [
  { path: `apps/${app}/index.html`, why: `Vite's entry page` },
  { path: `apps/${app}/public`, why: `Vite copies it into the build` },
  { path: `apps/${app}/nginx.conf`, why: `the last stage copies it` },
  TAILWIND,
]

const INPUTS: Record<Image, Input[]> = {
  api: [
    { path: `libs/server/db/migrations`, why: `db-migrate.ts reads the SQL files` },
    ...[`engine-queue/lead-brief`, `engine-queue/plan-brief`, `engine-review/direction-brief`].map(
      (name) => ({
        path: `libs/server/${name}.md`,
        why: `the engine code under libs/server names it by URL`,
      }),
    ),
    {
      path: `libs/server/blog/seed-posts`,
      only: /\.md$/,
      why: `the worker and the demo seed read the posts (seed-posts.ts)`,
    },
  ],
  spa: [
    ...nginxApp(`spa`),
    ...[`public-env.allow`, `runtime-config.sh`, `csp-connect.sh`, `upload-sourcemaps.sh`]
      .map((file) => ({ path: `apps/spa/${file}`, why: `a later stage copies it` })),
  ],
  admin: [
    ...nginxApp(`admin`),
    { path: `apps/mpa/post-figures.tsx`, why: `the blog editor previews the figures` },
    { path: `apps/mpa/islands/post`, why: `vite.config.ts reads the folder; a glob bundles it` },
  ],
  mpa: [
    { path: `apps/mpa/routes`, why: `an import.meta.glob loads the pages (main.ts)` },
    { path: `apps/mpa/islands`, why: `an import.meta.glob loads them (client.ts)` },
    { path: `apps/mpa/static`, why: `the build serves these files` },
    ...Object.entries(VIDEO_FILES).map(([file, folder]) => ({
      path: `${folder.name}${file}`,
      why: `the video route serves it`,
    })),
    ...[`covers`, `og`].map((folder) => ({
      path: `libs/server/blog/seed-posts/${folder}`,
      why: `routes/blog/${folder} serves the pictures`,
    })),
    { path: `apps/mpa/changelog.json`, why: `vite.config.ts reads it`, generated: true },
    TAILWIND,
  ],
}

const MAIL = { "i18n/mail": `mail is written by the API and the engine` }

/** Folders an image copies along with their parent and never loads. */
const UNUSED: Record<Image, Record<string, string>> = {
  api: {
    "libs/server/engine-mirror": `only the engine's scripts load it`,
    "libs/server/engine-projects": `only the engine's scripts load it`,
    "i18n/site": `copied with i18n; only the web apps show these words`,
  },
  spa: MAIL,
  admin: MAIL,
  mpa: MAIL,
}

/** The sources of every `COPY` and `ADD` that reads the build context. */
function copySources(dockerfile: string): string[] {
  return instructions(dockerfile).flatMap((line) => {
    const [name, ...words] = line.split(/\s+/)
    if (!/^(COPY|ADD)$/i.test(name) || words.some((word) => word.startsWith(`--from=`))) return []
    return words.filter((word) => !word.startsWith(`--`)).slice(0, -1)
      .map((source) => source.replace(/^\.\//, ``).replace(/\/$/, ``))
  })
}

/** Whether copying `source`, a file or a folder, takes `path` along. */
function covers(source: string, path: string): boolean {
  return source === `.` || path === source || path.startsWith(`${source}/`)
}

/** The `files` no source copies, or that `.dockerignore` keeps out of the build context. */
function uncovered(files: string[], sources: string[], rules: string): string[] {
  return files.filter((path) =>
    isIgnored(rules, path) || !sources.some((source) => covers(source, path))
  )
}

/** The `tracked` files the Dockerfile puts in the image that would not mark it as affected. */
function unmarked(image: Image, dockerfile: string, tracked: string[], rules: string): string[] {
  const sources = copySources(dockerfile)
  return tracked.filter((path) =>
    sources.some((source) => covers(source, path)) && !isIgnored(rules, path) &&
    !Object.keys(UNUSED[image]).some((folder) => covers(folder, path)) &&
    !affectedBy([path]).has(image)
  )
}

/** The files a listed input stands for; none when it is gone. */
function inputFiles({ path, only, generated }: Input, tracked: string[]): string[] {
  if (generated) return [path]
  return tracked.filter((file) => covers(path, file) && (only?.test(file) ?? true))
}

/** The excepted folders that are gone or that the Dockerfile no longer copies. */
function deadExceptions(folders: string[], dockerfile: string, tracked: string[]): string[] {
  const sources = copySources(dockerfile)
  return folders.filter((folder) =>
    !tracked.some((path) => covers(folder, path)) ||
    !sources.some((source) => covers(source, folder))
  )
}

/** What an image's tests read: its Dockerfile, the files it needs and the repository. */
async function imageFacts(image: Image) {
  const read = (path: string) => Deno.readTextFile(`${ROOT}${path}`)
  const tracked = await trackedFiles(ROOT)
  const listed = INPUTS[image].flatMap((input) => inputFiles(input, tracked))
  return {
    dockerfile: await read(DOCKERFILES[image]),
    base: copySources(await read(`Dockerfile.base`)),
    rules: await read(`.dockerignore`),
    tracked,
    listed,
    needed: [...new Set([...await localFiles(ENTRIES[image]), ...listed])],
  }
}

for (const image of IMAGES) {
  const path = DOCKERFILES[image]

  Deno.test(`the ${image} image copies every file it loads or lists`, async () => {
    const { dockerfile, base, rules, tracked, listed, needed } = await imageFacts(image)
    expect(
      INPUTS[image].filter((input) => inputFiles(input, tracked).length === 0),
      `these listed inputs are gone; fix INPUTS in tests/affected-graph.test.ts`,
    ).toEqual([])
    expect(
      uncovered(needed, [...base, ...copySources(dockerfile)], rules),
      `add a COPY line to ${path} (or a .dockerignore exception) for these files`,
    ).toEqual([])
    expect(
      listed.filter((file) => !affectedBy([file]).has(image)),
      `give ${image} to these files' rows in TABLE of infra/scripts/affected.ts`,
    ).toEqual([])
  })

  Deno.test(`the ${image} image copies nothing that leaves it unaffected`, async () => {
    const { dockerfile, rules, tracked } = await imageFacts(image)
    expect(
      unmarked(image, dockerfile, tracked, rules),
      `narrow the COPY lines of ${path}, or give ${image} to these files' rows in TABLE`,
    ).toEqual([])
    expect(
      deadExceptions(Object.keys(UNUSED[image]), dockerfile, tracked),
      `remove these folders from UNUSED in tests/affected-graph.test.ts`,
    ).toEqual([])
  })

  Deno.test(`each COPY line of the ${image} image is needed`, async () => {
    const { dockerfile, base, rules, needed } = await imageFacts(image)
    const lines = instructions(dockerfile)
    const copies = lines.filter((line) => copySources(line).length > 0)
    expect(copies.length).toBeGreaterThan(0)
    const dead = copies.filter((copy) => {
      const rest = lines.filter((line) => line !== copy).join(`\n`)
      return uncovered(needed, [...base, ...copySources(rest)], rules).length === 0
    })
    expect(dead, `remove these lines from ${path}, or list what needs them in INPUTS`).toEqual([])
  })

  for (const copy of [`COPY . .`, ...(image === `api` ? [] : [`COPY libs libs`])]) {
    Deno.test(`${copy} in the ${image} image would copy files that leave it unaffected`, async () => {
      const { dockerfile, rules, tracked } = await imageFacts(image)
      expect(unmarked(image, `${dockerfile}\n${copy}`, tracked, rules)).not.toEqual([])
    })
  }
}

Deno.test(`a COPY covers its folder or exact file, not a path that only starts like it`, () => {
  const sources = copySources(`COPY --chown=1000:1000 libs/ui libs/ui\nADD ./deno.lock ./`)
  const files = [`libs/ui/a.ts`, `libs/ui-extra/a.ts`, `deno.lock`, `deno.lock.bak`]
  expect(uncovered(files, sources, ``)).toEqual([`libs/ui-extra/a.ts`, `deno.lock.bak`])
})

Deno.test(`every source of a COPY counts, and a COPY --from counts none`, () => {
  expect(copySources(`COPY a b/ dest/\nCOPY --from=build /app/c c\nRUN cp d e`))
    .toEqual([`a`, `b`])
})

Deno.test(`the manifests and vendored files of Dockerfile.base count as copied`, async () => {
  const base = copySources(await Deno.readTextFile(`${ROOT}Dockerfile.base`))
  expect(uncovered([`deno.jsonc`, `infra/vendor/.gitkeep`], base, ``)).toEqual([])
})

Deno.test(`a copied file that .dockerignore keeps out is not covered`, () => {
  expect(uncovered([`apps/a.ts`, `apps/b.ts`], [`apps`], `apps/b.ts`)).toEqual([`apps/b.ts`])
})

Deno.test(`a listed input that is gone stands for no file, unless it is generated`, () => {
  const gone = { path: `apps/gone`, why: `` }
  expect(inputFiles(gone, [`apps/gone-too.ts`])).toEqual([])
  expect(inputFiles({ ...gone, generated: true }, [])).toEqual([`apps/gone`])
})

Deno.test(`an excepted folder that is gone or no longer copied is reported`, () => {
  expect(deadExceptions([`a/kept`, `a/gone`, `b`], `COPY a a`, [`a/kept/x`, `b/x`]))
    .toEqual([`a/gone`, `b`])
})

/** What the specs and scripts of a CI step load; a change to any of it must make the step needed. */
const SPECS = [...sources(`e2e`), `tests/stack-database.ts`]
const STEP_ENTRIES: Record<string, string[]> = {
  browser: SPECS,
  "e2e-full": SPECS,
  runtimes: [`tests/stack-database.ts`, `tests/runtimes/check.ts`],
}

for (const [step, entries] of Object.entries(STEP_ENTRIES)) {
  Deno.test(`every file the ${step} step loads makes it needed`, async () => {
    const files = await localFiles(entries)
    const missed = files.filter((path) => !stepsFor([path]).has(step))
    expect(missed, `add these files' folders to ${step} in CI_STEPS of infra/scripts/affected.ts`)
      .toEqual([])
  })
}

Deno.test(`#3409 only the app and each other load the files that spare the hidden specs`, async () => {
  const modules = await graphOf([
    ...new Set([
      ...Object.values(ENTRIES).flat(),
      ...TIERS[`seed-hidden`].map((name) => `e2e/${name}`),
    ]),
  ])
  const importers = new Map<string, string[]>()
  for (const { specifier, dependencies } of modules) {
    for (const from of localPath(specifier)) {
      for (const { code, type } of dependencies ?? []) {
        for (const to of [code, type].flatMap((end) => localPath(end?.specifier))) {
          importers.set(to, [...importers.get(to) ?? [], from])
        }
      }
    }
  }
  const allowed = new Set([...SHOWN_ONLY, `apps/spa/src/app.tsx`])
  const shared = [...SHOWN_ONLY].flatMap((path) =>
    (importers.get(path) ?? [`nothing`]).filter((from) => !allowed.has(from))
      .map((from) => `${path} (loaded by ${from})`)
  )
  expect(shared, `remove these files from SHOWN_ONLY of infra/scripts/affected.ts`).toEqual([])
  const tests = [...importers.keys()].filter((path) => /\.test\.tsx?$/.test(path))
  expect(tests, `an app or a hidden spec loads these tests: move what it needs out of them`)
    .toEqual([])
})

/** Runs `deno task affected --check-scopes` with exactly these `AFFECTED_*` variables. */
async function checkScopes(env: Record<string, string>) {
  const { AFFECTED_BASE: _base, AFFECTED_SCOPES: _scopes, AFFECTED_TIERS: _tiers, ...rest } = Deno
    .env.toObject()
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [`task`, `-q`, `affected`, `--check-scopes`],
    cwd: fromFileUrl(new URL(`../`, import.meta.url)),
    clearEnv: true,
    env: { ...rest, ...env },
  }).output()
  const decoder = new TextDecoder()
  return { code, stdout: decoder.decode(stdout), stderr: decoder.decode(stderr) }
}

const HEAD_SCOPES = `check,secrets,integration`

for (
  const [name, env, code, says] of [
    [`no scopes`, {}, 0, ``],
    [`empty scopes`, { AFFECTED_SCOPES: `` }, 0, ``],
    [`every needed step listed`, { AFFECTED_BASE: `HEAD`, AFFECTED_SCOPES: HEAD_SCOPES }, 0, ``],
    [
      `a needed step missing`,
      { AFFECTED_BASE: `HEAD`, AFFECTED_SCOPES: `check,secrets` },
      1,
      `integration`,
    ],
    [`a bad base`, { AFFECTED_BASE: `--all`, AFFECTED_SCOPES: HEAD_SCOPES }, 1, `browser`],
    [`no base`, { AFFECTED_SCOPES: HEAD_SCOPES }, 1, `browser`],
    [
      `every needed tier listed`,
      { AFFECTED_BASE: `HEAD`, AFFECTED_TIERS: `issuemill,core` },
      0,
      ``,
    ],
    [`a needed tier missing`, { AFFECTED_TIERS: `issuemill,core` }, 1, `seed-hidden`],
  ] as const
) {
  Deno.test(`the scope check with ${name} exits ${code}`, async () => {
    const result = await checkScopes(env)
    expect(result.stderr).toContain(says)
    expect(result.code).toBe(code)
  })
}
