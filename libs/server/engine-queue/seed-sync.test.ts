import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ghCli } from "./github.ts"
import { hourlySeedSyncs, readSeedLags, type SeedSyncDeps } from "./seed-sync.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"
import { issue } from "./testing/sample.ts"

const SHOP = `acme/shop`
const BLOG = `acme/blog`
const CLIENT = `client-co/site`
const HOUR = 60 * 60 * 1000
const START = Date.parse(`2026-12-01T00:00:00Z`)

const shaOf = (char: string) => char.repeat(40)

/** Gives `repo` a `.seed/commit` of `sha` that Seed is `behind` commits past. */
function seedApp(fake: FakeGh, repo: string, behind: number, sha = shaOf(`a`)) {
  fake.mainFiles.set(`${repo}:.seed/commit`, `${sha}\n`)
  fake.compares.set(`spy4x/seed:${sha}...HEAD`, String(behind))
  if (!fake.issues.has(repo)) fake.issues.set(repo, [])
}

/** Opens issue `n` of `repo` with `title`, `body` and `author`. */
function openIssue(
  fake: FakeGh,
  repo: string,
  n: number,
  title: string,
  body = ``,
  author = `acme`,
) {
  const opened = { ...issue(n), title, body, author: { login: author } }
  fake.issues.set(repo, [...fake.issues.get(repo) ?? [], opened])
}

/** The step over {@link SHOP}, `behind` commits behind, with a clock and switches to turn. */
function setup(behind = 50, repos: string[] = [SHOP]) {
  const fake = fakeGh()
  seedApp(fake, SHOP, behind)
  const world = { now: START, paused: null as string | null, repos, log: [] as string[] }
  const stop = new AbortController()
  const deps: SeedSyncDeps = {
    github: ghCli(fake.exec),
    paused: () => Promise.resolve(world.paused),
    repos: () => Promise.resolve(world.repos),
    now: () => world.now,
    log: (line) => world.log.push(line),
    signal: stop.signal,
  }
  return { fake, world, stop, deps, pass: hourlySeedSyncs(deps) }
}

/** The `gh issue create` and `gh issue edit` commands run. */
const writes = (fake: FakeGh) =>
  fake.calls.filter(([, a, b]) => a === `issue` && (b === `create` || b === `edit`))
const creates = (fake: FakeGh) => writes(fake).filter((argv) => argv[2] === `create`)
const lists = (fake: FakeGh) => fake.calls.filter(([, a, b]) => a === `issue` && b === `list`)
const after = (argv: string[], flag: string) => argv[argv.indexOf(flag) + 1]

Deno.test(`an app 49 commits behind Seed is read and gets no sync issue`, async () => {
  const { fake, world, pass } = setup(49)
  openIssue(fake, SHOP, 3, `chore(seed): sync Seed to 354f6fbe`)
  await pass()
  expect(fake.calls.map((argv) => argv[2])).toContain(
    `repos/spy4x/seed/compare/${shaOf(`a`)}...HEAD`,
  )
  expect(writes(fake)).toEqual([])
  expect(world.log).toEqual([])
})

Deno.test(`an app 50 commits behind Seed gets a sync issue with its labels and commit`, async () => {
  const { fake, world, pass } = setup(50)
  await pass()
  expect(writes(fake).length).toBe(1)
  const [create] = creates(fake)
  expect(after(create, `-R`)).toBe(SHOP)
  expect(after(create, `--title`)).toBe(`Seed sync: 50 commits behind`)
  expect(create.filter((_, i) => create[i - 1] === `--label`)).toEqual([
    `enhancement`,
    `p1-tooling`,
    `origin-agent`,
  ])
  const body = after(create, `--body`)
  expect(body.split(`\n`).slice(0, 4)).toEqual([
    `<!-- agent -->`,
    `<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"other","why":"The project fell behind its template."} -->`,
    `<!-- seed-sync -->`,
    `## In short`,
  ])
  for (
    const part of [
      `## Why it matters`,
      `## What I suggest`,
      `## Done when`,
      `<details><summary>Evidence</summary>`,
      `- Recorded Seed commit: ${shaOf(`a`)}`,
      `https://github.com/spy4x/seed/compare/${shaOf(`a`)}...main`,
    ]
  ) expect(body).toContain(part)
  expect(world.log).toEqual([`seed-sync: filed ${SHOP}#1: ${SHOP} is 50 commits behind Seed`])
})

