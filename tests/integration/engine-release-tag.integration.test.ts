import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  checkAndTag,
  ghCli,
  mergeBump,
  releasesAt,
  releaseTagger,
  type ScratchFiles,
  type ScratchRun,
  sqlTagSaves,
  type TagPorts,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { hintsDuring } from "./engine-hints.ts"
import { ENGINE_GROUP, engineGroup, onAccount } from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The merge of a release's bump PR and its tag (`release-tag.ts`) on a real Postgres: which
 * `queue_releases` rows move, the guarded saves, and passes through {@link releaseTagger} with a
 * fake `gh` and a scripted git whose origin keeps the tags pushed to it. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing
 * rather than skipping.
 */

const NOW = new Date(`2026-11-29T05:00:00.000Z`)
const UI = `spy4x/preact-components`
const PR = `${UI}#7`
const SOURCE = `${UI}#5`
const OTHER = `${UI}#6`
const HEAD = `c`.repeat(40)
const SQUASH = `e`.repeat(40)
const RECIPE = {
  bump: [`deno`, `task`, `release:bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
}

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    for (const project of [`ringmaster-next`, `seed`, `preact-components`]) {
      await sql`INSERT INTO queue_projects (project, shadow, merge_on_green, updated_at)
        VALUES (${project}, ${project === `seed`}, true, ${NOW})`
    }
  },
})

/** The columns a test may set on a recorded release. */
interface Fields {
  source?: string
  issue?: string
  mergeCommit?: string | null
  error?: string | null
  attempts?: number
}

/**
 * Records the release 1.5.0 of {@link UI} in `stage`, with its bump PR {@link PR} at {@link HEAD},
 * for an issue of the live project `ringmaster-next` unless `fields` says otherwise; answers its id.
 */
async function release(sql: postgres.Sql, stage: string, fields: Fields = {}): Promise<string> {
  const id = uuidV7()
  const issue = fields.issue ?? `acme/ringmaster-next#9`
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, version, stage, pr, head, merge_commit, error,
       attempts, created_at, updated_at)
    VALUES (${id}, ${fields.source ?? SOURCE}, ${UI}, ${issue}, 'minor', ${
    sql.json(RECIPE)
  }, '1.5.0',
      ${stage}, ${PR}, ${HEAD}, ${fields.mergeCommit ?? null}, ${fields.error ?? null},
      ${fields.attempts ?? 0}, ${NOW}, ${NOW})`
  return id
}

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

/** Files that touch no disk: the scratch tree lives only in the scripted git. */
const FILES: ScratchFiles = {
  readText: () => Promise.resolve(null),
  writeText: () => Promise.resolve(),
  mkdirp: () => Promise.resolve(),
  makeTempDir: () => Promise.resolve(`/scratch/t`),
  removeTree: () => Promise.resolve(),
  readDir: () => Promise.resolve([]),
  lock: () => Promise.resolve({ release: () => Promise.resolve() }),
}

/** The bump PR, open, mergeable and green at {@link HEAD}; a merge squashes it into {@link SQUASH}. */
function greenPr(gh: FakeGh): void {
  gh.bumpViews.set(PR, {
    state: `OPEN`,
    headRefOid: HEAD,
    headRefName: `release/v1.5.0`,
    baseRefName: `main`,
    author: { login: `acme` },
    title: `chore: release 1.5.0`,
    isDraft: false,
    mergeable: `MERGEABLE`,
    statusCheckRollup: [{ name: `ci/woodpecker/pr/ci`, conclusion: `SUCCESS` }],
    mergeCommit: null,
    comments: [],
  })
  gh.squashes.set(PR, SQUASH)
}

/**
 * The ports of a pass with a scripted git: origin's tags live in `tags` (name → commit), a tag
 * push puts the tag made last on it, and the merge commit is on main. Records every command.
 */
function host(gh: FakeGh) {
  const calls: string[][] = []
  const tags = new Map<string, string>()
  let made: [string, string] | null = null
  const run: ScratchRun = (argv) => {
    calls.push(argv)
    if (argv.includes(`ls-remote`)) {
      const name = argv.at(-2)!
      const at = tags.get(name.replace(`refs/tags/`, ``))
      return Promise.resolve(ok(at ? `${at}\t${name}\n` : ``))
    }
    const tag = argv.indexOf(`tag`)
    if (tag > 0 && argv[0] === `git`) made = [argv[tag + 2], argv[tag + 3]]
    if (argv.includes(`push`) && made) tags.set(made[0], made[1])
    return Promise.resolve(ok())
  }
  gh.bumpViews.set(SOURCE, {
    state: `MERGED`,
    headRefOid: HEAD,
    headRefName: `fix`,
    baseRefName: `main`,
    author: { login: `acme` },
    title: `fix`,
    isDraft: false,
    mergeable: `UNKNOWN`,
    statusCheckRollup: [],
    mergeCommit: { oid: HEAD },
    comments: [],
  })
  gh.compares.set(`${UI}:${SQUASH}...${HEAD}`, `behind`)
  const ports = {
    scratch: { run, files: FILES, home: `/home/x` },
    github: ghCli(gh.exec),
    queued: () => Promise.resolve([]),
    manualOnly: () => Promise.resolve(false),
    fetch: () => Promise.resolve(Response.json({ latest: `1.4.2` })),
    held: () => Promise.resolve(null),
    now: () => NOW,
    refused: new Map<string, string>(),
  }
  return {
    ports,
    calls,
    tags,
    checks: () => calls.filter((argv) => argv[0] === `timeout` && argv[3] === `deno`).length,
    pushes: () => calls.filter((argv) => argv.includes(`push`)).length,
    merges: () => gh.calls.filter((argv) => argv[2] === `merge`).length,
  }
}

const row = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT stage, merge_commit, tag, since, error, attempts
    FROM queue_releases WHERE id = ${id}`)[0]

