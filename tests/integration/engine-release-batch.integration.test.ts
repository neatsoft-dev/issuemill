import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type postgres from "postgres"
import { uuidV7 } from "@spy4x/platform/universal/uuid"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import {
  ghCli,
  releaseAlerter,
  releaseBumper,
  releaseResolver,
  releaseTagger,
  type ScratchFiles,
  type ScratchRun,
} from "@server/engine-queue/+lib.ts"
import { install } from "@server/engine-settings/install.ts"
import { recordBatches } from "@server/engine-queue/release-batch-record.ts"
import { gitRig } from "@server/engine-queue/testing/git-rig.ts"
import type { Push, PushOutcome } from "@server/engine-pushes/+lib.ts"
import { type FakeGh, fakeGh } from "@server/engine-queue/testing/fake-gh.ts"
import { migratedSchema } from "./migrated-schema.ts"

/**
 * The passes a batched release adds (`release-batch-record.ts`) on a real Postgres, with a fake
 * `gh`, a fake JSR and a scripted git; the merge trains run on real git. Needs `DB_HOST`,
 * `DB_USER`, `DB_PASS` and `DB_NAME`; it fails when they are missing rather than skipping.
 */

const NOW = new Date(`2026-11-28T05:00:00.000Z`)
const UI = `spy4x/preact-components`
const LIBS = `spy4x/ts-libs`
const ISSUE = `acme/ringmaster-next#9`
const HEAD = `c`.repeat(40)
const RECIPE = {
  bump: [`deno`, `task`, `release:bump`, `{version}`],
  checks: [],
  tag: `v{version}`,
  jsr: [`@spy4x/preact-ui`],
}
const BATCHED = { ...RECIPE, batch: { everyHours: 3, ignore: [`infra`] } }

const { withSchema } = migratedSchema({
  max: 4,
  seed: async (sql) => {
    for (const project of [`ringmaster-next`, `preact-components`, `ts-libs`]) {
      await sql`INSERT INTO queue_projects (project, shadow, updated_at)
        VALUES (${project}, false, ${NOW})`
    }
  },
})

const ok = (stdout = ``): RunCommandResult => ({ success: true, code: 0, stdout, stderr: `` })

const FILES: ScratchFiles = {
  readText: () => Promise.resolve(null),
  writeText: () => Promise.resolve(),
  mkdirp: () => Promise.resolve(),
  makeTempDir: () => Promise.resolve(`/scratch/t`),
  removeTree: () => Promise.resolve(),
  readDir: () => Promise.resolve([]),
  lock: () => Promise.resolve({ release: () => Promise.resolve() }),
}

/** A commit on main: its one-letter id, repeated, and its message. */
type Commit = [string, string]

/**
 * A scripted git whose repositories have the tag `v1.4.2`, made `hours` before {@link NOW}, and
 * `commits` since it, newest first. A repository in `broken` fails its tag listing.
 */
function host(sql: postgres.Sql, gh: FakeGh, commits: Commit[], hours = 4, noJsr = false) {
  const calls: string[][] = []
  const broken = new Set<string>()
  const run: ScratchRun = (argv) => {
    calls.push(argv)
    if (argv.includes(`ls-remote`)) {
      if ([...broken].some((name) => argv.join(` `).includes(name))) {
        return Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `no route` })
      }
      return Promise.resolve(
        ok(argv.includes(`--tags`) ? `${`a`.repeat(40)}\trefs/tags/v1.4.2\n` : ``),
      )
    }
    if (argv.includes(`--format=%ct`)) {
      return Promise.resolve(ok(`${NOW.getTime() / 1000 - hours * 3600}\n`))
    }
    if (argv.includes(`--format=%H%n%B`)) {
      return Promise.resolve(
        ok(commits.map(([id, message]) => `${id.repeat(40)}\n${message}\n\0`).join(``)),
      )
    }
    if (argv.includes(`status`)) return Promise.resolve(ok(` M deno.json\n`))
    if (argv.includes(`rev-parse`)) return Promise.resolve(ok(`${HEAD}\n`))
    return Promise.resolve(ok())
  }
  const bumps = releaseBumper(sql, {
    scratch: { run, files: FILES, home: `/home/x` },
    github: ghCli(gh.exec),
    fetch: () => Promise.resolve(Response.json(noJsr ? {} : { latest: `1.4.2` })),
  }, () => NOW)
  return { bumps, calls, broken, run }
}

