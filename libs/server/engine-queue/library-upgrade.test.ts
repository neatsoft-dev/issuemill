import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { hourlyLibraryUpgrades, type LibraryUpgradeDeps } from "./library-upgrade.ts"
import { runtimeScratchFiles } from "./scratch-tree.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const LIB = `acme/preact-components`
const UI = `@acme/preact-ui`
const CN = `@acme/preact-cn`
const TS = `acme/ts-libs`
const PLATFORM = `@acme/platform`
const SHOP = `acme/shop`
const BLOG = `acme/blog`
const CLIENT = `client-co/site`
const HOUR = 60 * 60 * 1000
const START = Date.parse(`2026-12-01T00:00:00Z`)

const recipe = (jsr: string[], apps?: string[]) =>
  JSON.stringify({ bump: [`deno`], checks: [], tag: `v{version}`, jsr, ...(apps ? { apps } : {}) })

/** A changelog whose `versions` each have an upgrade note, under an Unreleased one. */
const changelog = (...versions: string[]) =>
  [`# Changelog`, `## Unreleased`, `### Upgrade`, ...versions.map((v) => `## ${v}\n\n### Upgrade`)]
    .join(`\n\n`)

/** Root `imports` that pin each of `names` at `version`, keyed by its own name. */
const pins = (version: string, ...names: string[]) =>
  Object.fromEntries(names.map((name) => [name, `jsr:${name}@${version}`]))

/** A stub `scratch` for tests that never open a bump PR. */
const noScratch: LibraryUpgradeDeps[`scratch`] = {
  home: `/nonexistent`,
  files: runtimeScratchFiles,
  run: () => Promise.reject(new Error(`unexpected scratch command`)),
  withoutCi: () => Promise.resolve(false),
}

/** Runs the hourly step and waits for it to finish. */
const runStep = async (deps: LibraryUpgradeDeps) => {
  const step = hourlyLibraryUpgrades(deps)
  step.start()
  await step.idle()
}

/** The step over `repos`, with the library {@link LIB} at `newest` and fakes to turn. */
function setup(newest = `19.4.0`, repos = [LIB, SHOP]) {
  const fake = fakeGh()
  const jsr = new Map<string, string>()
  const missing = new Set<string>()
  const fetched: string[] = []
  const world = { now: START, paused: null as string | null, repos, log: [] as string[] }
  const stop = new AbortController()
  const deps: LibraryUpgradeDeps = {
    scratch: noScratch,
    github: ghCli(fake.exec),
    fetch: (url) => {
      fetched.push(url)
      const pkg = url.slice(`https://jsr.io/`.length, -`/meta.json`.length)
      const latest = jsr.get(pkg)
      if (!latest || missing.has(pkg)) return Promise.resolve(new Response(null, { status: 404 }))
      return Promise.resolve(Response.json({ latest, versions: { [latest]: {} } }))
    },
    paused: () => Promise.resolve(world.paused),
    repos: () => Promise.resolve(world.repos),
    now: () => world.now,
    log: (line) => world.log.push(line),
    signal: stop.signal,
  }
  library(fake, jsr, LIB, [UI, CN], newest)
  const step = hourlyLibraryUpgrades(deps)
  const pass = async () => {
    step.start()
    await step.idle()
  }
  return { fake, jsr, missing, fetched, world, stop, deps, pass }
}

/** Makes `repo` a library that publishes `names`, the newest at `newest`. */
function library(
  fake: FakeGh,
  jsr: Map<string, string>,
  repo: string,
  names: string[],
  newest: string,
  notes?: string,
  apps?: string[],
) {
  fake.mainFiles.set(`${repo}:.ringmaster/release.json`, recipe(names, apps))
  if (notes !== undefined) fake.mainFiles.set(`${repo}:CHANGELOG.md`, notes)
  for (const name of names) jsr.set(name, newest)
}

/** Gives `repo` a root manifest `file` with `imports`, and no open or closed issue. */
function app(fake: FakeGh, repo: string, imports: Record<string, string>, file = `deno.json`) {
  fake.mainFiles.set(`${repo}:${file}`, JSON.stringify({ imports }))
  if (!fake.issues.has(repo)) fake.issues.set(repo, [])
  if (!fake.stepHits.has(repo)) fake.stepHits.set(repo, [])
}