Deno.test(`a tag save that changed a row announces one change, and one on a release in another stage none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const saves = sqlTagSaves(sql, () => NOW)
    const id = await release(sql, `bump-pr`)
    const hints = (act: () => Promise<unknown>) => hintsDuring(sql, schema, act)
    expect(await hints(() => saves.tagged(id, `v1.5.0`))).toEqual([])
    expect(await hints(() => saves.merged(id, SQUASH))).toEqual([1])
    expect(await hints(() => saves.merged(id, SQUASH))).toEqual([])
    expect(await hints(() => saves.checking(id, 1))).toEqual([1])
    expect(await hints(() => saves.tagged(id, `v1.5.0`))).toEqual([1])
  })
})

Deno.test(`a save to a release that left the stage it read changes nothing`, async () => {
  await withSchema(async (sql) => {
    const saves = sqlTagSaves(sql, () => NOW)
    const queued = await release(sql, `queued`, { source: OTHER })
    expect(await saves.merged(queued, SQUASH)).toBe(false)
    expect(await saves.tagged(queued, `v1.5.0`)).toBe(false)
    expect(await saves.retry(queued, `bump-pr`, `x`, 1)).toBe(false)
    expect(await saves.fail(queued, `checks`, `x`)).toBe(false)
    expect(await saves.clock(queued, `bump-pr`)).toBe(false)
    expect(await saves.checking(queued, 1)).toBe(false)
    expect(await row(sql, queued)).toEqual({
      stage: `queued`,
      merge_commit: null,
      tag: null,
      since: null,
      error: null,
      attempts: 0,
    })
    const merging = await release(sql, `bump-pr`, { error: `old`, attempts: 2 })
    expect(await saves.tagged(merging, `v1.5.0`)).toBe(false)
    expect(await saves.retry(merging, `checks`, `x`, 3)).toBe(false)
    expect(await saves.merged(merging, SQUASH)).toBe(true)
    expect(await row(sql, merging)).toMatchObject({
      stage: `checks`,
      merge_commit: SQUASH,
      error: null,
      attempts: 0,
      since: NOW,
    })
    expect(await saves.merged(merging, `f`.repeat(40))).toBe(false)
    expect(await saves.checking(merging, 1)).toBe(true)
    expect(await row(sql, merging)).toMatchObject({
      error: `the checks step stopped: started at ${NOW.toISOString()} and did not finish`,
      attempts: 1,
    })
    expect(await saves.retry(merging, `checks`, `stopped`, 2)).toBe(true)
    expect(await row(sql, merging)).toMatchObject({ error: `stopped`, attempts: 2 })
    expect(await saves.tagged(merging, `v1.5.0`)).toBe(true)
    expect(await row(sql, merging)).toEqual({
      stage: `tag-build`,
      merge_commit: SQUASH,
      tag: `v1.5.0`,
      since: NOW,
      error: null,
      attempts: 0,
    })
    expect(await saves.fail(merging, `tag-build`, `the tag-build step stopped: x`)).toBe(true)
    expect(await row(sql, merging)).toMatchObject({
      stage: `failed`,
      error: `the tag-build step stopped: x`,
    })
  })
})

Deno.test(`repository scope merges and tags only the selected release`, async () => {
  await withSchema(async (sql) => {
    const bump = await release(sql, `bump-pr`, { source: `acme/other#1` })
    const checks = await release(sql, `checks`, { source: `acme/another#2`, mergeCommit: SQUASH })
    await sql`UPDATE queue_releases SET repo = split_part(source, '#', 1)`
    const target = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    const pass = releaseTagger(sql, h.ports, () => NOW)
    expect(await pass(``)).toEqual([])
    expect(gh.calls).toEqual([])
    expect(h.calls).toEqual([])
    expect(await pass(UI)).toHaveLength(2)
    expect((await row(sql, target)).stage).toBe(`tag-build`)
    expect((await row(sql, bump)).stage).toBe(`bump-pr`)
    expect((await row(sql, checks)).stage).toBe(`checks`)
  })
})

