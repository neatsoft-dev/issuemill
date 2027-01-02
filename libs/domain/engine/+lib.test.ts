import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { type } from "arktype"
import {
  AccountName,
  AddProjectBody,
  AnswerBody,
  answerChoice,
  type BannerFacts,
  type BannerRun,
  categoryName,
  clip,
  doFirstCount,
  type EngineOverview,
  githubHref,
  issueUrl,
  lessonCategory,
  needsYou,
  needsYouCount,
  needsYouGroup,
  needsYouOrder,
  nowAlarmCount,
  nowNote,
  OTHER,
  prLink,
  projectLabel,
  ProjectName,
  projectNames,
  projectOf,
  projectOfSlug,
  reachedLimit,
  RepositoryName,
  stepRun,
  whenYouCanCount,
  WORKSPACE,
} from "./+lib.ts"

const NOW = `2026-11-12T10:00:00.000Z`
const HOUR = 60 * 60 * 1000
const ago = (hours: number) => new Date(Date.parse(NOW) - hours * HOUR).toISOString()

const quiet: BannerFacts = {
  now: NOW,
  paused: null,
  todayMicros: 10_000_000,
  limitsUsd: 300,
  held: [],
  runs: [],
  stalls: [],
  lastImport: ago(1),
}

const run = (over: Partial<BannerRun> = {}): BannerRun => ({
  id: `01900000-0000-7000-8000-000000000001`,
  issue: `acme/shop#12`,
  project: `shop`,
  status: `done`,
  startedAt: ago(2),
  costMicros: 5_000_000,
  ...over,
})

describe(`needsYou`, () => {
  it(`returns null when nothing needs the owner`, () => {
    expect(needsYou(quiet)).toBeNull()
  })

  it(`lists a paused lead as danger`, () => {
    expect(needsYou({ ...quiet, paused: `owner` })).toEqual({
      tone: `danger`,
      items: [{ kind: `paused`, reason: `owner` }],
    })
  })

  it(`raises nothing for today's spend over the group limits' sum: each group stops at its own`, () => {
    expect(needsYou({ ...quiet, todayMicros: 400_000_000 })).toBeNull()
    expect(needsYou({ ...quiet, todayMicros: 0, limitsUsd: 0 })).toBeNull()
  })

  it(`reaches a $300 limit after 3,000 calls of 10 cents, which summed float dollars miss`, () => {
    let micros = 0
    let dollars = 0
    for (let call = 0; call < 3_000; call++) {
      micros += 100_000
      dollars += 0.1
    }
    expect(micros).toBe(300_000_000)
    expect(reachedLimit(micros, 300)).toBe(true)
    expect(reachedLimit(micros - 1, 300)).toBe(false)
    // Why today's spend travels as integer micros: the old comparison of float
    // dollars with the limit saw 299.9999999999997 and stopped nothing.
    expect(dollars).toBeLessThan(300)
  })

  it(`lists a recent failed run and a run one micro over 100 dollars, not one at exactly 100`, () => {
    const failed = run({ status: `timeout` })
    const expensive = run({ costMicros: 100_000_001 })
    const atLimit = run({ costMicros: 100_000_000 })
    const banner = needsYou({ ...quiet, runs: [failed, expensive, atLimit] })
    expect(banner?.tone).toBe(`danger`)
    expect(banner?.items).toEqual([
      { kind: `run`, run: failed, failed: true, expensive: false },
      { kind: `run`, run: expensive, failed: false, expensive: true },
    ])
  })

  it(`keeps the cost alert for a failed job but never flags the failure as an issue`, () => {
    const job = run({ issue: null, status: `failed` })
    expect(needsYou({ ...quiet, runs: [job] })).toBeNull()
    const costly = { ...job, costMicros: 100_000_001 }
    expect(needsYou({ ...quiet, runs: [costly] })?.items).toEqual([
      { kind: `run`, run: costly, failed: false, expensive: true },
    ])
  })

  it(`ignores a failed run that started more than a day ago`, () => {
    expect(needsYou({ ...quiet, runs: [run({ status: `failed`, startedAt: ago(24.01) })] }))
      .toBeNull()
    expect(needsYou({ ...quiet, runs: [run({ status: `failed`, startedAt: ago(24) })] })?.items)
      .toHaveLength(1)
  })

  it(`counts only the stalls of the last day, as a warning`, () => {
    expect(needsYou({ ...quiet, stalls: [ago(1), ago(3), ago(30)] })).toEqual({
      tone: `warning`,
      items: [{ kind: `stalls`, count: 2 }],
    })
  })

  it(`calls an import stale when none exists or the newest is older than a day`, () => {
    expect(needsYou({ ...quiet, lastImport: null })?.items).toEqual([
      { kind: `stale-import`, lastImport: null },
    ])
    expect(needsYou({ ...quiet, lastImport: ago(25) })?.tone).toBe(`warning`)
  })

  it(`orders items paused, runs, stalls, import`, () => {
    const banner = needsYou({
      now: NOW,
      paused: `x`,
      todayMicros: 400_000_000,
      limitsUsd: 300,
      held: [],
      runs: [run({ status: `failed` })],
      stalls: [ago(1)],
      lastImport: null,
    })
    expect(banner?.items.map((item) => item.kind)).toEqual([
      `paused`,
      `run`,
      `stalls`,
      `stale-import`,
    ])
  })
})