/** A release of `repo` in `stage`, asked for by `issue` unless it is its own source. */
async function release(sql: postgres.Sql, repo: string, stage: string, n = 1, issue = ISSUE) {
  const id = uuidV7()
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, stage, created_at, updated_at)
    VALUES (${id}, ${`${repo}#${n}`}, ${repo}, ${issue}, 'patch', ${sql.json(RECIPE)}, ${stage},
      ${NOW}, ${NOW})`
  return id
}

/** Gives `repo` the recipe `recipe` on main. */
const recipeOnMain = (gh: FakeGh, repo: string, recipe: unknown) =>
  gh.mainFiles.set(`${repo}:.ringmaster/release.json`, JSON.stringify(recipe))

/** Makes `repo#n` a PR merged as the commit `id`. */
const merged = (gh: FakeGh, repo: string, n: number, id: string) =>
  gh.bumpViews.set(`${repo}#${n}`, {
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
    mergeCommit: { oid: id.repeat(40) },
  })

const rows = async (sql: postgres.Sql) =>
  (await sql`SELECT source, issue, level, stage, after FROM queue_releases
    WHERE stage <> 'done' ORDER BY source`).map((row) => ({ ...row }))

const COMMITS: Commit[] = [
  [`1`, `docs: words (#9)`],
  [`2`, `fix: a leak (#8)`],
  [`3`, `feat: a panel (#7)`],
]

Deno.test(`repository scope records and opens only the selected batch`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    for (const repo of [UI, LIBS]) {
      await release(sql, repo, `done`)
      recipeOnMain(gh, repo, BATCHED)
      merged(gh, repo, 8, `2`)
    }
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps(``)).toEqual([])
    expect(pass.calls).toEqual([])
    expect(gh.calls).toEqual([])
    expect(await pass.bumps(UI)).toHaveLength(2)
    expect((await rows(sql)).map((r) => r.source)).toEqual([`${UI}#8`])
    expect(gh.calls.flat()).not.toContain(LIBS)
    expect(await pass.bumps(LIBS)).toHaveLength(2)
  })
})

Deno.test(`a repository with no busy release records a batch and opens it in the same pass`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps()).toEqual([
      `release of ${UI}: recorded a minor batch for ${UI}#8`,
      `release of ${UI} 1.5.0: opened ${UI}#1`,
    ])
    expect(await rows(sql)).toEqual([
      { source: `${UI}#8`, issue: `${UI}#8`, level: `minor`, stage: `bump-pr`, after: null },
    ])
    expect(await pass.bumps()).toEqual([])
  })
})

Deno.test(`a batch takes the newest unreleased commit whose merged PR has no release`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`, 8)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 7, `3`)
    await host(sql, gh, COMMITS).bumps()
    expect((await rows(sql)).map((row) => row.source)).toEqual([`${UI}#7`])
  })
})

Deno.test(`a batch whose commits name another merge of a PR records nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `9`)
    merged(gh, UI, 7, `9`)
    expect(await host(sql, gh, COMMITS).bumps()).toEqual([
      `batched release of ${UI} waits: no merged pull request without a release names an unreleased commit`,
    ])
    expect(await rows(sql)).toEqual([])
  })
})

Deno.test(`a batch before its time records nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    expect(await host(sql, gh, COMMITS, 1).bumps()).toEqual([
      `batched release of ${UI} waits: its batch opens at 2026-11-28T07:00:00.000Z`,
    ])
    expect(await rows(sql)).toEqual([])
  })
})

Deno.test(`a repository with a failed or in-flight release records no batch and reads nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    await release(sql, UI, `failed`, 2)
    await release(sql, LIBS, `done`)
    await release(sql, LIBS, `checks`, 2)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    recipeOnMain(gh, LIBS, BATCHED)
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps()).toEqual([])
    expect([pass.calls, gh.calls]).toEqual([[], []])
  })
})

Deno.test(`a stopped project's repository records no batch and reads nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    await sql`INSERT INTO project_stops (project, reason, updated_by)
      VALUES ('preact-components', 'broken CI', 1)`
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps()).toEqual([])
    expect([pass.calls, gh.calls]).toEqual([[], []])
  })
})

Deno.test(`a repository whose recipe has no batch records nothing and runs no git`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    await release(sql, LIBS, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, RECIPE)
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps()).toEqual([])
    expect(pass.calls).toEqual([])
  })
})

Deno.test(`a repository whose git read fails waits while the next one records`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    await release(sql, LIBS, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    recipeOnMain(gh, LIBS, BATCHED)
    merged(gh, LIBS, 8, `2`)
    const pass = host(sql, gh, COMMITS)
    pass.broken.add(`preact-components`)
    const lines = await pass.bumps()
    expect(lines[0]).toContain(`batched release of ${UI} waits: reading the release tags`)
    expect((await rows(sql)).map((row) => row.source)).toEqual([`${LIBS}#8`])
  })
})