Deno.test(`a release of a project in shadow mode stays untouched, with no command or gh call`, async () => {
  await withSchema(async (sql) => {
    const merging = await release(sql, `bump-pr`, { issue: `spy4x/seed#4` })
    const checking = await release(sql, `checks`, {
      source: OTHER,
      issue: `spy4x/seed#5`,
      mergeCommit: SQUASH,
    })
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([])
    expect([h.calls, gh.calls]).toEqual([[], []])
    expect(await row(sql, merging)).toMatchObject({ stage: `bump-pr`, merge_commit: null })
    expect(await row(sql, checking)).toMatchObject({ stage: `checks`, tag: null })
  })
})

Deno.test(`a checks release a retryable stop left with attempts runs its checks again and tags`, async () => {
  await withSchema(async (sql) => {
    const error = `the checks step stopped: fetching main failed`
    const id = await release(sql, `checks`, { mergeCommit: SQUASH, error, attempts: 1 })
    expect((await releasesAt(sql, `checks`)).map((r) => [r.id, r.error, r.attempts])).toEqual([
      [id, error, 1],
    ])
    const gh = fakeGh()
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: checked and pushed v1.5.0 at ${SQUASH}`,
    ])
    expect([h.checks(), h.pushes()]).toEqual([1, 1])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, error: null, attempts: 0 })
  })
})

Deno.test(`a pass killed during the checks leaves a trace, the next runs them again, and the third start fails`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `checks`, { mergeCommit: SQUASH })
    const gh = fakeGh()
    const h = host(gh)
    // The first check never ends, as when the watchdog kills the pass during it.
    let started!: () => void
    const checking = new Promise<void>((resolve) => started = resolve)
    const run = h.ports.scratch.run
    const hung: ScratchRun = (argv, options) => {
      if (argv[0] === `timeout` && argv[3] === `deno`) {
        started()
        return new Promise(() => {})
      }
      return run(argv, options)
    }
    const killed = { ...h.ports, scratch: { ...h.ports.scratch, run: hung } }
    void releaseTagger(sql, killed, () => NOW)()
    await checking
    const marker = `the checks step stopped: started at ${NOW.toISOString()} and did not finish`
    expect(await row(sql, id)).toMatchObject({ stage: `checks`, error: marker, attempts: 1 })
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: checked and pushed v1.5.0 at ${SQUASH}`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, tag: `v1.5.0` })
    // A row whose checks started a third time and did not finish fails, with no check run.
    const third = await release(sql, `checks`, {
      source: OTHER,
      mergeCommit: SQUASH,
      error: marker,
      attempts: 3,
    })
    h.tags.clear()
    const before = h.checks()
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} failed at checks: the checks did not finish 3 times`,
    ])
    expect(h.checks()).toBe(before)
    expect(await row(sql, third)).toMatchObject({
      stage: `failed`,
      error: `the checks step stopped: the checks did not finish 3 times`,
    })
  })
})

Deno.test(`one pass merges and tags a green bump once a higher queued change has shipped`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    const other = await release(sql, `queued`, { source: OTHER, issue: `spy4x/seed#5` })
    await sql`UPDATE queue_releases SET level = 'major' WHERE id = ${other}`
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    const late = `b`.repeat(40)
    gh.bumpViews.set(OTHER, { ...gh.bumpViews.get(SOURCE) as object, mergeCommit: { oid: late } })
    gh.compares.set(`${UI}:main...${late}`, `behind`)
    gh.compares.set(`${UI}:v1.4.2...${late}`, `ahead`)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      expect.stringContaining(`${OTHER}, which needs a major release`),
    ])
    expect(h.merges()).toBe(0)
    expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, merge_commit: null })
    gh.compares.set(`${UI}:v1.4.2...${late}`, `behind`)
    gh.compares.set(`${UI}:${SQUASH}...${late}`, `behind`)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: merged ${PR} as ${SQUASH}`,
      `release of ${UI} 1.5.0: checked and pushed v1.5.0 at ${SQUASH}`,
    ])
    expect(await row(sql, id)).toEqual({
      stage: `tag-build`,
      merge_commit: SQUASH,
      tag: `v1.5.0`,
      since: NOW,
      error: null,
      attempts: 0,
    })
    expect(h.tags).toEqual(new Map([[`v1.5.0`, SQUASH]]))
    expect([h.merges(), h.checks(), h.pushes()]).toEqual([1, 1, 1])
  })
})

Deno.test(`a bump PR merges on the released repository's required checks, not the asking project's`, async () => {
  await withSchema(async (sql) => {
    await sql`UPDATE queue_projects SET required_checks = ${[`ci/woodpecker/pr/ci-browser`]},
      merge_on_green = false WHERE project = 'ringmaster-next'`
    await sql`UPDATE queue_projects SET required_checks = ${[`ci/woodpecker/pr/ci`]}
      WHERE project = 'preact-components'`
    const id = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    await releaseTagger(sql, h.ports, () => NOW)()
    expect(h.merges()).toBe(1)
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, merge_commit: SQUASH })
  })
})

Deno.test(`a green bump PR of a repository whose merge_on_green is off stays open and its release untouched`, async () => {
  await withSchema(async (sql) => {
    await sql`UPDATE queue_projects SET merge_on_green = false WHERE project = 'preact-components'`
    const id = await release(sql, `bump-pr`)
    const before = await row(sql, id)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: ${PR} held: merging on green is off for this project`,
    ])
    expect(await row(sql, id)).toEqual(before)
    expect([h.merges(), h.checks(), h.pushes()]).toEqual([0, 0, 0])
  })
})

