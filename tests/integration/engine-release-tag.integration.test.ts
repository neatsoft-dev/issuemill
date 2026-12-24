import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { ghCli } from "@server/engine-queue/github.ts"
import {
  checkAndTag,
  mergeBump,
  releasesAt,
  releaseTagger,
  sqlTagSaves,
  type TagPorts,
} from "@server/engine-queue/release-tag.ts"
import type { ScratchFiles, ScratchRun } from "@server/engine-queue/scratch-tree.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { hintsDuring } from "./engine-hints.ts"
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
    VALUES (${id}, ${`${UI}#${id}`}, ${UI}, ${issue}, 'minor', ${sql.json(RECIPE)}, '1.5.0',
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
  const ports = {
    scratch: { run, files: FILES, home: `/home/x` },
    github: ghCli(gh.exec),
    now: () => NOW,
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
    const queued = await release(sql, `queued`)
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

Deno.test(`a release of a project in shadow mode stays untouched, with no command or gh call`, async () => {
  await withSchema(async (sql) => {
    const merging = await release(sql, `bump-pr`, { issue: `spy4x/seed#4` })
    const checking = await release(sql, `checks`, { issue: `spy4x/seed#5`, mergeCommit: SQUASH })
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
    const third = await release(sql, `checks`, { mergeCommit: SQUASH, error: marker, attempts: 3 })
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

Deno.test(`one pass merges a green bump PR and ends at tag-build with the tag on the merged commit`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `bump-pr`)
    const gh = fakeGh()
    greenPr(gh)
    const h = host(gh)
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
