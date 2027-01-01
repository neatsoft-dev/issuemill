import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  deleteReleaseBranch,
  ghCli,
  queuedToOpen,
  releaseBumper,
  releaseResolver,
  type ScratchFiles,
  type ScratchRun,
  sqlBumpSaves,
} from "@server/engine-queue/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { hintsDuring } from "./engine-hints.ts"
import {
  accountInGroup,
  ENGINE_GROUP,
  engineGroup,
  onAccount,
  otherGroup,
} from "./engine-groups.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The bump of a recorded release (`release-bump.ts`) on a real Postgres: which `queue_releases`
 * rows open, and a pass through {@link releaseBumper} with a fake `gh`, a fake JSR and a scripted
 * git. Needs `DB_HOST`, `DB_USER`, `DB_PASS` and `DB_NAME` (recipe in docs/handoff.md); it fails
 * when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-28T05:00:00.000Z`)
const UI = `spy4x/preact-components`
const LIBS = `spy4x/ts-libs`
const HEAD = `c`.repeat(40)
const RECIPE = {
  bump: [`deno`, `task`, `release:bump`, `{version}`],
  checks: [],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
}

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    for (const project of [`ringmaster-next`, `seed`]) {
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES (${project}, ${project === `seed`}, ${NOW})`
    }
  },
})

/** The number of the last source PR {@link release} recorded; each release gets the next one. */
let sources = 0
/** The merge commit of every source PR. */
const FIX = `f`.repeat(40)

/**
 * Records a release of `repo` in `stage`, made `minutes` after {@link NOW}, for an issue of the
 * live project `ringmaster-next` unless `issue` says otherwise; answers its id.
 */
async function release(
  sql: postgres.Sql,
  repo: string,
  stage: string,
  minutes = 0,
  issue = `acme/ringmaster-next#9`,
  level: `patch` | `minor` | `major` = `minor`,
): Promise<string> {
  const id = uuidV7()
  const at = new Date(NOW.getTime() + minutes * 60_000)
  sources += 1
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, stage, created_at, updated_at)
    VALUES (${id}, ${`${repo}#${sources}`}, ${repo}, ${issue}, ${level}, ${
    sql.json(RECIPE)
  }, ${stage},
      ${at}, ${at})`
  return id
}

const ids = async (sql: postgres.Sql) => (await queuedToOpen(sql)).map((row) => row.id)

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

/**
 * A pass's bumper with a scripted git: no release branch on origin, the bump changes a file, the
 * commit is {@link HEAD}. Records every command; JSR answers `1.4.2`. Before each pass, every
 * recorded source PR `gh` does not know yet is merged at {@link FIX}, which the tag of `1.4.2`
 * holds when `shipped` is true and lacks otherwise.
 */
function bumper(sql: postgres.Sql, gh: FakeGh, shipped = false) {
  const calls: string[][] = []
  /** What a test changes: what happens during a command, and JSR's status. */
  const hooks = { onRun: (_argv: string[]): PromiseLike<unknown> => Promise.resolve(), jsr: 200 }
  const run: ScratchRun = async (argv) => {
    calls.push(argv)
    await hooks.onRun(argv)
    if (argv.includes(`status`)) return ok(` M deno.json\n`)
    if (argv.includes(`rev-parse`)) return ok(`${HEAD}\n`)
    return ok()
  }
  const fetches: string[] = []
  const bumps = releaseBumper(sql, {
    scratch: { run, files: FILES, home: `/home/x` },
    github: ghCli(gh.exec),
    fetch: (url) => {
      fetches.push(url)
      return Promise.resolve(new Response(`{"latest":"1.4.2"}`, { status: hooks.jsr }))
    },
  }, () => NOW)
  const merged = async () => {
    for (const { source, repo } of await sql`SELECT source, repo FROM queue_releases`) {
      if (gh.bumpViews.has(source)) continue
      gh.bumpViews.set(source, { ...SOURCE_VIEW, mergeCommit: { oid: FIX } })
      gh.compares.set(`${repo}:v1.4.2...${FIX}`, shipped ? `behind` : `ahead`)
    }
  }
  return {
    bumps: async (repo?: string) => (await merged(), await bumps(repo)),
    calls,
    fetches,
    hooks,
  }
}

const stop = (sql: postgres.Sql, project: string) =>
  sql`INSERT INTO project_stops (project, reason, updated_by) VALUES (${project}, 'broken CI', 1)`
const clear = (sql: postgres.Sql) => sql`DELETE FROM project_stops`
const HELD = `release of ${UI} held: its project is stopped: broken CI`
/** An issue of a second live project, which {@link secondProject} adds. */
const OTHER_ISSUE = `acme/other#1`
const secondProject = (sql: postgres.Sql) =>
  sql`INSERT INTO queue_projects (project, shadow, updated_at) VALUES ('other', false, ${NOW})`