Deno.test(`a green bump PR of a repository with no project row stays open and its release untouched`, async () => {
  await withSchema(async (sql) => {
    await sql`DELETE FROM queue_projects WHERE project = 'preact-components'`
    const id = await release(sql, `bump-pr`)
    const before = await row(sql, id)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: ${PR} held: merging on green is off for this project`,
    ])
    expect(await row(sql, id)).toEqual(before)
    expect([h.merges(), h.checks(), h.pushes()]).toEqual([0, 0, 0])
  })
})

Deno.test(`a second pass after a crash after the merge or after the tag push merges and tags nothing twice`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    const [r] = await releasesAt(sql, `bump-pr`)
    const real = sqlTagSaves(sql, () => NOW)
    // A crash right after GitHub merged: the merge's save never ran.
    const lost: TagPorts = { ...h.ports, saves: { ...real, merged: () => Promise.resolve(false) } }
    await mergeBump(lost, r)
    expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, merge_commit: null })
    expect(h.merges()).toBe(1)
    // The next pass adopts the merge, then crashes right after the tag push, before its save.
    expect(await mergeBump({ ...h.ports, saves: real }, r)).toEqual([
      `release of ${UI} 1.5.0: adopted the merge of ${PR} as ${SQUASH}`,
    ])
    expect(h.merges()).toBe(1)
    const lostTag: TagPorts = {
      ...h.ports,
      saves: { ...real, tagged: () => Promise.resolve(false) },
    }
    const [checking] = await releasesAt(sql, `checks`)
    await checkAndTag(lostTag, checking)
    expect(await row(sql, id)).toMatchObject({ stage: `checks`, tag: null })
    expect([h.checks(), h.pushes()]).toEqual([1, 1])
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: adopted v1.5.0 at ${SQUASH}`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, tag: `v1.5.0` })
    expect([h.merges(), h.checks(), h.pushes()]).toEqual([1, 1, 1])
    expect(h.tags).toEqual(new Map([[`v1.5.0`, SQUASH]]))
  })
})