/** Opens issue `n` of {@link SHOP}. */
function openIssue(fake: FakeGh, n: number, title: string, body = ``, author = `acme`) {
  const opened = { ...issue(n), title, body, author: { login: author } }
  fake.issues.set(SHOP, [...fake.issues.get(SHOP) ?? [], opened])
}

/** A closed issue `n` of {@link SHOP} with `title`, closed for `reason`. */
function closedIssue(fake: FakeGh, n: number, title: string, reason: string, body = ``) {
  const hit = { number: n, title, body, author: { login: `acme` } }
  fake.stepHits.set(SHOP, [...fake.stepHits.get(SHOP) ?? [], hit])
  const repository_url = `https://api.github.com/repos/${SHOP}`
  const rest = { number: n, state: `closed`, state_reason: reason, repository_url }
  fake.restIssues.set(`${SHOP}#${n}`, rest)
}

const writes = (fake: FakeGh) =>
  fake.calls.filter(([, a, b]) => a === `issue` && (b === `create` || b === `edit`))
const creates = (fake: FakeGh) => writes(fake).filter((argv) => argv[2] === `create`)
const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]
const titles = (fake: FakeGh) => creates(fake).map((argv) => after(argv, `--title`))
const lists = (fake: FakeGh) =>
  fake.calls.filter((argv) => argv[2] === `list` && argv.includes(`open`))
const reads = (fake: FakeGh, path: string) =>
  fake.calls.filter((argv) => argv[2] === `repos/${path}`).length

/** The titles filed for {@link SHOP} pinning `imports`, with {@link LIB} at `newest`. */
async function filedFor(imports: Record<string, string>, newest = `19.4.0`, notes?: string) {
  const { fake, jsr, pass } = setup(newest)
  library(fake, jsr, LIB, [UI, CN], newest, notes)
  app(fake, SHOP, imports)
  await pass()
  return titles(fake)
}

const TITLE = (version: string) => `Library upgrade: preact-components ${version}`