/** How many `gh pr create` calls ran. */
const creates = (gh: FakeGh) => gh.calls.filter((argv) => argv.includes(`create`)).length
const waitColumns = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT stage, since, attempts, error FROM queue_releases WHERE id = ${id}`)[0]

/** Gives the queued release `id` the saved version 1.5.0 and its pushed head. */
const pushed = (sql: postgres.Sql, id: string) =>
  sql`UPDATE queue_releases SET version = '1.5.0', head = ${HEAD} WHERE id = ${id}`

Deno.test(`repository scope opens a cross-project bump without resetting another hold`, async () => {
  await withSchema(async (sql) => {
    await secondProject(sql)
    const held = await release(sql, LIBS, `queued`)
    await sql`UPDATE queue_releases SET since = ${NOW} WHERE id = ${held}`
    await stop(sql, `ringmaster-next`)
    await release(sql, UI, `queued`, 1, OTHER_ISSUE)
    const gh = fakeGh()
    const pass = bumper(sql, gh)
    expect(await pass.bumps(``)).toEqual([])
    expect(await pass.bumps(UI)).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    expect((await waitColumns(sql, held)).since).toEqual(NOW)
    expect(await pass.bumps(LIBS)).toEqual([HELD.replace(UI, LIBS)])
    expect((await waitColumns(sql, held)).since).toBeNull()
  })
})

Deno.test(`repository scope resolves failed branches and reports holds once per repository`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const deleted: string[] = []
    for (const repo of [UI, LIBS]) {
      await release(sql, repo, `queued`)
      const id = await release(sql, repo, `failed`)
      await pushed(sql, id)
      await sql`UPDATE queue_releases SET pr = ${`${repo}#7`} WHERE id = ${id}`
      gh.prStates.set(`${repo}#7`, { state: `OPEN` })
    }
    const resolve = releaseResolver(sql, {
      github: ghCli(gh.exec),
      jsrPublished: () => Promise.resolve(false),
      jsrLatest: () => Promise.resolve(null),
      deleteBranch: (repo) => Promise.resolve(deleted.push(repo)),
    }, () => new Date(NOW.getTime() + 4 * 3_600_000))
    expect(await resolve(``)).toEqual([])
    expect(gh.calls).toEqual([])
    for (const repo of [UI, LIBS]) {
      expect(await resolve(repo)).toEqual([expect.stringContaining(`${repo} are held`)])
      expect(await resolve(repo)).toEqual([])
      gh.prStates.set(`${repo}#7`, { state: `CLOSED` })
    }
    expect(await resolve(LIBS)).toHaveLength(1)
    expect(deleted).toEqual([LIBS])
    expect(await resolve()).toHaveLength(1)
    expect(deleted).toEqual([LIBS, UI])
  })
})

Deno.test(`a held release with no saved version is passed over for another project's release of its repository`, async () => {
  await withSchema(async (sql) => {
    await secondProject(sql)
    const held = await release(sql, UI, `queued`)
    await release(sql, UI, `queued`, 1, OTHER_ISSUE)
    await stop(sql, `ringmaster-next`)
    const gh = fakeGh()
    expect(await bumper(sql, gh).bumps()).toEqual([HELD, `release of ${UI} 1.5.0: opened ${UI}#1`])
    expect(await row(sql, held)).toMatchObject({ stage: `queued`, version: null })
  })
})