describe(`projectOf`, () => {
  const root = `/srv/code`

  it(`takes the repository of the issue first`, () => {
    expect(projectOf(`acme/shop#12`, `/srv/code/seed`, root)).toBe(`shop`)
  })

  it(`takes the folder under the code root, and the repo of a worktree`, () => {
    expect(projectOf(null, `/srv/code/seed/apps`, root)).toBe(`seed`)
    expect(projectOf(null, `/srv/code/worktrees/mig/feat/x`, root)).toBe(`mig`)
    expect(projectOf(null, `/srv/code/seed`, `/srv/code/`)).toBe(`seed`)
  })

  it(`names the code root itself the workspace and anything outside it other`, () => {
    expect(projectOf(null, `/srv/code`, root)).toBe(WORKSPACE)
    expect(projectOf(`not an issue`, `/tmp/x`, root)).toBe(OTHER)
  })

  it(`reads a folder of another code root, or one whose name only starts like it, as other`, () => {
    expect(projectOf(null, `/home/u/sync/code/seed`, root)).toBe(OTHER)
    expect(projectOf(null, `/srv/codex/seed`, root)).toBe(OTHER)
    expect(projectOf(null, `/srv/code/seed`, ``)).toBe(OTHER)
  })

  it(`labels the workspace and other for the screen`, () => {
    expect(projectLabel(WORKSPACE)).toBe(`Other sessions`)
    expect(projectLabel(OTHER)).toBe(`Outside the code folder`)
    expect(projectLabel(`seed`)).toBe(`seed`)
  })
})

describe(`projectOfSlug`, () => {
  const known = [`ringmaster`, `ringmaster-next`, `dot.files`]
  const root = `/home/u/my_code`

  it(`takes the longest known name the slug's rest starts with, so a dash in a name stays`, () => {
    expect(projectOfSlug(`-home-u-my-code-ringmaster-next-apps`, known, root))
      .toBe(`ringmaster-next`)
    expect(projectOfSlug(`-home-u-my-code-ringmaster-src`, known, root)).toBe(`ringmaster`)
    expect(projectOfSlug(`-home-u-my-code-worktrees-ringmaster-next-feat-x`, known, root))
      .toBe(`ringmaster-next`)
  })

  it(`matches a known name with a dot by its dashed slug`, () => {
    expect(projectOfSlug(`-home-u-my-code-dot-files`, known, root)).toBe(`dot.files`)
  })

  it(`falls back to the rest up to its first dash when no known name fits`, () => {
    expect(projectOfSlug(`-home-u-my-code-seed-apps-spa`, known, root)).toBe(`seed`)
  })

  it(`names the code root itself the workspace, and no slug or one outside it other`, () => {
    expect(projectOfSlug(`-home-u-my-code`, known, root)).toBe(WORKSPACE)
    expect(projectOfSlug(`-home-u-sync-code-seed`, known, root)).toBe(OTHER)
    expect(projectOfSlug(`-home-u-my-codex-seed`, known, root)).toBe(OTHER)
    expect(projectOfSlug(`-tmp-x`, known, root)).toBe(OTHER)
    expect(projectOfSlug(null, known, root)).toBe(OTHER)
  })
})

describe(`projectNames`, () => {
  it(`lists projects with runs by run count, then the rest by name, without workspace or other`, () => {
    const runs = [
      { issue: `acme/seed#1`, cwd: `/x` },
      { issue: null, cwd: `/srv/code/shop` },
      { issue: null, cwd: `/srv/code/shop` },
      { issue: null, cwd: `/srv/code` },
      { issue: null, cwd: `/tmp` },
    ]
    expect(projectNames(runs, [`acme/mig#2`, `acme/seed#3`], [`zond`, `caldav`], `/srv/code`))
      .toEqual([`shop`, `seed`, `caldav`, `mig`, `zond`])
  })
})

