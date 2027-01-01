import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import {
  ghCli,
  publishingAt,
  type PublishReads,
  releasePublisher,
  sqlPublishSaves,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { hintsDuring } from "./engine-hints.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The build and publish of a release (`release-publish.ts`) on a real Postgres: which
 * `queue_releases` rows move, the guarded saves, and passes through {@link releasePublisher} with
 * a fake `gh` and scripted Woodpecker and JSR reads. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and
 * `DB_NAME` (recipe in docs/handoff.md); it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-29T05:00:00.000Z`)
const LATER = new Date(`2026-11-29T05:10:00.000Z`)
const UI = `spy4x/preact-components`
const PR = `${UI}#7`
const ISSUE = `acme/ringmaster-next#9`
const PIPELINE = `https://ci.example.com/repos/15/pipeline/51`
const JSR = `jsr:@spy4x/preact-ui@1.5.0`
const RECIPE = {
  bump: [`deno`, `task`, `release:bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
}
const BODY = `<!-- agent -->\nReleased ${UI} 1.5.0 in code: https://github.com/${
  PR.replace(`#`, `/pull/`)
}, tag v1.5.0.`

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    for (const project of [`ringmaster-next`, `seed`]) {
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES (${project}, ${project === `seed`}, ${NOW})`
    }
  },
})

/** The columns a test may set on a recorded release. */
interface Fields {
  issue?: string
  pipeline?: string | null
  error?: string | null
}

/**
 * Records the release 1.5.0 of {@link UI} in `stage`, tagged `v1.5.0` from its bump PR {@link PR},
 * for {@link ISSUE} of the live project `ringmaster-next` unless `fields` says otherwise; answers
 * its id.
 */
async function release(sql: postgres.Sql, stage: string, fields: Fields = {}): Promise<string> {
  const id = uuidV7()
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, version, stage, pr, head, merge_commit, tag,
       pipeline, since, error, created_at, updated_at)
    VALUES (${id}, ${`${UI}#${id}`}, ${UI}, ${fields.issue ?? ISSUE}, 'minor',
      ${sql.json(RECIPE)}, '1.5.0', ${stage}, ${PR}, ${`c`.repeat(40)}, ${`e`.repeat(40)},
      'v1.5.0', ${fields.pipeline ?? null}, ${NOW}, ${fields.error ?? null}, ${NOW}, ${NOW})`
  return id
}

/** {@link ISSUE} as `gh issue view` shows it, open, with no comments. */
function issueOf(gh: FakeGh): void {
  const issue = {
    number: 9,
    title: `Use the new button`,
    labels: [],
    author: { login: `acme` },
    milestone: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  }
  gh.views.set(ISSUE, gh.view(issue, `acme/ringmaster-next`))
}

/** Woodpecker and JSR as a test scripts them: the tag's pipeline, its status and JSR's versions. */
function readsOf(
  state: { found: string | false | null; status: string | null; published: boolean },
) {
  const calls: string[] = []
  const reads: PublishReads = {
    tagPipeline: (repo, tag, commit, saved) => {
      calls.push(`verify ${repo} ${tag} ${commit} ${saved}`)
      const url = saved ?? state.found
      return Promise.resolve(url ? { url, status: state.status } : url === false ? false : null)
    },
    jsrPublished: (ref) => {
      calls.push(ref)
      return Promise.resolve(state.published && ref === JSR)
    },
  }
  return { calls, reads }
}

const row = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT stage, pipeline, since, error FROM queue_releases WHERE id = ${id}`)[0]

const comments = (gh: FakeGh) =>
  gh.calls.filter((argv) => argv[1] === `issue` && argv[2] === `comment`).length