/** An alerter over `gh`, recording its pushes; `state.sent` false refuses them. */
function alerts(sql: postgres.Sql, gh: FakeGh) {
  const pushes: Push[] = []
  const state = { sent: true }
  const push = (message: Push): Promise<PushOutcome> => {
    pushes.push(message)
    return Promise.resolve(
      state.sent ? { sent: true } as PushOutcome : { sent: false, detail: `no device` },
    )
  }
  const alerter = () => releaseAlerter(sql, { github: ghCli(gh.exec), push, now: () => NOW })
  return { alerter, pushes, state }
}

/** The pass that resolves a failed release, with nothing on JSR. */
const resolves = (sql: postgres.Sql, gh: FakeGh) =>
  releaseResolver(sql, {
    github: ghCli(gh.exec),
    jsrPublished: () => Promise.resolve(false),
    jsrLatest: () => Promise.resolve(null),
    deleteBranch: () => Promise.resolve(),
  }, () => NOW)

/** A failed batch release of {@link UI} PR 8 with a secret-looking error, and its PR to comment. */
async function failedBatch(sql: postgres.Sql, gh: FakeGh) {
  const source = `${UI}#8`
  await release(sql, UI, `failed`, 8, source)
  await sql`UPDATE queue_releases SET error = 'token <REDACTED:KIND> refused'`
  gh.views.set(
    source,
    gh.view({
      number: 8,
      title: `fix: a leak`,
      labels: [],
      author: { login: `acme` },
      milestone: null,
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    }, UI),
  )
  return () => gh.views.get(source)!.comments.map((comment) => comment.body)
}

Deno.test(`repository scope alerts failed and recently resolved batches once each`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    await release(sql, LIBS, `resolved`, 8, `${LIBS}#8`)
    gh.views.set(`${LIBS}#8`, structuredClone(gh.views.get(`${UI}#8`)!))
    const host = alerts(sql, gh)
    const alert = host.alerter()
    expect(await alert(`unknown/repo`)).toEqual([])
    expect(gh.calls).toEqual([])
    expect(await alert(LIBS)).toHaveLength(1)
    expect(comments()).toEqual([])
    expect(await alert(UI)).toHaveLength(1)
    expect(await alert()).toEqual([])
    expect(host.pushes.map((push) => push.title)).toEqual([
      `Release of ${LIBS} failed`,
      `Release of ${UI} failed`,
    ])
  })
})

Deno.test(`a failed batch release pushes the owner its error and comments once without it`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    const host = alerts(sql, gh)
    const alert = host.alerter()
    expect(await alert()).toEqual([
      `told the owner that the batched release of ${UI} no version yet failed`,
    ])
    expect(await alert()).toEqual([])
    expect(await host.alerter()()).toEqual([])
    expect(host.pushes.map((push) => push.body)).toEqual([
      `${UI} (no version yet): token <REDACTED:KIND> refused`,
    ])
    expect(comments().length).toBe(1)
    expect(comments()[0]).not.toContain(`refused`)
    expect(comments()[0]).toContain(`<!-- agent -->`)
  })
})

Deno.test(`a push not sent posts no comment and is tried again`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    const host = alerts(sql, gh)
    const alert = host.alerter()
    host.state.sent = false
    expect((await alert()).join()).toContain(`the push was not sent: no device`)
    expect(comments()).toEqual([])
    host.state.sent = true
    await alert()
    expect([host.pushes.length, comments().length]).toEqual([2, 1])
  })
})

Deno.test(`a push not sent is tried again after the row is resolved`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    const host = alerts(sql, gh)
    const alert = host.alerter()
    host.state.sent = false
    await alert()
    await resolves(sql, gh)()
    expect((await rows(sql)).map((row) => row.stage)).toEqual([`resolved`])
    host.state.sent = true
    await alert()
    await alert()
    expect([host.pushes.length, comments().length]).toEqual([2, 1])
    expect(host.pushes[1].body).toContain(`refused`)
  })
})