describe(`ProjectName`, () => {
  it(`accepts the characters of a repository name up to 100 of them`, () => {
    for (const name of [`seed`, `ringmaster-next`, `dot.files`, `my_repo`, `a`.repeat(100)]) {
      expect(ProjectName(name)).toBe(name)
    }
  })

  it(`refuses an empty or longer name, a slash, a space, a quote and a non-ASCII letter`, () => {
    for (const name of [``, `a`.repeat(101), `../seed`, `seed x`, `seed'`, `séed`]) {
      expect(typeof ProjectName(name), name).not.toBe(`string`)
    }
  })
})

describe(`RepositoryName`, () => {
  it(`accepts a repository name of 1 to 100 characters that starts with a letter, digit or _`, () => {
    for (const name of [`shop`, `antonshubin.com`, `ts-libs`, `_x`, `9`, `a`.repeat(100)]) {
      expect(RepositoryName(name), name).toBe(name)
    }
  })

  it(`refuses ., .., a leading dot or dash, a slash, a space, a longer name and non-ASCII`, () => {
    const refused = [
      ``,
      `.`,
      `..`,
      `.git`,
      `-rf`,
      `--help`,
      `a/b`,
      `../shop`,
      `fin ancy`,
      `fin\nancy`,
      `a`.repeat(101),
      `séed`,
    ]
    for (const name of refused) {
      expect(typeof RepositoryName(name), JSON.stringify(name)).not.toBe(`string`)
    }
  })

  it(`every name it accepts is a ProjectName, so the project's page opens`, () => {
    for (const name of [`shop`, `_x`, `a`.repeat(100), `a.b-c_d`]) {
      expect(ProjectName(RepositoryName(name) as string)).toBe(name)
    }
  })

  it(`the add body takes the name and an account, nothing else`, () => {
    expect(AddProjectBody({ name: `seed`, account: `neatsoft` }))
      .toEqual({ name: `seed`, account: `neatsoft` })
    expect(AddProjectBody({ name: `seed` })).toBeInstanceOf(type.errors)
    expect(AddProjectBody({ name: `seed`, account: `x`, repo: `x` })).toBeInstanceOf(type.errors)
    expect(AddProjectBody({ name: `..`, account: `x` })).toBeInstanceOf(type.errors)
    expect(AddProjectBody(null)).toBeInstanceOf(type.errors)
  })

  it(`an account name is a lowercase profile that cannot leave its folder`, () => {
    for (const name of [`personal`, `neatsoft`, `client-a`, `0`, `a`.repeat(40)]) {
      expect(AccountName(name)).toBe(name)
    }
    for (const name of [``, `-x`, `../x`, `Neat`, `a b`, `a/b`, `a.b`, `a`.repeat(41)]) {
      expect(AccountName(name)).toBeInstanceOf(type.errors)
    }
  })
})

describe(`links`, () => {
  it(`builds an issue address only from owner/repo#n`, () => {
    expect(issueUrl(`spy4x/seed#7`)).toBe(`https://github.com/spy4x/seed/issues/7`)
    expect(issueUrl(`seed#7`)).toBeNull()
  })

  it(`links only https://github.com addresses`, () => {
    expect(githubHref(`https://github.com/spy4x/seed/pull/1`)).toBe(
      `https://github.com/spy4x/seed/pull/1`,
    )
    for (
      const url of [
        null,
        ``,
        `javascript:alert(1)`,
        `https://github.com.evil.test/x`,
        `http://github.com/x`,
        `https://evil.test/https://github.com/`,
      ]
    ) {
      expect(githubHref(url)).toBeNull()
    }
  })

  it(`labels a GitHub pull request of any owner as repo#n, and nothing else`, () => {
    expect(prLink(`https://github.com/acme/seed/pull/9`)).toEqual({
      href: `https://github.com/acme/seed/pull/9`,
      label: `seed#9`,
    })
    expect(prLink(`https://github.com/other/shop/pull/3`)?.label).toBe(`shop#3`)
    expect(prLink(`https://github.com/acme/seed/issues/9`)).toBeNull()
    expect(prLink(`https://evil.test/acme/seed/pull/9`)).toBeNull()
  })
})