Deno.test(`a deleted group holds its repository's queued release until the project moves to a live group`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `queued`)
    await onAccount(sql, `preact-components`, `personal`)
    await sql`UPDATE groups SET deleted_at = ${NOW} WHERE id = ${await engineGroup(sql)}`
    const gh = fakeGh()
    const pass = bumper(sql, gh)
    expect(await pass.bumps()).toEqual([
      `release of ${UI} held: its project is stopped: group ${ENGINE_GROUP} was deleted`,
    ])
    expect([pass.calls, pass.fetches, gh.calls]).toEqual([[], [], []])
    await accountInGroup(sql, `client`, await otherGroup(sql))
    await onAccount(sql, `preact-components`, `client`)
    await pass.bumps()
    expect(creates(gh)).toBe(1)
  })
})

Deno.test(`nothing of a stopped project's repository opens, with no command, read or gh call`, async () => {
  await withSchema(async (sql) => {
    await secondProject(sql)
    await release(sql, UI, `queued`)
    await release(sql, UI, `queued`, 1, OTHER_ISSUE)
    await stop(sql, `preact-components`)
    const gh = fakeGh()
    const pass = bumper(sql, gh)
    expect(await pass.bumps()).toEqual([HELD, HELD])
    expect([pass.calls, pass.fetches, gh.calls]).toEqual([[], [], []])
  })
})

Deno.test(`a held release with a saved version keeps its place, and opens from its saved head once the stop is cleared`, async () => {
  await withSchema(async (sql) => {
    await secondProject(sql)
    const held = await release(sql, UI, `queued`)
    await pushed(sql, held)
    const younger = await release(sql, UI, `queued`, 1, OTHER_ISSUE)
    await stop(sql, `ringmaster-next`)
    const gh = fakeGh()
    const pass = bumper(sql, gh)
    expect(await pass.bumps()).toEqual([
      `release of ${UI} 1.5.0 held: its project is stopped: broken CI`,
    ])
    expect(creates(gh)).toBe(0)
    expect((await row(sql, younger)).version).toBe(null)
    await clear(sql)
    expect(await pass.bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    expect(pass.calls.filter((argv) => argv.includes(`commit`))).toEqual([])
  })
})

Deno.test(`a stop set while the bump runs opens no pull request and keeps the release queued`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const gh = fakeGh()
    const pass = bumper(sql, gh)
    pass.hooks.onRun = async (argv) => {
      if (argv.includes(`commit`)) await stop(sql, `ringmaster-next`)
    }
    expect(await pass.bumps()).toEqual([
      `release of ${UI} 1.5.0 held: its project is stopped: broken CI`,
    ])
    expect(creates(gh)).toBe(0)
    expect(await row(sql, id)).toMatchObject({ stage: `queued`, version: `1.5.0`, head: HEAD })
  })
})

Deno.test(`a queued release's stopped time does not count toward its wait limit`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const longAgo = new Date(NOW.getTime() - 10 * 24 * 60 * 60_000)
    await sql`UPDATE queue_releases SET since = ${longAgo} WHERE id = ${id}`
    await stop(sql, `ringmaster-next`)
    const pass = bumper(sql, fakeGh())
    pass.hooks.jsr = 500
    expect(await pass.bumps()).toEqual([HELD])
    expect(await waitColumns(sql, id)).toEqual({
      stage: `queued`,
      since: null,
      attempts: 0,
      error: null,
    })
    await clear(sql)
    expect(await pass.bumps()).toEqual([
      `release of ${UI} waits: JSR gives no latest version of @spy4x/preact-ui`,
    ])
    expect(await waitColumns(sql, id)).toMatchObject({ stage: `queued`, since: NOW })
  })
})