Deno.test(`a release resolved more than a day ago alerts nobody`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    await sql`UPDATE queue_releases SET stage = 'resolved',
      updated_at = ${new Date(NOW.getTime() - 25 * 3_600_000)}`
    const host = alerts(sql, gh)
    expect(await host.alerter()()).toEqual([])
    expect([host.pushes.length, comments().length]).toEqual([0, 0])
  })
})

Deno.test(`a failed comment is tried again without a second push`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    const host = alerts(sql, gh)
    const alert = host.alerter()
    gh.refused.add(`comment ${UI}#8`)
    expect((await alert()).join()).toContain(`not yet told in full`)
    gh.refused.clear()
    await alert()
    expect([host.pushes.length, comments().length]).toEqual([1, 1])
  })
})

Deno.test(`a failed release a lead asked for alerts nobody here`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `failed`)
    const host = alerts(sql, fakeGh())
    expect(await host.alerter()()).toEqual([])
    expect(host.pushes).toEqual([])
  })
})

Deno.test(`a batched release that failed holds the next batch for everyHours`, async () => {
  await withSchema(async (sql) => {
    const gh = fakeGh()
    const comments = await failedBatch(sql, gh)
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 7, `3`)
    const alert = alerts(sql, gh)
    const owner = alert.alerter()
    const resolve = resolves(sql, gh)
    const pass = host(sql, gh, COMMITS)
    await owner()
    await resolve()
    expect(await pass.bumps()).toEqual([
      `batched release of ${UI} waits: its last batched release failed; it tries again at 2026-11-28T08:00:00.000Z`,
    ])
    expect(pass.calls).toEqual([])
    await owner()
    expect([alert.pushes.length, comments().length]).toEqual([1, 1])
    expect((await rows(sql)).map((row) => row.stage)).toEqual([`resolved`])
    await sql`UPDATE queue_releases SET updated_at = ${new Date(NOW.getTime() - 3 * 3_600_000)}`
    expect((await pass.bumps())[0]).toBe(`release of ${UI}: recorded a minor batch for ${UI}#7`)
  })
})

Deno.test(`a resolved release a lead asked for holds no batch`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `resolved`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    expect((await host(sql, gh, COMMITS).bumps())[0]).toBe(
      `release of ${UI}: recorded a minor batch for ${UI}#8`,
    )
  })
})

/** Answers HTTP 502 to each `gh` call whose arguments `fails` names. */
function breakGh(gh: FakeGh, fails: (args: string) => boolean): void {
  const real = gh.exec
  gh.exec = (...call) =>
    fails(call[0].join(` `))
      ? Promise.resolve({ success: false, code: 1, stdout: ``, stderr: `HTTP 502` })
      : real(...call)
}

/** An open owner release PR of {@link UI} titled for `version`. */
const openRelease = (gh: FakeGh, version: string) =>
  gh.titledPulls.set(UI, [{
    number: 40,
    title: `chore: release ${version}`,
    author: { login: install().owner },
    headRefName: `release/v${version}`,
    headRefOid: HEAD,
    isCrossRepository: false,
  }])

const creates = (gh: FakeGh) => gh.createdPulls.length

/** A queued release of {@link UI} PR `n`, as the batch records one. */
async function queuedBatch(sql: postgres.Sql, n: number, level: string) {
  await sql`INSERT INTO queue_releases
      (id, source, repo, issue, level, recipe, stage, created_at, updated_at)
    VALUES (${uuidV7()}, ${`${UI}#${n}`}, ${UI}, ${`${UI}#${n}`}, ${level},
      ${sql.json(BATCHED)}, 'queued', ${NOW}, ${NOW})`
}

Deno.test(`a release recorded before a crash is the one the next pass opens`, async () => {
  await withSchema(async (sql) => {
    await queuedBatch(sql, 8, `minor`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    const pass = host(sql, gh, COMMITS)
    expect(await pass.bumps()).toEqual([`release of ${UI} 1.5.0: opened ${UI}#1`])
    expect(await pass.bumps()).toEqual([])
    expect([(await rows(sql)).map((row) => row.source), creates(gh)]).toEqual([[`${UI}#8`], 1])
  })
})