describe(`across projects`, () => {
  it(`reads CI wait, ci_wait and ci-wait as one category named "CI wait"`, () => {
    const categories = [`CI wait`, ` ci_wait `, `ci-wait`, `CI  _wait`].map(lessonCategory)
    expect(new Set(categories)).toEqual(new Set([`ci-wait`]))
    expect(categoryName(`ci-wait`)).toBe(`CI wait`)
  })

  it(`names any other category by its words, capitalised`, () => {
    expect(categoryName(lessonCategory(`Review_round`))).toBe(`Review round`)
    // Only the table's own names: `constructor` is a kind like any other.
    expect(categoryName(`constructor`)).toBe(`Constructor`)
  })

  it(`clips text past its limit with an ellipsis, and leaves shorter text alone`, () => {
    expect(clip(`abcdef`, 4)).toBe(`abc…`)
    expect(clip(`abcd`, 4)).toBe(`abcd`)
  })

  it(`names a step's run by its issue, the end of its id, or as the session's own`, () => {
    expect(stepRun(`01900000-0000-7000-8000-000000000310`, `spy4x/seed#301`)).toBe(`run #301`)
    expect(stepRun(`01900000-0000-7000-8000-000000000310`, null)).toBe(`run 000310`)
    expect(stepRun(`01900000-0000-7000-8000-000000000310`, `not an issue`)).toBe(`run 000310`)
    expect(stepRun(null, null)).toBe(`own session`)
  })
})

describe(`nowNote`, () => {
  it(`puts a note on one line and cuts it to 200 characters with an ellipsis`, () => {
    expect(nowNote(`  running\n\ttests  now `)).toBe(`running tests now`)
    const long = nowNote(`x`.repeat(250))
    expect([long?.length, long?.endsWith(`…`)]).toEqual([200, true])
    expect(nowNote(`y`.repeat(200))).toBe(`y`.repeat(200))
  })

  it(`is null for no note and for one with only whitespace`, () => {
    expect(nowNote(null)).toBeNull()
    expect(nowNote(` \n `)).toBeNull()
  })
})

const ASK_ID = `01a1cc62-8ac8-75b4-ba95-0229c4530ff2`

describe(`AnswerBody`, () => {
  it(`takes an ask's id with an option, a note or both, trimming the note and folding CRLF`, () => {
    expect(AnswerBody({ askId: ASK_ID, option: 0 })).toEqual({ askId: ASK_ID, option: 0 })
    expect(AnswerBody({ askId: ASK_ID, option: 99, note: ` a\r\nb ` })).toEqual({
      askId: ASK_ID,
      option: 99,
      note: `a\nb`,
    })
    expect(AnswerBody({ askId: ASK_ID })).toEqual({ askId: ASK_ID })
  })

  it(`reads a blank note as none and counts the 2000 characters after trimming`, () => {
    expect(AnswerBody({ askId: ASK_ID, note: ` \r\n ` })).toEqual({ askId: ASK_ID, note: null })
    const full = `x`.repeat(2000)
    expect(AnswerBody({ askId: ASK_ID, note: ` ${full}\n` })).toEqual({ askId: ASK_ID, note: full })
    expect(AnswerBody({ askId: ASK_ID, note: `${full}x` })).toBeInstanceOf(type.errors)
  })

  it(`takes the option's label as the page showed it, up to 200 characters`, () => {
    const label = `x`.repeat(200)
    expect(AnswerBody({ askId: ASK_ID, option: 1, optionLabel: label }))
      .toEqual({ askId: ASK_ID, option: 1, optionLabel: label })
    for (
      const body of [
        { askId: ASK_ID, option: 1, optionLabel: `${label}x` },
        { askId: ASK_ID, option: 1, optionLabel: 7 },
        { issue: `spy4x/seed#12`, since: `2026-11-12T10:00:00Z`, optionLabel: `A. Yes` },
      ]
    ) {
      expect(AnswerBody(body), JSON.stringify(body)).toBeInstanceOf(type.errors)
    }
  })

  it(`takes a blocked item's issue and since, written back as toISOString does`, () => {
    expect(AnswerBody({ issue: `spy4x/seed#12`, since: `2026-11-12T10:00:00Z`, note: `ok` }))
      .toEqual({ issue: `spy4x/seed#12`, since: `2026-11-12T10:00:00.000Z`, note: `ok` })
  })

  it(`refuses anything else: no address, two addresses, a bad option, an option on a blocked item, a bad issue or time, another key`, () => {
    for (
      const body of [
        null,
        {},
        { askId: `not-a-uuid` },
        { askId: ASK_ID, option: -1 },
        { askId: ASK_ID, option: 100 },
        { askId: ASK_ID, option: 1.5 },
        { askId: ASK_ID, option: `1` },
        { askId: ASK_ID, note: 7 },
        { askId: ASK_ID, extra: true },
        { askId: ASK_ID, issue: `spy4x/seed#12`, since: `2026-11-12T10:00:00Z` },
        { issue: `spy4x/seed#12`, since: `2026-11-12T10:00:00Z`, option: 0 },
        { issue: `spy4x/seed#12` },
        { issue: `spy4x/seed#12`, since: `yesterday` },
        { issue: `seed#12`, since: `2026-11-12T10:00:00Z` },
        { issue: `spy4x/seed#12'; DROP TABLE x`, since: `2026-11-12T10:00:00Z` },
      ]
    ) {
      expect(AnswerBody(body), JSON.stringify(body)).toBeInstanceOf(type.errors)
    }
  })
})