Deno.test(`a queued release with a saved version opens before an older one with none`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `queued`)
    const versioned = await release(sql, UI, `queued`, 1)
    await pushed(sql, versioned)
    expect(await ids(sql)).toEqual([versioned])
  })
})

/** A source PR as `gh pr view` answers it. */
const SOURCE_VIEW = {
  state: `MERGED`,
  headRefOid: `e`.repeat(40),
  headRefName: `fix/a-bug`,
  baseRefName: `main`,
  author: { login: `acme` },
  title: `fix: a bug`,
  isDraft: false,
  mergeable: `UNKNOWN`,
  statusCheckRollup: [],
  comments: [],
}

const row = async (sql: postgres.Sql, id: string) =>
  (await sql`SELECT stage, version, pr, head, bump, error, attempts
    FROM queue_releases WHERE id = ${id}`)[0]

Deno.test(`a live queued release opens`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    expect(await ids(sql)).toEqual([id])
  })
})

Deno.test(`of two queued releases of one repository only the older opens`, async () => {
  await withSchema(async (sql) => {
    const newer = await release(sql, UI, `queued`, 5)
    const older = await release(sql, UI, `queued`, 1)
    expect(await ids(sql)).toEqual([older])
    expect(newer).not.toBe(older)
  })
})

Deno.test(`a second queued release of a repository waits while the first is in flight`, async () => {
  for (const stage of [`bump-pr`, `checks`, `tag-build`, `publish`]) {
    await withSchema(async (sql) => {
      await release(sql, UI, stage)
      await release(sql, UI, `queued`, 1)
      expect({ stage, open: await ids(sql) }).toEqual({ stage, open: [] })
    })
  }
})

Deno.test(`a failed release of a repository holds its queued release until it is resolved`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const RESOLVE_NOW = new Date(NOW.getTime() + 60_000)
    const failedAt = async (pr: string | null, minutes: number) => {
      const id = await release(sql, UI, `failed`, minutes)
      await sql`UPDATE queue_releases SET version = '1.5.0', pr = ${pr} WHERE id = ${id}`
      return id
    }
    const closed = await failedAt(`${UI}#7`, 0)
    const published = await failedAt(`${UI}#8`, 1)
    const queued = await release(sql, UI, `queued`, 2)
    expect(await ids(sql)).toEqual([])
    const gh = fakeGh()
    gh.prStates.set(`${UI}#7`, { state: `CLOSED` })
    gh.prStates.set(`${UI}#8`, { state: `MERGED` })
    let onJsr = false
    const lines: string[][] = []
    const resolver = releaseResolver(sql, {
      github: ghCli(gh.exec),
      jsrPublished: (ref) => Promise.resolve(onJsr && ref === `jsr:@spy4x/preact-ui@1.5.0`),
      jsrLatest: () => Promise.resolve(null),
      deleteBranch: () => Promise.resolve(),
    }, () => RESOLVE_NOW)
    // The closed PR is one way out; the merged one still holds the repository until JSR shows it.
    expect(await hintsDuring(sql, schema, async () => lines.push(await resolver()))).toEqual([1])
    expect(lines.pop()).toEqual([
      `the failed release of ${UI} no longer holds it: ${UI}#7 was closed unmerged`,
    ])
    expect(await ids(sql)).toEqual([])
    onJsr = true
    expect(await hintsDuring(sql, schema, async () => lines.push(await resolver()))).toEqual([1])
    expect(lines.pop()).toEqual([
      `the failed release of ${UI} no longer holds it: 1.5.0 is on JSR`,
    ])
    expect(await ids(sql)).toEqual([queued])
    const stages = await sql`SELECT id, stage, since FROM queue_releases
      WHERE id IN (${closed}, ${published}) ORDER BY created_at`
    expect(stages.map((r) => [r.id, r.stage, r.since])).toEqual([
      [closed, `resolved`, RESOLVE_NOW],
      [published, `resolved`, RESOLVE_NOW],
    ])
    // Nothing left failed: no save, no hint.
    expect(await hintsDuring(sql, schema, () => resolver())).toEqual([])
  })
})