Deno.test(`a publish save that changed a row announces one change, and one on a release in another stage none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const saves = sqlPublishSaves(sql, () => LATER)
    const id = await release(sql, `tag-build`)
    const hints = (act: () => Promise<unknown>) => hintsDuring(sql, schema, act)
    expect(await hints(() => saves.published(id))).toEqual([])
    expect(await hints(() => saves.built(id))).toEqual([1])
    expect(await hints(() => saves.built(id))).toEqual([])
    expect(await hints(() => saves.published(id))).toEqual([1])
  })
})

Deno.test(`a save to a release that left the stage it read changes nothing`, async () => {
  await withSchema(async (sql) => {
    const saves = sqlPublishSaves(sql, () => LATER)
    const checks = await release(sql, `checks`)
    expect(await saves.pipeline(checks, PIPELINE)).toBe(false)
    expect(await saves.built(checks)).toBe(false)
    expect(await saves.published(checks)).toBe(false)
    expect(await saves.resendTried(checks)).toBe(false)
    expect(await saves.error(checks, `tag-build`, `x`)).toBe(false)
    expect(await saves.error(checks, `publish`, `x`)).toBe(false)
    expect(await row(sql, checks)).toEqual({
      stage: `checks`,
      pipeline: null,
      since: NOW,
      error: null,
    })
    const building = await release(sql, `tag-build`, { error: `old` })
    expect(await saves.published(building)).toBe(false)
    expect(await saves.error(building, `publish`, `x`)).toBe(false)
    expect(await saves.pipeline(building, PIPELINE)).toBe(true)
    expect(await saves.built(building)).toBe(true)
    expect(await row(sql, building)).toEqual({
      stage: `publish`,
      pipeline: PIPELINE,
      since: LATER,
      error: null,
    })
    expect(await saves.built(building)).toBe(false)
    expect(await saves.pipeline(building, `other`)).toBe(false)
    expect(await saves.error(building, `publish`, `stopped`)).toBe(true)
    expect(await saves.published(building)).toBe(true)
    expect(await row(sql, building)).toEqual({
      stage: `done`,
      pipeline: PIPELINE,
      since: LATER,
      error: null,
    })
    expect(await saves.published(building)).toBe(false)
  })
})

Deno.test(`repository scope follows builds and announces only the selected publication`, async () => {
  await withSchema(async (sql) => {
    const build = await release(sql, `tag-build`)
    await sql`UPDATE queue_releases SET repo = 'acme/other' WHERE id = ${build}`
    const publish = await release(sql, `publish`)
    await sql`UPDATE queue_releases SET repo = 'acme/another' WHERE id = ${publish}`
    const target = await release(sql, `tag-build`)
    const gh = fakeGh()
    issueOf(gh)
    const { calls, reads } = readsOf({ found: PIPELINE, status: `success`, published: true })
    const pass = releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)
    expect(await pass(`unknown/repo`)).toEqual([])
    expect(calls).toEqual([])
    expect(await pass(UI)).toHaveLength(3)
    expect((await row(sql, target)).stage).toBe(`done`)
    expect((await row(sql, build)).stage).toBe(`tag-build`)
    expect((await row(sql, publish)).stage).toBe(`publish`)
    expect(comments(gh)).toBe(1)
  })
})

Deno.test(`a release of a project in shadow mode stays untouched, with no read or gh call`, async () => {
  await withSchema(async (sql) => {
    const building = await release(sql, `tag-build`, { issue: `spy4x/seed#4` })
    const publishing = await release(sql, `publish`, { issue: `spy4x/seed#5` })
    expect(await publishingAt(sql, `tag-build`)).toEqual([])
    const gh = fakeGh()
    const { calls, reads } = readsOf({ found: PIPELINE, status: `success`, published: true })
    expect(await releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)())
      .toEqual([])
    expect([calls, gh.calls]).toEqual([[], []])
    expect(await row(sql, building)).toMatchObject({ stage: `tag-build`, pipeline: null })
    expect(await row(sql, publishing)).toMatchObject({ stage: `publish` })
  })
})