describe(`answerChoice`, () => {
  const options = [`Ship today`, `Wait a week`]

  it(`stores a decision's option with its label, and a note with it or alone`, () => {
    expect(answerChoice(`decision`, options, 1, null)).toEqual({
      kind: `answer`,
      optionIndex: 1,
      optionLabel: `Wait a week`,
      note: null,
    })
    expect(answerChoice(`decision`, options, 1, `Later`)).toEqual({
      kind: `answer`,
      optionIndex: 1,
      optionLabel: `Wait a week`,
      note: `Later`,
    })
    expect(answerChoice(`decision`, options, undefined, `Neither`)).toEqual({
      kind: `answer`,
      optionIndex: null,
      optionLabel: null,
      note: `Neither`,
    })
  })

  it(`calls a decision with neither an option nor a note empty, and an index past its options invalid`, () => {
    expect(answerChoice(`decision`, options, undefined, null)).toBe(`empty`)
    expect(answerChoice(`decision`, options, 2, `note`)).toBe(`option_invalid`)
  })

  it(`stores a GitHub question's option and note together`, () => {
    expect(answerChoice(`question`, options, 0, `Today`)).toEqual({
      kind: `answer`,
      optionIndex: 0,
      optionLabel: `Ship today`,
      note: `Today`,
    })
    expect(answerChoice(`question`, options, 2, `Today`)).toBe(`option_invalid`)
    expect(answerChoice(`question`, [], 0, null)).toBe(`option_invalid`)
  })

  for (const choices of [[], options]) {
    it(`stores a typed reply to a question with ${choices.length} options as an answer`, () => {
      expect(answerChoice(`question`, choices, undefined, `Use Postgres`)).toEqual({
        kind: `answer`,
        optionIndex: null,
        optionLabel: null,
        note: `Use Postgres`,
      })
    })

    it(`marks a question with ${choices.length} options done without a choice or note`, () => {
      expect(answerChoice(`question`, choices, undefined, null)).toEqual({
        kind: `done`,
        optionIndex: null,
        optionLabel: null,
        note: null,
      })
    })
  }

  it(`marks every other row done, note optional, and refuses any option there`, () => {
    for (const kind of [`action`, `injection`, `outside`, `info`, `blocked`]) {
      for (const note of [null, `Done`]) {
        expect(answerChoice(kind, [], undefined, note)).toEqual({
          kind: `done`,
          optionIndex: null,
          optionLabel: null,
          note,
        })
        expect(answerChoice(kind, options, 0, note)).toBe(`option_invalid`)
      }
    }
  })

  it(`stores a question's option whose label still matches the one the page showed`, () => {
    expect(answerChoice(`question`, options, 1, null, `Wait a week`)).toEqual({
      kind: `answer`,
      optionIndex: 1,
      optionLabel: `Wait a week`,
      note: null,
    })
  })

  it(`refuses a question's option when the options were reordered since the page loaded`, () => {
    expect(answerChoice(`question`, [`Wait a week`, `Ship today`], 1, `Go`, `Wait a week`))
      .toBe(`option_invalid`)
  })

  it(`stores a question's option without a label as before, for a tab opened earlier`, () => {
    expect(answerChoice(`question`, options, 1, null, undefined)).toEqual({
      kind: `answer`,
      optionIndex: 1,
      optionLabel: `Wait a week`,
      note: null,
    })
  })

  it(`stores a decision's option whose label still matches`, () => {
    expect(answerChoice(`decision`, options, 0, null, `Ship today`)).toEqual({
      kind: `answer`,
      optionIndex: 0,
      optionLabel: `Ship today`,
      note: null,
    })
  })

  it(`refuses a decision's option whose label changed since the page loaded`, () => {
    expect(answerChoice(`decision`, options, 0, `Go`, `Ship tomorrow`)).toBe(`option_invalid`)
  })

  it(`refuses a label sent without an option, on every kind of row`, () => {
    for (const kind of [`decision`, `question`, `action`, `blocked`]) {
      expect(answerChoice(kind, options, undefined, `note`, `Ship today`), kind)
        .toBe(`option_invalid`)
    }
  })

  it(`still calls a decision with no option, no label and no note empty`, () => {
    expect(answerChoice(`decision`, options, undefined, null, undefined)).toBe(`empty`)
  })
})