Deno.test(`a red bump PR fails the release with the reason saved`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    const view = gh.bumpViews.get(PR) as Record<string, unknown>
    gh.bumpViews.set(PR, {
      ...view,
      statusCheckRollup: [{ name: `ci`, conclusion: `FAILURE`, detailsUrl: `https://ci/1` }],
    })
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} failed at bump-pr: red checks on ${PR}: https://ci/1`,
    ])
    expect(await row(sql, id)).toMatchObject({
      stage: `failed`,
      error: `the bump-pr step stopped: red checks on ${PR}: https://ci/1`,
    })
    expect(h.merges()).toBe(0)
  })
})

Deno.test(`a release that followed a PR its session pushed to and merged ends at tag-build`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    gh.bumpViews.set(PR, {
      ...gh.bumpViews.get(PR) as Record<string, unknown>,
      state: `MERGED`,
      headRefName: `chore/release-1-5-0`,
      headRefOid: `d`.repeat(40),
      mergeCommit: { oid: SQUASH },
    })
    const h = host(gh)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: adopted the merge of ${PR} as ${SQUASH}`,
      `release of ${UI} 1.5.0: checked and pushed v1.5.0 at ${SQUASH}`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, merge_commit: SQUASH })
    expect(h.merges()).toBe(0)
  })
})

const stop = (sql: postgres.Sql, project: string) =>
  sql`INSERT INTO project_stops (project, reason, updated_by) VALUES (${project}, 'broken CI', 1)`
const clear = (sql: postgres.Sql) => sql`DELETE FROM project_stops`
const HELD = `release of ${UI} 1.5.0 held: its project is stopped: broken CI`
/** Starts the release's clock ten days before the pass, past every limit. */
const aged = (sql: postgres.Sql, id: string) =>
  sql`UPDATE queue_releases SET since = ${new Date(NOW.getTime() - 10 * 24 * 60 * 60_000)}
    WHERE id = ${id}`
const TAGGED = `release of ${UI} 1.5.0: checked and pushed v1.5.0 at ${SQUASH}`

for (
  const [whose, project] of [
    [`its issue's`, `ringmaster-next`],
    [`the released repository's own`, `preact-components`],
  ]
) {
  Deno.test(`a bump PR is not merged while ${whose} project is stopped, and is once the stop is cleared`, async () => {
    await withSchema(async (sql, _app, schema) => {
      const id = await release(sql, `bump-pr`)
      await aged(sql, id)
      await stop(sql, project)
      const gh = fakeGh()
      greenPr(gh)
      const h = host(gh)
      const pass = releaseTagger(sql, h.ports, () => NOW)
      expect(await pass()).toEqual([HELD])
      expect([h.calls, gh.calls]).toEqual([[], []])
      expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, since: null, attempts: 0 })
      // A second held pass writes and announces nothing.
      expect(await hintsDuring(sql, schema, pass)).toEqual([])
      await clear(sql)
      expect(await pass()).toEqual([`release of ${UI} 1.5.0: merged ${PR} as ${SQUASH}`, TAGGED])
    })
  })
}