Deno.test(`an ended or joined release of the repository holds nothing`, async () => {
  for (const stage of [`done`, `resolved`, `joined`]) {
    await withSchema(async (sql) => {
      await release(sql, UI, stage)
      const id = await release(sql, UI, `queued`, 1)
      expect({ stage, open: await ids(sql) }).toEqual({ stage, open: [id] })
    })
  }
})

Deno.test(`a release of a project in shadow mode stays untouched, with no command or gh call`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`, 0, `spy4x/seed#4`)
    const gh = fakeGh()
    const { bumps, calls, fetches } = bumper(sql, gh)
    expect(await bumps()).toEqual([])
    expect([calls, gh.calls, fetches]).toEqual([[], [], []])
    expect(await row(sql, id)).toMatchObject({ stage: `queued`, version: null, head: null })
  })
})

Deno.test(`queued releases of two repositories both open, by repository`, async () => {
  await withSchema(async (sql) => {
    const ui = await release(sql, UI, `queued`)
    const libs = await release(sql, LIBS, `queued`, 1)
    expect(await ids(sql)).toEqual([ui, libs])
  })
})

Deno.test(`one pass opens exactly one bump PR with the next version and moves the row to bump-pr`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const waiting = await release(sql, UI, `queued`, 1)
    const gh = fakeGh()
    const { bumps, calls } = bumper(sql, gh)
    expect(await bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    expect(await row(sql, id)).toEqual({
      stage: `bump-pr`,
      version: `1.5.0`,
      pr: `${UI}#1`,
      head: HEAD,
      bump: { pr: `${UI}#1`, head: HEAD },
      error: null,
      attempts: 0,
    })
    expect(gh.createdPulls.map((pull) => [pull.head, pull.title])).toEqual([
      [`release/v1.5.0`, `chore: release 1.5.0`],
    ])
    expect(calls.filter((argv) => argv.includes(`release:bump`))).toEqual([
      [`timeout`, `--kill-after=5s`, `600s`, `deno`, `task`, `release:bump`, `1.5.0`],
    ])
    // The second release waits while the first is in flight: the next pass opens nothing.
    expect(await bumps()).toEqual([])
    expect(gh.createdPulls.length).toBe(1)
    expect(await row(sql, waiting)).toMatchObject({ stage: `queued`, version: null })
  })
})

/** Passes once over `sql` and answers the lines, row `id` and the bump PRs opened. */
async function onePass(sql: postgres.Sql, id: string) {
  const gh = fakeGh()
  const lines = await bumper(sql, gh).bumps()
  return {
    lines,
    version: (await row(sql, id)).version,
    pulls: gh.createdPulls.map((pull) => [pull.head, pull.title]),
  }
}

/** What {@link onePass} answers for a major bump. */
const MAJOR_BUMP = {
  lines: [`release of ${UI} 2.0.0: opened ${UI}#1`],
  version: `2.0.0`,
  pulls: [[`release/v2.0.0`, `chore: release 2.0.0`]],
}

Deno.test(`a waiting patch followed by a waiting major publishes a major version`, async () => {
  await withSchema(async (sql) => {
    const patch = await release(sql, UI, `queued`, 0, undefined, `patch`)
    const major = await release(sql, UI, `queued`, 1, undefined, `major`)
    expect(await onePass(sql, patch)).toEqual(MAJOR_BUMP)
    expect(await row(sql, major)).toMatchObject({ stage: `queued`, version: null })
  })
})

Deno.test(`a waiting major of another repository does not raise the version`, async () => {
  await withSchema(async (sql) => {
    await release(sql, LIBS, `queued`, 1, undefined, `major`)
    await release(sql, UI, `queued`, 0, undefined, `patch`)
    const open = await queuedToOpen(sql)
    expect(open.map(({ repo, others }) => [repo, others])).toEqual([[UI, []], [LIBS, []]])
  })
})