Deno.test(`a recut cut off after its branch delete fails the closed PR and opens none beside it`, async () => {
  await withSchema(async (sql) => {
    await queuedBatch(sql, 8, `patch`)
    await sql`UPDATE queue_releases SET stage = 'bump-pr', version = '1.4.3', pr = ${`${UI}#5`},
      head = ${HEAD}`
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 7, `3`)
    gh.bumpViews.set(`${UI}#5`, {
      state: `CLOSED`,
      headRefOid: HEAD,
      headRefName: `release/v1.4.3`,
      baseRefName: `main`,
      author: { login: `acme` },
      title: `chore: release 1.4.3`,
      isDraft: false,
      mergeable: `UNKNOWN`,
      statusCheckRollup: [],
      comments: [],
      mergeCommit: null,
    })
    gh.prStates.set(`${UI}#5`, { state: `CLOSED` })
    const pass = host(sql, gh, COMMITS)
    const tag = releaseTagger(sql, {
      scratch: { run: pass.run, files: FILES, home: `/home/x` },
      github: ghCli(gh.exec),
      fetch: () => Promise.resolve(Response.json({ latest: `1.4.2` })),
    }, () => NOW)
    const resolve = releaseResolver(sql, {
      github: ghCli(gh.exec),
      jsrPublished: () => Promise.resolve(false),
      jsrLatest: () => Promise.resolve(null),
      deleteBranch: () => Promise.resolve(),
    }, () => NOW)
    expect((await tag()).join()).toContain(`${UI}#5 was closed unmerged`)
    expect(await pass.bumps()).toEqual([])
    await resolve()
    expect((await pass.bumps()).join()).toContain(`its last batched release failed`)
    expect([(await rows(sql)).map((row) => row.stage), creates(gh)]).toEqual([[`resolved`], 0])
  })
})

Deno.test(`another open release PR or an untagged release commit records nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    openRelease(gh, `9.9.9`)
    expect(await host(sql, gh, COMMITS).bumps()).toEqual([
      `batched release of ${UI} waits: #40 already releases another version`,
    ])
    gh.titledPulls.clear()
    const untagged: Commit[] = [...COMMITS, [`4`, `chore: release 1.4.3 (#6)`]]
    expect(await host(sql, gh, untagged).bumps()).toEqual([
      `batched release of ${UI} waits: main holds a release commit with no tag`,
    ])
    expect(await rows(sql)).toEqual([])
  })
})

const UNREADABLE: [string, (gh: FakeGh) => void, string][] = [
  [`recipe`, (gh) => breakGh(gh, (args) => args.includes(`/contents/`)), `HTTP 502`],
  [`PR list`, (gh) => breakGh(gh, (args) => args.includes(`pr list`)), `HTTP 502`],
  [`merged PR`, (gh) => breakGh(gh, (args) => args.includes(`pr view`)), `HTTP 502`],
  [`JSR answer`, (gh) => openRelease(gh, `1.5.0`), `JSR gives no readable versions`],
]

for (const [what, spoil, why] of UNREADABLE) {
  Deno.test(`an unreadable ${what} is one line and records nothing`, async () => {
    await withSchema(async (sql) => {
      await release(sql, UI, `done`)
      const gh = fakeGh()
      recipeOnMain(gh, UI, BATCHED)
      merged(gh, UI, 8, `2`)
      spoil(gh)
      const lines = await host(sql, gh, COMMITS, 4, what === `JSR answer`).bumps()
      expect(lines.length).toBe(1)
      expect(lines[0]).toContain(`batched release of ${UI} waits: `)
      expect(lines[0]).toContain(why)
      expect(await rows(sql)).toEqual([])
    })
  })
}

Deno.test(`two queued rows of a batched repository make one bump at the highest level`, async () => {
  await withSchema(async (sql) => {
    await queuedBatch(sql, 8, `patch`)
    await queuedBatch(sql, 7, `minor`)
    const gh = fakeGh()
    merged(gh, UI, 8, `2`)
    merged(gh, UI, 7, `3`)
    const fixes: Commit[] = [[`2`, `fix: a leak (#8)`]]
    expect(await host(sql, gh, fixes).bumps()).toEqual([
      `release of ${UI} 1.5.0: opened ${UI}#1`,
    ])
    expect(creates(gh)).toBe(1)
  })
})