// https://github.com/spy4x/issuemill/issues/2403
Deno.test(`a deleted group holds its issue's green bump PR until restored, even across repositories`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    await aged(sql, id)
    await onAccount(sql, `ringmaster-next`, `personal`)
    const group = await engineGroup(sql)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${group}`
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    const pass = releaseTagger(sql, h.ports, () => NOW)
    await stop(sql, `preact-components`)
    expect(await pass()).toEqual([HELD])
    await clear(sql)
    expect(await pass()).toEqual([
      `release of ${UI} 1.5.0 held: its project is stopped: group ${ENGINE_GROUP} was deleted`,
    ])
    expect([h.merges(), h.pushes()]).toEqual([0, 0])
    expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, since: null, attempts: 0 })
    await sql`UPDATE groups SET deleted_at = NULL WHERE id = ${group}`
    await sql`UPDATE group_daily_limits SET usd = 0 WHERE group_id = ${group}`
    expect(await pass()).toEqual([`release of ${UI} 1.5.0: merged ${PR} as ${SQUASH}`, TAGGED])
  })
})

Deno.test(`a bump PR's stopped time does not count toward its wait limit`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    await aged(sql, id)
    await stop(sql, `ringmaster-next`)
    const gh = fakeGh()
    greenPr(gh)
    gh.bumpViews.set(PR, {
      ...gh.bumpViews.get(PR) as Record<string, unknown>,
      mergeable: `CONFLICTING`,
    })
    const pass = releaseTagger(sql, host(gh).ports, () => NOW)
    expect(await pass()).toEqual([HELD])
    await clear(sql)
    expect(await pass()).toEqual([
      `release of ${UI} 1.5.0 waits: GitHub says ${PR} is CONFLICTING`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, since: NOW })
  })
})

Deno.test(`a stopped project's checks release runs no check and pushes no tag until the stop is cleared`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `checks`, { mergeCommit: SQUASH })
    await aged(sql, id)
    await stop(sql, `ringmaster-next`)
    const h = host(fakeGh())
    const pass = releaseTagger(sql, h.ports, () => NOW)
    expect(await pass()).toEqual([HELD])
    expect([h.checks(), h.pushes()]).toEqual([0, 0])
    expect(await row(sql, id)).toMatchObject({ stage: `checks`, since: null, tag: null })
    await clear(sql)
    expect(await pass()).toEqual([TAGGED])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build`, tag: `v1.5.0` })
  })
})

Deno.test(`a group deleted during checks prevents the tag push without consuming an attempt`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `checks`, { mergeCommit: SQUASH, issue: `${UI}#9` })
    await onAccount(sql, `preact-components`, `personal`)
    const group = await engineGroup(sql)
    const h = host(fakeGh())
    const run = h.ports.scratch.run
    h.ports.scratch.run = async (argv, options) => {
      if (argv[0] === `timeout` && argv[3] === `deno`) {
        await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${group}`
      }
      return await run(argv, options)
    }
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0 held: its project is stopped: group ${ENGINE_GROUP} was deleted`,
    ])
    expect([h.checks(), h.pushes()]).toEqual([1, 0])
    expect(await row(sql, id)).toMatchObject({ stage: `checks`, since: null, attempts: 0 })
  })
})