Deno.test(`a queued major of a project in shadow mode counts for the version`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `queued`, -1, `acme/seed#1`, `major`)
    const patch = await release(sql, UI, `queued`, 0, undefined, `patch`)
    expect(await onePass(sql, patch)).toEqual(MAJOR_BUMP)
  })
})

Deno.test(`a held major counts for the version of another project's release of its repository`, async () => {
  await withSchema(async (sql) => {
    await secondProject(sql)
    const held = await release(sql, UI, `queued`, 0, undefined, `major`)
    await release(sql, UI, `queued`, 1, OTHER_ISSUE, `patch`)
    await stop(sql, `ringmaster-next`)
    expect(await bumper(sql, fakeGh()).bumps()).toEqual([
      HELD,
      `release of ${UI} 2.0.0: opened ${UI}#1`,
    ])
    expect(await row(sql, held)).toMatchObject({ stage: `queued`, version: null })
  })
})

Deno.test(`a release whose fix the latest published version holds settles done with that version and no bump`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    await sql`UPDATE queue_releases SET error = 'x', attempts = 2 WHERE id = ${id}`
    const gh = fakeGh()
    const { bumps, calls } = bumper(sql, gh, true)
    expect(await bumps()).toEqual([
      `release of ${UI}: ${UI}#${sources} already shipped in 1.4.2, settled done without a bump`,
    ])
    expect(await row(sql, id)).toEqual({
      stage: `done`,
      version: `1.4.2`,
      pr: null,
      head: null,
      bump: null,
      error: null,
      attempts: 0,
    })
    expect((await sql`SELECT since, updated_at FROM queue_releases WHERE id = ${id}`)[0])
      .toEqual({ since: NOW, updated_at: NOW })
    expect([calls, gh.createdPulls]).toEqual([[], []])
  })
})

Deno.test(`a rerun after a crash between the push and the PR opens one PR and bumps nothing again`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const gh = fakeGh()
    gh.refused.add(`create-pull ${UI}`)
    const { bumps, calls } = bumper(sql, gh)
    expect(await bumps()).toEqual([
      `release of ${UI} stopped at queued (attempt 1 of 3): gh pr create failed: GitHub refused the pull request`,
    ])
    expect(await row(sql, id)).toMatchObject({ stage: `queued`, version: `1.5.0`, head: HEAD })
    const before = calls.length
    gh.refused.delete(`create-pull ${UI}`)
    expect(await bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    // The rerun only reads the release tags for the body's floors: no bump, commit or push.
    expect(calls.slice(before).map((argv) => argv.slice(-3))).toEqual([[
      `ls-remote`,
      `--tags`,
      `origin`,
    ]])
    expect(gh.createdPulls.length).toBe(1)
    expect(await row(sql, id)).toMatchObject({ stage: `bump-pr`, pr: `${UI}#1` })
  })
})

Deno.test(`one pass follows the owner's open bump PR of the same version and opens none`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const gh = fakeGh()
    gh.titledPulls.set(UI, [{
      number: 7,
      title: `[WIP] chore: release 1.5.0`,
      author: { login: `acme` },
      headRefName: `chore/release-1-5-0`,
      headRefOid: HEAD,
      isCrossRepository: false,
    }])
    const { bumps, calls } = bumper(sql, gh)
    expect(await bumps()).toEqual([`release of ${UI} 1.5.0: follows ${UI}#7`])
    expect(await row(sql, id)).toMatchObject({
      stage: `bump-pr`,
      version: `1.5.0`,
      pr: `${UI}#7`,
      head: HEAD,
    })
    expect([calls, gh.createdPulls]).toEqual([[], []])
  })
})