Deno.test(`an app a major behind gets an issue for that major, with its labels and body`, async () => {
  const { fake, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  await pass()
  expect(writes(fake).length).toBe(1)
  const [create] = creates(fake)
  expect(after(create, `-R`)).toBe(SHOP)
  expect(after(create, `--title`)).toBe(TITLE(`19.0.0`))
  expect(create.filter((_, i) => create[i - 1] === `--label`)).toEqual([
    `enhancement`,
    `p1-tooling`,
    `origin-agent`,
  ])
  const body = after(create, `--body`)
  expect(body.split(`\n`).slice(0, 4)).toEqual([
    `<!-- agent -->`,
    `<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"other","why":"A dependency needs an upgrade."} -->`,
    `<!-- library-upgrade ${LIB} -->`,
    `## In short`,
  ])
  const [text, evidence] = body.split(`<details><summary>Evidence</summary>`)
  for (const part of [`## Why it matters`, `## What I suggest`, `## Done when`]) {
    expect(text).toContain(part)
  }
  // The text stays true after a rename: only the evidence holds the versions at filing.
  expect(text).toContain(`the version in the title`)
  expect(text).not.toMatch(/\d+\.\d+\.\d+/)
  expect(evidence).toContain(`- Lowest pin when filed: 18.2.0`)
  expect(evidence).toContain(`- Newest version when filed: 19.4.0`)
  expect(evidence).toContain(`https://github.com/${LIB}/releases`)
  expect(world.log).toEqual([`library-upgrade: filed ${SHOP}#1: ${TITLE(`19.0.0`)}`])
})

Deno.test(`a second pass an hour later adopts the issue the first filed`, async () => {
  const { fake, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  await pass()
  world.now += HOUR
  await pass()
  expect(lists(fake).length).toBe(2)
  expect(creates(fake).length).toBe(1)
})

Deno.test(`a pass within an hour of the last one reads nothing`, async () => {
  const { fake, fetched, world, pass } = setup()
  app(fake, SHOP, pins(`19.4.0`, UI))
  await pass()
  const calls = fake.calls.length
  expect(calls).toBeGreaterThan(0)
  world.now += HOUR - 1
  await pass()
  expect([fake.calls.length, fetched.length]).toEqual([calls, 3])
  world.now += 1
  await pass()
  expect([fake.calls.length, fetched.length]).toEqual([2 * calls, 6])
})

Deno.test(`on the newest major only an upgrade note above the pin files an issue`, async () => {
  const { fake, world, pass } = setup()
  fake.mainFiles.set(`${LIB}:CHANGELOG.md`, changelog(`19.0.0`))
  app(fake, SHOP, pins(`19.0.0`, UI))
  await pass()
  expect(lists(fake)).toEqual([])
  expect(writes(fake)).toEqual([])
  fake.mainFiles.set(`${LIB}:CHANGELOG.md`, changelog(`19.2.0`, `19.0.0`))
  world.now += HOUR
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.2.0`)])
  const body = after(creates(fake)[0], `--body`)
  expect(body).toContain(`- Versions with Upgrade notes past the pin: 19.2.0\n`)
  expect(body).toContain(`https://github.com/${LIB}/blob/HEAD/CHANGELOG.md`)
})

Deno.test(`the newest upgrade note above the pin is the target`, async () => {
  const notes = changelog(`1.154.0`, `1.151.0`, `1.147.0`)
  expect(await filedFor(pins(`1.150.0`, UI), `1.156.0`, notes)).toEqual([TITLE(`1.154.0`)])
})

Deno.test(`a note at the pin, above the newest, unreleased or without Upgrade counts for nothing`, async () => {
  const pinned = pins(`1.150.0`, UI)
  const cases = [
    changelog(`1.150.0`),
    changelog(`1.157.0`),
    changelog(),
    `## 1.154.0\n\n### Added\n\n- A new export.\n\n## 1.147.0\n\n### Upgrade\n`,
  ]
  for (const notes of cases) {
    expect({ notes, filed: await filedFor(pinned, `1.156.0`, notes) })
      .toEqual({ notes, filed: [] })
    const noted = `${notes}\n\n## 1.153.0\n\n### Upgrade\n`
    expect(await filedFor(pinned, `1.156.0`, noted)).toEqual([TITLE(`1.153.0`)])
  }
})

Deno.test(`of a new major and an upgrade note the higher version is the target`, async () => {
  const pinned = pins(`18.0.0`, UI)
  expect(await filedFor(pinned, `19.4.0`, changelog(`19.2.0`))).toEqual([TITLE(`19.2.0`)])
  expect(await filedFor(pinned, `19.4.0`, changelog(`18.5.0`))).toEqual([TITLE(`19.0.0`)])
})

Deno.test(`the lowest pin of the library's packages decides, over both manifests`, async () => {
  expect(await filedFor({ ...pins(`19.0.0`, UI), ...pins(`18.1.0`, CN) }))
    .toEqual([TITLE(`19.0.0`)])
  const { fake, pass } = setup()
  app(fake, SHOP, pins(`19.0.0`, UI))
  app(fake, SHOP, pins(`18.1.0`, CN), `deno.jsonc`)
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.0.0`)])
})

Deno.test(`an aliased key, a subpath key and a range are no pin`, async () => {
  const others: Record<string, string>[] = [
    { [`${UI}-18`]: `jsr:${UI}@18.2.0` },
    { [`${UI}/button`]: `jsr:${UI}@18.2.0/button` },
    { [UI]: `jsr:${UI}@^18.2.0` },
    { [UI]: `jsr:${CN}@18.2.0` },
  ]
  for (const imports of others) {
    expect({ imports, filed: await filedFor(imports) }).toEqual({ imports, filed: [] })
    expect(await filedFor({ ...imports, [CN]: `jsr:${CN}@18.2.0/cn` }))
      .toEqual([TITLE(`19.0.0`)])
  }
})

Deno.test(`the engine's open issue is renamed to a higher target and no second is filed`, async () => {
  const { fake, world, pass } = setup(`20.1.0`)
  app(fake, SHOP, pins(`18.2.0`, UI))
  openIssue(fake, 4, TITLE(`18.5.0`))
  openIssue(fake, 7, TITLE(`19.0.0`), `a lead narrowed this`)
  await pass()
  world.now += HOUR
  await pass()
  expect(writes(fake)).toEqual([
    [`gh`, `issue`, `edit`, `7`, `-R`, SHOP, `--title`, TITLE(`20.0.0`)],
  ])
  expect(world.log).toEqual([`library-upgrade: renamed ${SHOP}#7 to ${TITLE(`20.0.0`)}`])
})

Deno.test(`an upgrade issue in a person's words or with the marker is left alone`, async () => {
  for (
    const [title, body] of [
      [`build(deps): take preact-components 19.0.0`, ``],
      [`Build(deps): Bump Preact-Components to 19`, ``],
      [`chore(deps): take preact-components 19`, ``],
      [`build(deps)!: take preact-components 19.0.0`, ``],
      [`Library upgrade: preact-components 19.0.0 (step 1 of 2)`, ``],
      [`Move to the new buttons`, `<!-- agent -->\n<!-- library-upgrade ${LIB} -->\n`],
      [`Move to the new buttons`, `<!-- agent -->\r\n<!-- library-upgrade ${LIB} -->\r\n`],
    ]
  ) {
    const { fake, pass } = setup()
    app(fake, SHOP, pins(`18.2.0`, UI))
    openIssue(fake, 3, title, body)
    await pass()
    expect({ title, lists: lists(fake).length, writes: writes(fake) })
      .toEqual({ title, lists: 1, writes: [] })
  }
})

Deno.test(`an outsider's look-alike or another library's issue does not stop the filing`, async () => {
  for (
    const [title, body, author] of [
      [TITLE(`19.0.0`), `<!-- library-upgrade ${LIB} -->`, `mallory`],
      [`Library upgrade: preact-components-extra 19.0.0`, ``, `acme`],
      [`build(deps): take ts-libs 1.154.0`, `<!-- library-upgrade ${TS} -->`, `acme`],
      [`Fix the preact-components dialog`, ``, `acme`],
      [`Read the marker`, `The line <!-- library-upgrade ${LIB} --> marks one.`, `acme`],
    ]
  ) {
    const { fake, pass } = setup()
    app(fake, SHOP, pins(`18.2.0`, UI))
    openIssue(fake, 3, title, body, author)
    await pass()
    expect({ title, writes: writes(fake).map((argv) => argv[2]) })
      .toEqual({ title, writes: [`create`] })
  }
})

const evidence = (version: string) => `Evidence\r\n- Newest version when filed: ${version}\r\n`

Deno.test(`a reverted upgrade stays closed until a newer patch ships`, async () => {
  const { fake, jsr, world, pass } = setup(`19.4.9`)
  app(fake, SHOP, pins(`18.2.0`, UI))
  closedIssue(fake, 5, TITLE(`19.0.0`), `completed`, evidence(`19.4.9`))
  await pass()
  expect(writes(fake)).toEqual([])
  jsr.set(UI, `19.4.10`)
  jsr.set(CN, `19.4.10`)
  world.now += HOUR
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.0.0`)])
})

Deno.test(`a declined upgrade allows a newer patch even after a title change`, async () => {
  const { fake, pass } = setup(`19.4.10`)
  app(fake, SHOP, pins(`18.2.0`, UI))
  closedIssue(fake, 5, TITLE(`19.0.0`), `not_planned`, evidence(`19.4.9`))
  closedIssue(fake, 6, TITLE(`19.0.0`), `not_planned`, evidence(`18.9.0`))
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.0.0`)])
})