Deno.test(`a stop set during a recipe check pushes no tag and counts no attempt`, async () => {
  await withSchema(async (sql) => {
    const error = `the checks step stopped: fetching main failed`
    const id = await release(sql, `checks`, { mergeCommit: SQUASH, error, attempts: 1 })
    const h = host(fakeGh())
    const run = h.ports.scratch.run
    h.ports.scratch.run = async (argv, options) => {
      if (argv[0] === `timeout` && argv[3] === `deno`) await stop(sql, `ringmaster-next`)
      return await run(argv, options)
    }
    const pass = releaseTagger(sql, h.ports, () => NOW)
    expect(await pass()).toEqual([HELD])
    expect([h.checks(), h.pushes(), h.tags.size]).toEqual([1, 0, 0])
    expect(await row(sql, id)).toMatchObject({ stage: `checks`, since: null, attempts: 1 })
    await clear(sql)
    h.ports.scratch.run = run
    expect(await pass()).toEqual([TAGGED])
  })
})

Deno.test(`a tag already pushed at the squash commit is followed while the project is stopped`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `checks`, { mergeCommit: SQUASH })
    await stop(sql, `preact-components`)
    const h = host(fakeGh())
    h.tags.set(`v1.5.0`, SQUASH)
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([
      `release of ${UI} 1.5.0: adopted v1.5.0 at ${SQUASH}`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `tag-build` })
  })
})

Deno.test(`a stopped project's release fails for no unfinished checks, wrong tag or unreadable tags`, async () => {
  await withSchema(async (sql) => {
    const error = `the checks step stopped: started at ${NOW.toISOString()} and did not finish`
    const id = await release(sql, `checks`, { mergeCommit: SQUASH, error, attempts: 3 })
    await aged(sql, id)
    await stop(sql, `ringmaster-next`)
    const h = host(fakeGh())
    const run = h.ports.scratch.run
    const held = async () => {
      expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([HELD])
      expect(await row(sql, id)).toMatchObject({ stage: `checks`, attempts: 3 })
    }
    await held()
    h.tags.set(`v1.5.0`, `f`.repeat(40))
    await held()
    await aged(sql, id)
    h.ports.scratch.run = (argv, options) =>
      argv.includes(`ls-remote`)
        ? Promise.resolve({ success: false, code: 128, stdout: ``, stderr: `offline` })
        : run(argv, options)
    await held()
  })
})

Deno.test(`a stop that cannot be read holds every release, with no attempt and no failure`, async () => {
  await withSchema(async (sql) => {
    const merging = await release(sql, `bump-pr`)
    const checking = await release(sql, `checks`, { source: OTHER, mergeCommit: SQUASH })
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
    const line = expect.stringContaining(
      `release of ${UI} 1.5.0 held: its project's stop could not be read: `,
    )
    // The schema outlives the test, so the table gets its name back.
    for (const table of [`project_stops`, `project_accounts`]) {
      await sql`ALTER TABLE ${sql(table)} RENAME TO missing`
      try {
        expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([line, line])
      } finally {
        await sql`ALTER TABLE missing RENAME TO ${sql(table)}`
      }
    }
    expect([h.merges(), h.checks(), h.pushes()]).toEqual([0, 0, 0])
    expect(await row(sql, merging)).toMatchObject({ stage: `bump-pr`, attempts: 0, error: null })
    expect(await row(sql, checking)).toMatchObject({ stage: `checks`, attempts: 0, error: null })
  })
})

Deno.test(`another project's stop holds no release`, async () => {
  await withSchema(async (sql) => {
    await release(sql, `checks`, { mergeCommit: SQUASH })
    await stop(sql, `shop`)
    const h = host(fakeGh())
    expect(await releaseTagger(sql, h.ports, () => NOW)()).toEqual([TAGGED])
  })
})