Deno.test(`a stopped bump saves its error and one attempt and stays queued`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `queued`)
    const gh = fakeGh()
    gh.refused.add(`create-pull ${UI}`)
    const { bumps } = bumper(sql, gh)
    expect(await bumps()).toEqual([
      `release of ${UI} stopped at queued (attempt 1 of 3): gh pr create failed: GitHub refused the pull request`,
    ])
    expect(await row(sql, id)).toMatchObject({
      stage: `queued`,
      head: HEAD,
      error: `the queued step stopped: gh pr create failed: GitHub refused the pull request`,
      attempts: 1,
    })
  })
})

Deno.test(`a bump save that changed a row announces one change, and one on a release in another stage none`, async () => {
  await withSchema(async (sql, _app, schema) => {
    const saves = sqlBumpSaves(sql, () => NOW)
    const queued = await release(sql, UI, `queued`)
    const moved = await release(sql, LIBS, `checks`)
    const hints = (act: () => Promise<unknown>) => hintsDuring(sql, schema, act)
    expect(await hints(() => saves.opened(queued, `${UI}#5`, HEAD))).toEqual([1])
    expect(await hints(() => saves.opened(queued, `${UI}#5`, HEAD))).toEqual([])
    expect(await hints(() => saves.version(moved, `9.9.9`))).toEqual([])
    expect(await hints(() => saves.fail(moved, `queued`, `x`))).toEqual([])
    expect(await hints(() => saves.fail(moved, `checks`, `x`))).toEqual([1])
  })
})

Deno.test(`a save to a release that left queued changes nothing`, async () => {
  await withSchema(async (sql) => {
    const id = await release(sql, UI, `checks`)
    const saves = sqlBumpSaves(sql, () => NOW)
    expect(await saves.version(id, `9.9.9`)).toBe(false)
    expect(await saves.head(id, HEAD)).toBe(false)
    expect(await saves.opened(id, `${UI}#5`, HEAD)).toBe(false)
    expect(await saves.published(id, `9.9.9`)).toBe(false)
    expect(await saves.retry(id, `queued`, `x`, 1)).toBe(false)
    expect(await saves.fail(id, `queued`, `x`)).toBe(false)
    expect(await saves.clock(id, `queued`)).toBe(false)
    expect(await row(sql, id)).toEqual({
      stage: `checks`,
      version: null,
      pr: null,
      head: null,
      bump: null,
      error: null,
      attempts: 0,
    })
    // A queued row's clock starts once, and its version and head saves clear it.
    const queued = await release(sql, UI, `queued`)
    expect(await saves.clock(queued, `queued`)).toBe(true)
    const later = sqlBumpSaves(sql, () => new Date(NOW.getTime() + 60_000))
    expect(await later.clock(queued, `queued`)).toBe(false)
    expect((await sql`SELECT since FROM queue_releases WHERE id = ${queued}`)[0].since)
      .toEqual(NOW)
    expect(await saves.version(queued, `1.5.0`)).toBe(true)
    expect((await sql`SELECT since FROM queue_releases WHERE id = ${queued}`)[0].since).toBe(null)
    expect(await saves.retry(queued, `queued`, `x`, 2)).toBe(true)
    expect(await saves.opened(queued, `${UI}#5`, HEAD)).toBe(true)
    expect(await row(sql, queued)).toMatchObject({ stage: `bump-pr`, error: null, attempts: 0 })
  })
})

/**
 * A git whose origin keeps its branches across passes: `ls-remote` lists them, a push sets one to
 * the commit just made and a delete removes it. Each commit is a new id.
 */
function remoteGit() {
  const branches = new Map<string, string>()
  let commits = 0
  let at = ``
  const run: ScratchRun = (argv) => {
    const last = argv.at(-1)!
    if (argv.includes(`ls-remote`)) {
      const sha = branches.get(last)
      return Promise.resolve(ok(sha ? `${sha}\t${last}\n` : ``))
    }
    if (argv.includes(`commit`)) at = `${++commits}`.repeat(40)
    if (argv.includes(`push`)) {
      const [from, to] = last.split(`:`)
      if (from) branches.set(to, at)
      else branches.delete(to)
    }
    if (argv.includes(`status`)) return Promise.resolve(ok(` M deno.json\n`))
    if (argv.includes(`rev-parse`)) return Promise.resolve(ok(`${at}\n`))
    return Promise.resolve(ok())
  }
  return { run, branches }
}