describe(`needsYouCount`, () => {
  it(`counts only the rows with no answer`, () => {
    const answer = { id: ASK_ID, kind: `done`, option: null, note: null, at: NOW } as const
    const overview = {
      banner: { held: [] },
      waiting: { rows: [{ answer: null }, { answer }, { answer: null }] },
    } as unknown as EngineOverview
    expect(needsYouCount(overview)).toBe(2)
    expect(needsYouCount(null)).toBe(0)
  })

  it(`adds one for each held group, and none for a device's copy saved without them`, () => {
    const group = { id: ASK_ID, name: `NeatSoft`, limitUsd: 200, todayMicros: 200_000_000 }
    const overview = (banner: object) =>
      ({ banner, waiting: { rows: [{ answer: null }] } }) as unknown as EngineOverview
    expect(needsYouCount(overview({ held: [group, { ...group, name: `Personal` }] }))).toBe(3)
    expect(needsYouCount(overview({}))).toBe(1)
  })
})

describe(`needsYouGroup, counts, nowAlarmCount, needsYouOrder`, () => {
  const answer = { id: ASK_ID, kind: `done`, option: null, note: null, at: NOW } as const

  it(`classifies do-first kinds and everything else as when-you-can`, () => {
    for (
      const kind of [
        `decision`,
        `question`,
        `blocked`,
        `gate-failed`,
        `no-green-check`,
        `injection`,
      ]
    ) {
      expect(needsYouGroup({ kind }), kind).toBe(`do-first`)
    }
    for (const kind of [`action`, `manual`, `outside`, `info`, `other`]) {
      expect(needsYouGroup({ kind }), kind).toBe(`when-you-can`)
    }
  })

  it(`counts only unanswered rows in each group`, () => {
    const rows = [
      { kind: `decision`, answer: null },
      { kind: `question`, answer },
      { kind: `blocked`, answer: null },
      { kind: `action`, answer: null },
      { kind: `info`, answer },
      { kind: `manual`, answer: null },
    ]
    expect(doFirstCount(rows)).toBe(2)
    expect(whenYouCanCount(rows)).toBe(2)
  })

  it(`nowAlarmCount counts held groups and sign-ins only, ignoring waiting rows`, () => {
    const group = { id: ASK_ID, name: `NeatSoft`, limitUsd: 200, todayMicros: 200_000_000 }
    const overview = {
      banner: { held: [group] },
      signIns: [{ id: `s1`, account: `a`, name: `n` }, { id: `s2`, account: `b`, name: `m` }],
      waiting: { rows: [{ answer: null }, { answer: null }] },
    } as unknown as EngineOverview
    expect(nowAlarmCount(overview)).toBe(3)
    expect(nowAlarmCount(null)).toBe(0)
    expect(
      nowAlarmCount(
        { banner: {}, waiting: { rows: [{ answer: null }] } } as unknown as EngineOverview,
      ),
    ).toBe(0)
  })

  it(`splits rows into doFirst and whenYouCan ordered oldest first`, () => {
    const rows = [
      { kind: `action`, since: `2026-11-12T09:00:00.000Z`, id: `a-new` },
      { kind: `decision`, since: `2026-11-12T08:00:00.000Z`, id: `d-new` },
      { kind: `info`, since: `2026-11-12T05:00:00.000Z`, id: `a-old` },
      { kind: `blocked`, since: `2026-11-12T06:00:00.000Z`, id: `d-old` },
    ]
    const ordered = needsYouOrder(rows)
    expect(ordered.doFirst.map((r) => r.id)).toEqual([`d-old`, `d-new`])
    expect(ordered.whenYouCan.map((r) => r.id)).toEqual([`a-old`, `a-new`])
  })
})