Deno.test(`a second pass an hour later adopts the issue the first filed`, async () => {
  const { fake, world, pass } = setup(60)
  await pass()
  world.now += HOUR
  await pass()
  expect(lists(fake).length).toBe(2)
  expect(creates(fake).length).toBe(1)
})

Deno.test(`a pass within an hour of the last one reads nothing`, async () => {
  const { fake, world, pass } = setup(49)
  await pass()
  const calls = fake.calls.length
  expect(calls).toBeGreaterThan(0)
  world.now += HOUR - 1
  await pass()
  expect(fake.calls.length).toBe(calls)
  world.now += 1
  await pass()
  expect(fake.calls.length).toBe(2 * calls)
})

Deno.test(`a clock moved back does not stop the step for hours`, async () => {
  const { fake, world, pass } = setup(49)
  await pass()
  const calls = fake.calls.length
  world.now -= 5 * HOUR
  await pass()
  expect(calls).toBeGreaterThan(0)
  expect(fake.calls.length).toBe(2 * calls)
})

Deno.test(`the engine's title is renamed once past a higher multiple of 50, the body kept`, async () => {
  const { fake, world, pass } = setup(99)
  openIssue(fake, SHOP, 7, `Seed sync: 50 commits behind`, `a lead narrowed this`)
  await pass()
  expect(lists(fake).length).toBe(1)
  expect(writes(fake)).toEqual([])
  seedApp(fake, SHOP, 100)
  world.now += HOUR
  await pass()
  world.now += HOUR
  await pass()
  expect(writes(fake)).toEqual([
    [`gh`, `issue`, `edit`, `7`, `-R`, SHOP, `--title`, `Seed sync: 100 commits behind`],
  ])
})

Deno.test(`of two issues in the engine's title form only the newest is renamed`, async () => {
  const { fake, pass } = setup(200)
  openIssue(fake, SHOP, 9, `Seed sync: 60 commits behind`)
  openIssue(fake, SHOP, 4, `Seed sync: 51 commits behind`)
  await pass()
  expect(writes(fake).map((argv) => argv[3])).toEqual([`9`])
})

const SYNC_TITLES = [
  `chore(seed): sync Seed to 354f6fbe`,
  `chore(seed): sync Seed to e12bef01 (admin Files tab)`,
  `Take Seed's changes up to 13 November (step 1 of 15)`,
  `Take Seed's changes up to its newest commit (step 15 of 15)`,
  `chore(seed): sync Seed past the import mover`,
  `chore(seed): take Seed through 2dd6b169`,
  `Seed sync: the admin tab (step 2 of 3)`,
  `chore(seed): take Seed's changes up to the product activity hook`,
  `chore: take Seed through the palette records (seed#1041)`,
]

const OTHER_TITLES = [
  `File a Seed sync before an app falls far behind`,
  `Self-improving product: daily signals from Seed, filed issues`,
  `Seed fixes since November are missing, one blocks password reset`,
  `Sync the Seed bot check and client IP logging`,
  `chore: sync Seed bot check and client IP`,
  `CI: measure Seed's split pipeline over 20 runs`,
  `chore(sync): take Seed's overridable import skip`,
  `chore(seed): take Seed's import input state for the column mapper`,
  `Blog covers as hand-coded SVG (from Seed)`,
]

Deno.test(`a sync issue in a person's or a lead's words is adopted and left alone`, async () => {
  for (const title of SYNC_TITLES) {
    const { fake, pass } = setup(500)
    openIssue(fake, SHOP, 3, title)
    await pass()
    expect({ title, lists: lists(fake).length, writes: writes(fake) })
      .toEqual({ title, lists: 1, writes: [] })
  }
})

Deno.test(`an issue that only mentions Seed does not stop the filing`, async () => {
  for (const title of OTHER_TITLES) {
    const { fake, pass } = setup(500)
    openIssue(fake, SHOP, 3, title)
    await pass()
    expect({ title, creates: creates(fake).length }).toEqual({ title, creates: 1 })
  }
})