Deno.test(`closing a failed release's PR lets the next release of its version get a new branch and PR`, async () => {
  await withSchema(async (sql) => {
    const first = await release(sql, UI, `queued`)
    const gh = fakeGh()
    const git = remoteGit()
    const scratch = { run: git.run, files: FILES, home: `/home/x` }
    const bumps = releaseBumper(sql, {
      scratch,
      github: ghCli(gh.exec),
      fetch: () => Promise.resolve(new Response(`{"latest":"1.4.2"}`)),
    }, () => NOW)
    const resolver = releaseResolver(sql, {
      github: ghCli(gh.exec),
      jsrPublished: () => Promise.resolve(false),
      jsrLatest: () => Promise.resolve(`1.4.2`),
      deleteBranch: (repo, version, head) => deleteReleaseBranch(scratch, repo, version, head),
    }, () => NOW)
    const source = async () => {
      for (const { source } of await sql`SELECT source FROM queue_releases`) {
        gh.bumpViews.set(source, { ...SOURCE_VIEW, mergeCommit: { oid: FIX } })
      }
      gh.compares.set(`${UI}:v1.4.2...${FIX}`, `ahead`)
    }
    await source()
    expect(await bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    const head = (await row(sql, first)).head
    await sql`UPDATE queue_releases SET stage = 'failed' WHERE id = ${first}`
    gh.prStates.set(`${UI}#1`, { state: `CLOSED` })
    gh.branchPulls.set(`${UI}:release/v1.5.0`, [
      { number: 1, headRefOid: head, isCrossRepository: false, state: `CLOSED` },
    ])
    const next = await release(sql, UI, `queued`, 1)
    await source()
    expect(await resolver()).toEqual([
      `the failed release of ${UI} no longer holds it: ${UI}#1 was closed unmerged`,
    ])
    expect([...git.branches]).toEqual([])
    expect(await bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#2`])
    const second = await row(sql, next)
    expect(second.head).not.toBe(head)
    expect([...git.branches]).toEqual([[`refs/heads/release/v1.5.0`, second.head]])
  })
})

Deno.test(`a release held 4 hours behind a failed one is reported once, and a shadow project's is not`, async () => {
  await withSchema(async (sql) => {
    const failed = await release(sql, UI, `failed`)
    await sql`UPDATE queue_releases SET version = '1.5.0', pr = ${`${UI}#7`}, since = ${NOW}
      WHERE id = ${failed}`
    await release(sql, UI, `queued`, 10)
    await release(sql, UI, `queued`, 20)
    await release(sql, LIBS, `failed`)
    await release(sql, LIBS, `queued`, 1, `acme/seed#3`)
    await sql`UPDATE queue_releases SET pr = ${`${LIBS}#8`} WHERE stage = 'failed' AND repo = ${LIBS}`
    const gh = fakeGh()
    gh.prStates.set(`${UI}#7`, { state: `OPEN` })
    gh.prStates.set(`${LIBS}#8`, { state: `OPEN` })
    let now = new Date(NOW.getTime() + 10 * 60_000 + 4 * 60 * 60_000 - 1)
    const resolver = releaseResolver(sql, {
      github: ghCli(gh.exec),
      jsrPublished: () => Promise.resolve(false),
      jsrLatest: () => Promise.resolve(null),
      deleteBranch: () => Promise.resolve(),
    }, () => now)
    expect(await resolver()).toEqual([])
    now = new Date(now.getTime() + 1)
    expect(await resolver()).toEqual([
      `releases of ${UI} are held: 2 queued behind its failed release of 1.5.0, waiting since ` +
      `2026-11-28T05:10:00.000Z; finish it by hand so JSR shows that version or a newer one, or ` +
      `close ${UI}#7 unmerged if it is still open`,
    ])
    expect(await resolver()).toEqual([])
  })
})