Deno.test(`a release queued while the batch records one leaves the insert with nothing`, async () => {
  await withSchema(async (sql) => {
    await release(sql, UI, `done`)
    const gh = fakeGh()
    recipeOnMain(gh, UI, BATCHED)
    merged(gh, UI, 8, `2`)
    const real = gh.exec
    let landed = false
    gh.exec = async (...call) => {
      if (!landed && call[0].join(` `).includes(`pr view`)) {
        landed = true
        await release(sql, UI, `queued`, 30)
      }
      return await real(...call)
    }
    await host(sql, gh, COMMITS).bumps()
    expect((await rows(sql)).map((row) => row.source)).toEqual([`${UI}#30`])
  })
})

/** Runs git through `sh`, which this folder's tests may start; `git` itself they may not. */
const viaSh = (argv: string[]) => runCommand([`sh`, `-c`, `exec "$@"`, `sh`, ...argv])

const WAITS =
  `batched release of ${UI} waits: no merged pull request without a release names an unreleased commit`

/** {@link UI} on real git, tagged `v1.4.2`, with a fake `gh` that knows the PRs of {@link pr}. */
async function trains(
  sql: postgres.Sql,
  body: (t: Awaited<ReturnType<typeof trainRig>>) => Promise<void>,
) {
  const home = await Deno.makeTempDir()
  try {
    await body(await trainRig(sql, home))
  } finally {
    await Deno.remove(home, { recursive: true })
  }
}

async function trainRig(sql: postgres.Sql, home: string) {
  const git = await gitRig(viaSh, home)
  await git.git(`tag`, `v1.4.2`)
  await release(sql, UI, `done`)
  const gh = fakeGh()
  recipeOnMain(gh, UI, BATCHED)
  const calls: string[] = []
  const real = gh.exec
  gh.exec = (...call) => {
    calls.push(call[0].join(` `))
    return real(...call)
  }
  /** Makes `UI#n` a PR merged as `sha`; a `listed` one is among the newest merged PRs. */
  const pr = (
    n: number,
    sha: string,
    { title = `fix: a bug`, head = `fix/a-bug`, listed = true } = {},
  ) => {
    merged(gh, UI, n, `0`)
    const view = gh.bumpViews.get(`${UI}#${n}`)!
    gh.bumpViews.set(`${UI}#${n}`, { ...view, title, headRefName: head, mergeCommit: { oid: sha } })
    if (listed) {
      gh.pulls.set(UI, [...gh.pulls.get(UI) ?? [], {
        number: n,
        title,
        body: ``,
        author: { login: `acme` },
        mergedAt: NOW.toISOString(),
        mergeCommit: { oid: sha },
      }])
    }
  }
  const trainPr = (n: number, sha: string) =>
    pr(n, sha, { title: `[Train] fix: changes`, head: `train/1` })
  /** Commits `message` on a new branch `name` cut from `from`. */
  const branch = async (name: string, message: string, file = `src/${name}`, from = `main`) => {
    await git.on(name, from)
    return await git.commit(message, file)
  }
  /** Lands `branches` on main through the train `train/1`; answers each merge, the train's last. */
  const train = async (...branches: string[]) => {
    await git.on(`train/1`, `main`)
    const merges: string[] = []
    for (const name of branches) merges.push(await git.merge(`train/1`, name))
    return [...merges, await git.merge(`main`, `train/1`)]
  }
  /** Pushes main and runs one pass, after the batch's time. */
  const pass = async () => {
    await git.push()
    return await recordBatches(sql, {
      scratch: { run: viaSh, files: FILES, home },
      github: ghCli(gh.exec),
      fetch: () => Promise.resolve(Response.json({ latest: `1.4.2` })),
      held: () => Promise.resolve(null),
      now: () => new Date(Date.now() + 4 * 3_600_000),
    })
  }
  /** The queued release's PR number and level. */
  const queued = async () =>
    (await rows(sql)).map((row) => [Number(row.source.split(`#`)[1]), row.level])
  return { ...git, home, gh, calls, pr, trainPr, branch, train, pass, queued }
}

const recorded = (level: string, n: number) => [
  `release of ${UI}: recorded a ${level} batch for ${UI}#${n}`,
]

Deno.test(`a batch landed only by a train makes one release, against a source PR`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.branch(`b`, `feat: b`)
      const [a, b, train] = await t.train(`a`, `b`)
      t.pr(11, a)
      t.pr(12, b)
      t.trainPr(13, train)
      const lines = await t.pass()
      const queued = await t.queued()
      expect(queued.map(([, level]) => level)).toEqual([`minor`])
      const source = Number(queued[0][0])
      expect([11, 12]).toContain(source)
      expect(lines).toEqual(recorded(`minor`, source))
      expect(await t.pass()).toEqual([])
      expect((await t.queued()).length).toBe(1)
    })
  )
})