Deno.test(`the marker in a body marks a sync issue whatever its title says`, async () => {
  const { fake, pass } = setup(500)
  openIssue(fake, SHOP, 3, `Catch up with the template`, `<!-- agent -->\n<!-- seed-sync -->\n`)
  await pass()
  expect(lists(fake).length).toBe(1)
  expect(writes(fake)).toEqual([])
})

Deno.test(`the marker line counts with CRLF endings and as the last line`, async () => {
  for (
    const body of [
      `<!-- agent -->\r\n<!-- seed-sync -->\r\nmore\r\n`,
      `<!-- agent -->\n<!-- seed-sync -->`,
    ]
  ) {
    const { fake, pass } = setup(500)
    openIssue(fake, SHOP, 3, `Catch up with the template`, body)
    await pass()
    expect({ body, writes: writes(fake) }).toEqual({ body, writes: [] })
  }
})

Deno.test(`a marker that shares its line with other text does not stop the filing`, async () => {
  for (
    const body of [
      `The engine looks for <!-- seed-sync --> in a body.`,
      `<!-- seed-sync --> is the marker it looks for.`,
      `> <!-- seed-sync -->`,
      `The marker is \`<!-- seed-sync -->`,
    ]
  ) {
    const { fake, pass } = setup(500)
    openIssue(fake, SHOP, 3, `Catch up with the template`, body)
    await pass()
    expect({ body, creates: creates(fake).length }).toEqual({ body, creates: 1 })
  }
})

Deno.test(`a person's sync issues left in charge are one log line with the highest number`, async () => {
  const { fake, world, pass } = setup(500)
  openIssue(fake, SHOP, 4, SYNC_TITLES[0])
  openIssue(fake, SHOP, 12, SYNC_TITLES[1])
  openIssue(fake, SHOP, 8, SYNC_TITLES[2])
  await pass()
  expect(writes(fake)).toEqual([])
  expect(world.log).toEqual([`seed-sync: ${SHOP}#12 is taken as its Seed sync; none filed`])
})

Deno.test(`the engine's own open sync issue is not logged as adopted`, async () => {
  for (const others of [[], [9]]) {
    const { fake, world, pass } = setup(99)
    openIssue(fake, SHOP, 7, `Seed sync: 50 commits behind`)
    for (const n of others) openIssue(fake, SHOP, n, SYNC_TITLES[0])
    await pass()
    expect({ others, writes: writes(fake), log: world.log })
      .toEqual({ others, writes: [], log: [] })
  }
})

Deno.test(`a stranger's issue in the engine's title form neither stops the filing nor is renamed`, async () => {
  const { fake, pass } = setup(500)
  openIssue(fake, SHOP, 3, `Seed sync: 50 commits behind`, `<!-- seed-sync -->`, `mallory`)
  await pass()
  expect(writes(fake).map((argv) => argv[2])).toEqual([`create`])
})

Deno.test(`the owner's login in another letter case still counts as the owner's`, async () => {
  const { fake, pass } = setup(500)
  openIssue(fake, SHOP, 3, `chore(seed): sync Seed to 354f6fbe`, ``, `Acme`)
  await pass()
  expect(lists(fake).length).toBe(1)
  expect(writes(fake)).toEqual([])
})

Deno.test(`a failed issue list files nothing and says so`, async () => {
  const { fake, world, pass } = setup(500)
  fake.issues.delete(SHOP)
  await pass()
  expect(writes(fake)).toEqual([])
  expect(world.log.length).toBe(1)
  expect(world.log[0]).toContain(`seed-sync: ${SHOP} failed: gh issue list`)
})

Deno.test(`a list of 1000 open issues may be cut, so nothing is filed`, async () => {
  for (const [count, filed] of [[999, 1], [1000, 0]]) {
    const { fake, world, pass } = setup(500)
    for (let n = 1; n <= count; n++) openIssue(fake, SHOP, n, `Issue ${n}`)
    await pass()
    expect(after(lists(fake)[0], `--limit`)).toBe(`1000`)
    expect({ count, creates: creates(fake).length }).toEqual({ count, creates: filed })
    expect(world.log.length).toBe(1)
  }
})