Deno.test(`passes follow a tag build to publish and then to done, with one comment on the issue`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `tag-build`)
    const gh = fakeGh()
    issueOf(gh)
    const state = { found: PIPELINE, status: `running` as string | null, published: false }
    const { calls, reads } = readsOf(state)
    const pass = releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)
    expect(await pass()).toEqual([])
    expect(await row(sql, id)).toEqual({
      stage: `tag-build`,
      pipeline: PIPELINE,
      since: NOW,
      error: null,
    })
    state.status = `success`
    expect(await pass()).toEqual([
      `release of ${UI} 1.5.0: the tag build ${PIPELINE} passed`,
      `release of ${UI} 1.5.0: JSR does not show @spy4x/preact-ui at 1.5.0 yet`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `publish`, since: LATER })
    expect(calls.filter((call) => call.startsWith(`verify`))).toEqual([
      `verify ${UI} v1.5.0 ${"e".repeat(40)} null`,
      `verify ${UI} v1.5.0 ${"e".repeat(40)} ${PIPELINE}`,
    ])
    state.published = true
    expect(await pass()).toEqual([
      `released ${UI} 1.5.0 in code`,
      `commented on ${ISSUE} that ${UI} 1.5.0 is out`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `done` })
    expect(gh.views.get(ISSUE)!.comments.map((comment) => comment.body)).toEqual([BODY])
    expect(await pass()).toEqual([])
    expect(comments(gh)).toBe(1)
  })
})

Deno.test(`a lost tag push is sent again once, also across a restart, and its build reaches publish`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `tag-build`)
    const gh = fakeGh()
    const hook = `https://ci.example.com/api/hook?access_token=x`
    const lost = { id: `41`, event: `push`, action: ``, status_code: 502, number: 0 }
    gh.hooks.set(UI, [{
      id: 9,
      url: hook,
      deliveries: [{ ...lost, sha: `e`.repeat(40), tag: `v1.5.0` }],
    }])
    const state = { found: false as string | false, status: `success`, published: false }
    const { reads } = readsOf(state)
    /** A pass of a newly started engine: only the database remembers the last try. */
    const pass = () => releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)()
    const why = `release of ${UI} 1.5.0: could not verify a Woodpecker pipeline for v1.5.0 at ` +
      `e`.repeat(40)
    expect(await pass()).toEqual([
      why,
      `release of ${UI} 1.5.0: its tag push was sent again (delivery 41)`,
    ])
    expect(await pass()).toEqual([why])
    expect(gh.redelivered).toEqual([`41`])
    expect((await publishingAt(sql, `tag-build`))[0].resendTriedAt).toEqual(LATER)
    state.found = PIPELINE
    await pass()
    expect(await row(sql, id)).toMatchObject({ stage: `publish`, pipeline: PIPELINE })
  })
})

Deno.test(`a stopped project's pushed tag is followed to its end`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `tag-build`)
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('ringmaster-next', 'broken CI', 1), ('preact-components', 'broken CI', 1)`
    const gh = fakeGh()
    issueOf(gh)
    const { reads } = readsOf({ found: PIPELINE, status: `success`, published: true })
    await releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)()
    expect(await row(sql, id)).toMatchObject({ stage: `done` })
  })
})

Deno.test(`a rerun after a crash between the comment and the save posts no second comment`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `publish`, { pipeline: PIPELINE })
    const gh = fakeGh()
    issueOf(gh)
    gh.views.set(ISSUE, {
      ...gh.views.get(ISSUE)!,
      comments: [{ author: { login: `acme` }, body: BODY }],
    })
    const { reads } = readsOf({ found: null, status: null, published: true })
    expect(await releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)())
      .toEqual([`released ${UI} 1.5.0 in code`])
    expect(comments(gh)).toBe(0)
    expect(await row(sql, id)).toMatchObject({ stage: `done` })
  })
})

Deno.test(`a failed tag build fails the release once`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, `tag-build`, { pipeline: PIPELINE })
    const gh = fakeGh()
    const { reads } = readsOf({ found: null, status: `failure`, published: true })
    const pass = releasePublisher(sql, { reads, github: ghCli(gh.exec) }, () => LATER)
    expect(await pass()).toEqual([
      `release of ${UI} failed at tag-build: ${PIPELINE} ended failure`,
    ])
    expect(await row(sql, id)).toMatchObject({
      stage: `failed`,
      since: LATER,
      error: `the tag-build step stopped: ${PIPELINE} ended failure`,
    })
    expect(await pass()).toEqual([])
    expect(gh.calls).toEqual([])
  })
})