Deno.test(`suppression logs once per closed issue and stable version across hourly passes`, async () => {
  const { fake, jsr, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  closedIssue(fake, 5, TITLE(`19.0.0`), `not_planned`, evidence(`19.4.1`))
  closedIssue(fake, 6, TITLE(`20.0.0`), `completed`, evidence(`19.4.3`))
  for (const version of [`19.4.0`, `19.4.0`, `19.4.1`, `19.4.2`]) {
    jsr.set(UI, version)
    jsr.set(CN, version)
    await pass()
    world.now += HOUR
  }
  expect(writes(fake)).toEqual([])
  expect(world.log).toHaveLength(3)
  expect(world.log[0]).toContain(`${SHOP}#5`)
  expect(world.log[1]).toContain(`${SHOP}#5`)
  expect(world.log[2]).toContain(`${SHOP}#6`)
})

Deno.test(`after 1,024 newer suppressions the oldest one can log again`, async () => {
  const { fake, jsr, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  closedIssue(fake, 5, TITLE(`19.0.0`), `duplicate`)
  for (let patch = 0; patch <= 1024; patch++) {
    jsr.set(UI, `19.4.${patch}`)
    jsr.set(CN, `19.4.${patch}`)
    await pass()
    world.now += HOUR
  }
  jsr.set(UI, `19.4.1`)
  jsr.set(CN, `19.4.1`)
  await pass()
  expect(world.log).toHaveLength(1025)
  world.now += HOUR
  jsr.set(UI, `19.4.0`)
  jsr.set(CN, `19.4.0`)
  await pass()
  expect(world.log).toHaveLength(1026)
  expect(writes(fake)).toEqual([])
})

Deno.test(`old evidence never overrides a duplicate or a later matching closure`, async () => {
  const { fake, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  closedIssue(fake, 5, TITLE(`19.0.0`), `not_planned`, evidence(`19.3.0`))
  closedIssue(fake, 6, TITLE(`19.0.0`), `duplicate`, evidence(`19.3.0`))
  await pass()
  expect(writes(fake)).toEqual([])
  expect(world.log[0]).toContain(`${SHOP}#6`)
})

Deno.test(`an upgrade closed as not planned or a duplicate at the target or past it is not filed again`, async () => {
  for (
    const [closed, reason, words, body] of [
      [`19.0.0`, `not_planned`, `not planned`, evidence(`19.3.0-beta`)],
      [`19.0.0`, `not_planned`, `not planned`],
      [`20.0.0`, `not_planned`, `not planned`],
      [`19.0.0`, `duplicate`, `duplicate`],
    ]
  ) {
    const { fake, world, pass } = setup()
    app(fake, SHOP, pins(`18.2.0`, UI))
    closedIssue(fake, 5, TITLE(closed), reason, body)
    await pass()
    expect(writes(fake)).toEqual([])
    expect(world.log).toEqual([
      `library-upgrade: ${SHOP}#5 was closed as ${words}; no ${TITLE(`19.0.0`)}`,
    ])
  }
})

Deno.test(`legacy completion, unknown reason, older target or different library allows filing`, async () => {
  for (
    const [title, reason, body] of [
      [TITLE(`19.0.0`), `completed`],
      [TITLE(`19.0.0`), `completed`, evidence(`19.4.0-beta`)],
      [TITLE(`19.0.0`), `unknown`, evidence(`19.4.0`)],
      [TITLE(`18.0.0`), `not_planned`],
      [`Library upgrade: ts-libs 99.0.0`, `not_planned`],
    ]
  ) {
    const { fake, pass } = setup()
    app(fake, SHOP, pins(`18.2.0`, UI))
    closedIssue(fake, 5, title, reason, body)
    await pass()
    expect({ title, filed: titles(fake) }).toEqual({ title, filed: [TITLE(`19.0.0`)] })
  }
})

Deno.test(`only the owner's repositories are read, and no library is an app of itself`, async () => {
  const { fake, world, pass } = setup(`19.4.0`, [CLIENT, `Acme/shop`, LIB, BLOG])
  app(fake, `Acme/shop`, pins(`18.2.0`, UI))
  app(fake, CLIENT, pins(`18.2.0`, UI))
  app(fake, LIB, pins(`18.2.0`, UI))
  await pass()
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([`Acme/shop`])
  expect(fake.calls.filter((argv) => argv.join(` `).includes(CLIENT))).toEqual([])
  expect(world.log.length).toBe(1)
})

Deno.test(`each library is read once per pass, however many apps use it`, async () => {
  const { fake, fetched, pass } = setup(`19.4.0`, [LIB, SHOP, BLOG])
  app(fake, SHOP, pins(`18.2.0`, UI))
  app(fake, BLOG, pins(`18.2.0`, UI))
  await pass()
  expect(creates(fake).length).toBe(2)
  expect(fetched).toEqual([
    `https://jsr.io/${UI}/meta.json`,
    `https://jsr.io/${UI}/meta.json`,
    `https://jsr.io/${CN}/meta.json`,
  ])
  expect(reads(fake, `${LIB}/contents/.ringmaster/release.json`)).toBe(1)
  expect(reads(fake, `${LIB}/contents/CHANGELOG.md`)).toBe(1)
  expect(reads(fake, `${SHOP}/contents/deno.json`)).toBe(1)
})

Deno.test(`a library that cannot be read is a log line and the next one is handled`, async () => {
  const broken = [`acme/bad-recipe`, `acme/no-jsr`, `acme/pre`, `acme/down`]
  const { fake, jsr, world, pass } = setup(`19.4.0`, [...broken, LIB, SHOP])
  fake.mainFiles.set(`acme/bad-recipe:.ringmaster/release.json`, `{}`)
  fake.mainFiles.set(`acme/no-jsr:.ringmaster/release.json`, recipe([`@acme/gone`]))
  library(fake, jsr, `acme/pre`, [`@acme/pre`], `2.0.0-rc.1`)
  fake.failing.add(`acme/down`)
  app(fake, SHOP, pins(`18.2.0`, UI, `@acme/gone`, `@acme/pre`))
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.0.0`)])
  // acme/down fails twice: read as a library, then as an app.
  expect(world.log.length).toBe(6)
  expect(world.log[0]).toContain(`the release recipe in acme/bad-recipe is invalid`)
  expect(world.log[1]).toBe(`library-upgrade: no version of acme/no-jsr read from JSR`)
  expect(world.log[2]).toBe(`library-upgrade: no version of acme/pre read from JSR`)
  expect(world.log[3]).toContain(`library-upgrade: acme/down failed: gh api failed`)
  expect(world.log[4]).toContain(`library-upgrade: acme/down failed: gh api failed`)
  expect(world.log[5]).toContain(`filed ${SHOP}#1`)
})

Deno.test(`a changelog that cannot be read skips that library, not the next`, async () => {
  const { fake, jsr, world, deps } = setup(`19.4.0`, [LIB, TS, SHOP])
  library(fake, jsr, TS, [PLATFORM], `2.0.0`)
  app(fake, SHOP, { ...pins(`18.2.0`, UI), ...pins(`1.0.0`, PLATFORM) })
  const github = ghCli(fake.exec)
  await runStep({
    ...deps,
    github: {
      ...github,
      mainFile: (repo, path) =>
        repo === LIB && path === `CHANGELOG.md`
          ? Promise.reject(new Error(`HTTP 502`))
          : github.mainFile(repo, path),
    },
  })
  expect(titles(fake)).toEqual([`Library upgrade: ts-libs 2.0.0`])
  expect(world.log[0]).toBe(`library-upgrade: ${LIB} failed: HTTP 502`)
})

Deno.test(`an app that cannot be read or written is a log line and the next is handled`, async () => {
  const apps = [`acme/broken`, `acme/no-list`, `acme/full`, `acme/refused`]
  const { fake, world, pass } = setup(`19.4.0`, [LIB, ...apps, SHOP])
  for (const repo of [...apps, SHOP]) app(fake, repo, pins(`18.2.0`, UI))
  fake.mainFiles.set(`acme/broken:deno.json`, `{`)
  fake.issues.delete(`acme/no-list`)
  fake.issues.set(`acme/full`, Array.from({ length: 1000 }, (_, i) => issue(i + 1)))
  fake.refused.add(`create acme/refused`)
  await pass()
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([`acme/refused`, SHOP])
  expect(world.log.length).toBe(5)
  expect(world.log[0]).toBe(`library-upgrade: deno.json of acme/broken does not parse`)
  expect(world.log[1]).toContain(`acme/no-list, preact-components, failed: gh issue list`)
  expect(world.log[2]).toBe(
    `library-upgrade: acme/full has 1000 open issues or more; no upgrade issue filed`,
  )
  expect(world.log[3]).toContain(`acme/refused, preact-components, failed: gh issue create`)
  expect(world.log[4]).toContain(`filed ${SHOP}#1`)
})

Deno.test(`one library's failure for an app does not stop the next library`, async () => {
  const { fake, jsr, world, pass } = setup(`19.4.0`, [LIB, TS, SHOP])
  library(fake, jsr, TS, [PLATFORM], `2.0.0`)
  app(fake, SHOP, { ...pins(`18.2.0`, UI), ...pins(`1.0.0`, PLATFORM) })
  fake.refused.add(`create ${SHOP}`)
  await pass()
  expect(titles(fake)).toEqual([TITLE(`19.0.0`), `Library upgrade: ts-libs 2.0.0`])
  expect(world.log.length).toBe(2)
})

Deno.test(`the own pause reads nothing and does not use up the hour`, async () => {
  const { fake, fetched, world, pass } = setup()
  app(fake, SHOP, pins(`18.2.0`, UI))
  world.paused = `limits`
  await pass()
  expect([fake.calls, fetched]).toEqual([[], []])
  world.paused = null
  await pass()
  expect(creates(fake).length).toBe(1)
})

Deno.test(`an aborted signal starts no further app`, async () => {
  const { fake, stop, deps } = setup(`19.4.0`, [LIB, SHOP, BLOG])
  app(fake, SHOP, pins(`18.2.0`, UI))
  app(fake, BLOG, pins(`18.2.0`, UI))
  await runStep({ ...deps, log: () => stop.abort() })
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([SHOP])
  const calls = fake.calls.length
  await runStep(deps)
  expect(fake.calls.length).toBe(calls)
})

Deno.test(`a missing or yanked package in recipe.jsr blocks filing`, async () => {
  const { fake, missing, world, pass } = setup(`19.4.0`, [LIB, SHOP])
  missing.add(CN)
  app(fake, SHOP, pins(`18.2.0`, UI, CN))
  await pass()
  expect(writes(fake)).toEqual([])
  expect(world.log.some((line) => line.includes(`${CN}@19.4.0 is not on JSR`))).toBe(true)
})

Deno.test(`a listed app gets a p3-medium routine issue, while an unlisted app gets none`, async () => {
  const { fake, jsr, pass } = setup(`19.4.0`, [LIB, SHOP, BLOG])
  library(fake, jsr, LIB, [UI, CN], `19.4.0`, undefined, [SHOP])
  app(fake, SHOP, pins(`19.2.0`, UI))
  app(fake, BLOG, pins(`19.2.0`, UI))
  // Listed app without scratch still files the issue, then logs the bump failure.
  await pass()
  expect(creates(fake).length).toBe(1)
  const [create] = creates(fake)
  expect(after(create, `-R`)).toBe(SHOP)
  expect(after(create, `--title`)).toBe(TITLE(`19.4.0`))
  expect(create.filter((_, i) => create[i - 1] === `--label`)).toEqual([
    `enhancement`,
    `p3-medium`,
    `origin-agent`,
  ])
})

Deno.test(`an in-progress routine issue is not renamed on a newer minor release`, async () => {
  const { fake, jsr, pass } = setup(`19.4.0`, [LIB, SHOP])
  library(fake, jsr, LIB, [UI, CN], `19.4.0`, undefined, [SHOP])
  app(fake, SHOP, pins(`19.2.0`, UI))
  const opened = {
    ...issue(7),
    title: TITLE(`19.3.0`),
    author: { login: `acme` },
    labels: [{ name: `in-progress` }],
  }
  fake.issues.set(SHOP, [opened])
  await pass()
  expect(writes(fake)).toEqual([])
})

Deno.test(`a renamed issue closed as not_planned or completed at v is not re-filed at v, but is at v+patch`, async () => {
  for (const reason of [`not_planned`, `completed`]) {
    const { fake, jsr, world, pass } = setup(`19.2.0`, [LIB, SHOP])
    library(fake, jsr, LIB, [UI, CN], `19.2.0`, undefined, [SHOP])
    app(fake, SHOP, pins(`19.0.0`, UI))
    closedIssue(fake, 5, TITLE(`19.2.0`), reason, evidence(`19.1.0`))
    await pass()
    expect(writes(fake)).toEqual([])
    jsr.set(UI, `19.2.1`)
    jsr.set(CN, `19.2.1`)
    world.now += HOUR
    await pass()
    expect(titles(fake)).toEqual([TITLE(`19.2.1`)])
  }
})