Deno.test(`a failed create is a log line and the next app is still settled`, async () => {
  const { fake, world, pass } = setup(500, [SHOP, BLOG])
  seedApp(fake, BLOG, 70, shaOf(`b`))
  fake.refused.add(`create ${SHOP}`)
  await pass()
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([SHOP, BLOG])
  expect(world.log[0]).toContain(`seed-sync: ${SHOP} failed: gh issue create failed`)
  expect(world.log[1]).toContain(`seed-sync: filed ${BLOG}#1`)
})

Deno.test(`an app with no .seed/commit is not compared and not listed`, async () => {
  const { fake } = setup(70)
  expect(await readSeedLags(ghCli(fake.exec), [BLOG, SHOP])).toEqual([{ repo: SHOP, behind: 70 }])
  expect(fake.calls.filter((argv) => argv[2].includes(`/compare/`)).length).toBe(1)
})

Deno.test(`a .seed/commit that is no sha is unknown and is not compared`, async () => {
  const { fake, world, pass } = setup(70)
  fake.mainFiles.set(`${SHOP}:.seed/commit`, `main\n`)
  expect(await readSeedLags(ghCli(fake.exec), [SHOP])).toEqual([{ repo: SHOP, behind: null }])
  await pass()
  expect(fake.calls.filter((argv) => argv[2].includes(`/compare/`))).toEqual([])
  expect(writes(fake)).toEqual([])
  expect(world.log).toEqual([
    `seed-sync: lag of ${SHOP} not read: .seed/commit holds no commit sha`,
  ])
})

Deno.test(`a compare that fails leaves that app unknown and reads the others`, async () => {
  const { fake } = setup(70)
  // 404: Seed does not know the commit. 502: GitHub did not answer.
  fake.mainFiles.set(`${BLOG}:.seed/commit`, shaOf(`b`))
  fake.mainFiles.set(`acme/api:.seed/commit`, shaOf(`c`))
  fake.failing.add(`spy4x/seed:${shaOf(`c`)}...HEAD`)
  expect(await readSeedLags(ghCli(fake.exec), [BLOG, `acme/api`, SHOP])).toEqual([
    { repo: BLOG, behind: null },
    { repo: `acme/api`, behind: null },
    { repo: SHOP, behind: 70 },
  ])
})

Deno.test(`a repository of another owner is never read and gets no issue`, async () => {
  const { fake, pass } = setup(500, [CLIENT, `Acme/shop`])
  seedApp(fake, CLIENT, 500)
  seedApp(fake, `Acme/shop`, 500)
  await pass()
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([`Acme/shop`])
  expect(fake.calls.filter((argv) => argv.join(` `).includes(CLIENT))).toEqual([])
  expect(await readSeedLags(ghCli(fake.exec), [CLIENT])).toEqual([])
  expect(fake.calls.filter((argv) => argv.join(` `).includes(CLIENT))).toEqual([])
})

Deno.test(`the own pause reads nothing and does not use up the hour`, async () => {
  const { fake, world, pass } = setup(500)
  world.paused = `limits`
  await pass()
  expect(fake.calls).toEqual([])
  world.paused = null
  await pass()
  expect(creates(fake).length).toBe(1)
})

Deno.test(`an aborted signal starts no further app`, async () => {
  const { fake, stop, deps } = setup(500, [SHOP, BLOG])
  seedApp(fake, BLOG, 500, shaOf(`b`))
  await hourlySeedSyncs({ ...deps, log: () => stop.abort() })()
  expect(creates(fake).map((argv) => after(argv, `-R`))).toEqual([SHOP])
  const calls = fake.calls.length
  await hourlySeedSyncs(deps)()
  expect(fake.calls.length).toBe(calls)
})

Deno.test(`projects that cannot be read are a log line and are read again next pass`, async () => {
  const { fake, world, deps } = setup(500)
  let reads = 0
  const pass = hourlySeedSyncs({
    ...deps,
    repos: () => ++reads === 1 ? Promise.reject(new Error(`db down`)) : Promise.resolve([SHOP]),
  })
  await pass()
  expect(world.log).toEqual([`seed-sync: live projects not read: db down`])
  await pass()
  expect(creates(fake).length).toBe(1)
})