for (const newest of [`squash`, `train`]) {
  Deno.test(`a train and a squash merge, the ${newest} last, make one release at the highest level`, async () => {
    await withSchema((sql) =>
      trains(sql, async (t) => {
        const squash = async (message: string) => {
          await t.on(`main`)
          t.pr(5, await t.commit(message, `src/s`))
        }
        if (newest === `train`) await squash(`fix: s (#5)`)
        await t.branch(`a`, newest === `train` ? `feat: a` : `fix: a`)
        const [a, train] = await t.train(`a`)
        t.pr(11, a)
        t.trainPr(13, train)
        if (newest === `squash`) await squash(`feat: s (#5)`)
        expect((await t.pass()).length).toBe(1)
        const queued = await t.queued()
        expect(queued.map(([, level]) => level)).toEqual([`minor`])
        expect([5, 11]).toContain(queued[0][0])
      })
    )
  })
}

Deno.test(`a train that changed only ignored paths records nothing`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`, `infra/a`)
      const [a, train] = await t.train(`a`)
      t.pr(11, a)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual([])
      expect(await t.queued()).toEqual([])
    })
  )
})

Deno.test(`a mixed train never records the PR that changed only ignored paths`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.branch(`b`, `feat: only ignored`, `infra/b`)
      const [a, b, train] = await t.train(`a`, `b`)
      t.pr(11, a)
      t.pr(12, b)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual(recorded(`patch`, 11))
    })
  )
})

for (const [what, real] of [[`a merged PR`, true], [`no PR`, false]] as const) {
  Deno.test(`a train commit's false number that names ${what} is not read`, async () => {
    await withSchema((sql) =>
      trains(sql, async (t) => {
        await t.branch(`a`, `fix: a (#77)`)
        const [a, train] = await t.train(`a`)
        t.pr(11, a)
        t.trainPr(13, train)
        if (real) t.pr(77, `7`.repeat(40))
        expect(await t.pass()).toEqual(recorded(`patch`, 11))
        expect(t.calls.filter((call) => call.includes(`pr view 77 `))).toEqual([])
      })
    )
  })
}

Deno.test(`a train refreshed with main records each source once, and a squash as its own PR`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.on(`train/1`, `main`)
      t.pr(11, await t.merge(`train/1`, `a`))
      await t.on(`main`)
      t.pr(5, await t.commit(`fix: squashed (#5)`, `src/s`))
      await t.merge(`train/1`, `main`)
      await t.branch(`b`, `fix: b`)
      t.pr(12, await t.merge(`train/1`, `b`))
      t.trainPr(13, await t.merge(`main`, `train/1`))
      const sources: unknown[] = []
      for (let i = 0; i < 3; i++) {
        await t.pass()
        sources.push(...(await t.queued()).map(([source]) => source))
        await sql`UPDATE queue_releases SET stage = 'done'`
      }
      expect(sources.sort()).toEqual([11, 12, 5])
      expect(await t.pass()).toEqual([WAITS])
    })
  )
})

Deno.test(`a squash on main that a train's refresh also holds needs no merged list`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.on(`train/1`, `main`)
      await t.on(`main`)
      t.pr(5, await t.commit(`fix: squashed (#5)`, `src/s`), { listed: false })
      await t.merge(`train/1`, `main`)
      await t.merge(`main`, `train/1`)
      expect(await t.pass()).toEqual(recorded(`patch`, 5))
    })
  )
})

Deno.test(`a source branch with merges of its own records the source PR`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.on(`main`)
      await t.commit(`docs: d`, `src/d`)
      await t.merge(`a`, `main`)
      await t.branch(`sub`, `fix: sub`, `src/sub`, `a`)
      await t.merge(`a`, `sub`)
      const [a, train] = await t.train(`a`)
      t.pr(11, a)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual(recorded(`patch`, 11))
      await sql`UPDATE queue_releases SET stage = 'done'`
      expect(await t.pass()).toEqual([WAITS])
    })
  )
})

Deno.test(`an ordinary PR landed by a merge commit is recorded`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      t.pr(11, await t.merge(`main`, `a`))
      expect(await t.pass()).toEqual(recorded(`patch`, 11))
    })
  )
})

Deno.test(`a used innermost PR moves to the next commit, never to the PR around it`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`outer`, `docs: d`)
      await t.branch(`inner`, `fix: c`, `src/c`, `outer`)
      t.pr(20, await t.merge(`outer`, `inner`))
      t.pr(21, await t.merge(`main`, `outer`))
      await release(sql, UI, `done`, 20)
      expect(await t.pass()).toEqual([WAITS])
    })
  )
})

Deno.test(`a source missing from the merged list waits, never recording the train`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      const [, train] = await t.train(`a`)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual([WAITS])
      expect(await t.queued()).toEqual([])
    })
  )
})

Deno.test(`a PR that only merged main after a commit landed is not its source`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`b`, `docs: b`)
      await t.branch(`a`, `fix: a`)
      await t.train(`a`)
      await t.merge(`b`, `main`)
      await t.on(`train/2`, `v1.4.2`)
      t.pr(12, await t.merge(`train/2`, `b`))
      await t.merge(`main`, `train/2`)
      expect(await t.pass()).toEqual([WAITS])
    })
  )
})

Deno.test(`a PR whose view names another merge commit is read once and not recorded`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.commit(`fix: again`, `src/a`)
      const [a, train] = await t.train(`a`)
      t.pr(11, a)
      t.trainPr(13, train)
      const view = t.gh.bumpViews.get(`${UI}#11`)!
      t.gh.bumpViews.set(`${UI}#11`, { ...view, mergeCommit: { oid: `9`.repeat(40) } })
      expect(await t.pass()).toEqual([WAITS])
      expect(t.calls.filter((call) => call.includes(`pr view 11 `)).length).toBe(1)
    })
  )
})

Deno.test(`an unreadable merged list is one line and the next repository still records`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.train(`a`)
      const libs = await gitRig(viaSh, t.home, `ts-libs`)
      await libs.git(`tag`, `v1.4.2`)
      const sha = await libs.commit(`fix: l (#2)`, `src/l`)
      await libs.push()
      await release(sql, LIBS, `done`)
      recipeOnMain(t.gh, LIBS, BATCHED)
      merged(t.gh, LIBS, 2, `0`)
      const view = t.gh.bumpViews.get(`${LIBS}#2`)!
      t.gh.bumpViews.set(`${LIBS}#2`, { ...view, mergeCommit: { oid: sha } })
      breakGh(t.gh, (args) => args.includes(`--state merged`) && args.includes(UI))
      const lines = await t.pass()
      expect(lines.length).toBe(2)
      expect(lines[0]).toContain(`batched release of ${UI} waits: `)
      expect(lines[0]).toContain(`HTTP 502`)
      expect(lines[1]).toBe(`release of ${LIBS}: recorded a patch batch for ${LIBS}#2`)
    })
  )
})

Deno.test(`stacked PRs wait when the first merge is unlisted instead of crediting the second`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.branch(`x`, `chore: ignored`, `infra/x`, `a`)
      await t.merge(`main`, `a`)
      t.pr(12, await t.merge(`main`, `x`))
      expect(await t.pass()).toEqual([WAITS])
      expect(await t.queued()).toEqual([])
    })
  )
})

Deno.test(`a releasable train merge commit on main waits when no other source PR exists`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `chore: a`)
      await t.on(`train/1`, `main`)
      await t.merge(`train/1`, `a`)
      await t.on(`main`)
      // Conflict resolution makes git keep the merge commit in `git log -- :/`.
      await t.git(`merge`, `-q`, `--no-ff`, `--no-commit`, `train/1`)
      const train = await t.commit(`fix: train (#13)\n\nBREAKING CHANGE: x`, `src/resolved`)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual([WAITS])
      expect(await t.queued()).toEqual([])
    })
  )
})

Deno.test(`a releasable train merge commit on main is skipped for an earlier source PR`, async () => {
  await withSchema((sql) =>
    trains(sql, async (t) => {
      await t.branch(`a`, `fix: a`)
      await t.on(`train/1`, `main`)
      const a = await t.merge(`train/1`, `a`)
      await t.on(`main`)
      await t.git(`merge`, `-q`, `--no-ff`, `--no-commit`, `train/1`)
      const train = await t.commit(`fix: train (#13)\n\nBREAKING CHANGE: x`, `src/resolved`)
      t.pr(11, a)
      t.trainPr(13, train)
      expect(await t.pass()).toEqual(recorded(`major`, 11))
    })
  )
})
