import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import {
  COMMENTS_MAX,
  GATE_MARKER,
  GATE_PASSED,
  JSR_REF,
  neededPipelines,
  needsFirst,
  NOT_BEFORE_REF,
  PIPELINES_REF,
  pipelinesEntry,
  projectOf,
  refsIn,
  replacedBy,
  startDateArrived,
  startDateHold,
  startDateReason,
  stepOf,
  TEXT_MAX,
  textBlockers,
  waitRefs,
} from "./refs.ts"

const OWN = `acme/shop#3`

Deno.test(`a sample wait accepts one bounded entry and never displaces issue or JSR waits`, () => {
  const sample = `sample acme/shop 600 after 8676`
  const version = `jsr:@acme/ui@1.0.0`
  for (const ref of [sample, `sample acme/shop 1 after 0`]) {
    expect(waitRefs([ref], OWN)).toEqual([ref])
  }
  for (
    const bad of [
      null,
      1,
      {},
      [sample],
      `${sample} later`,
      ` ${sample}`,
      `sample ../shop 2 after 1`,
      `sample acme/. 2 after 1`,
      `sample acme/%2e%2e 2 after 1`,
      `sample acme/shop/x 2 after 1`,
      `sample acme/${`x`.repeat(240)} 2 after 1`,
      `pipelines acme/shop push 1 after 2`,
      ...[`0`, `01`, `601`, `1.5`, `-1`].map((n) => `sample acme/shop ${n} after 1`),
      ...[`-1`, `01`, `1.5`, `1000000000`].map((n) => `sample acme/shop 1 after ${n}`),
    ]
  ) expect(waitRefs([bad], OWN)).toEqual([])
  expect(waitRefs([sample, `#2`, version], OWN)).toEqual([`acme/shop#2`, version])
  expect(waitRefs([sample, sample], OWN)).toEqual([])
})
const owner = (body: string) => ({ author: { login: `acme` }, body })

Deno.test(`every comment the gate accepts holds the marker's start that read runs may not post`, () => {
  // The pattern begins with the start's literal text, so no match can lack it: no alternative, no
  // flag that would ignore case, and nothing before it.
  expect(GATE_PASSED.source.startsWith(GATE_MARKER)).toBe(true)
  expect(GATE_PASSED.source).not.toContain(`|`)
  expect(GATE_PASSED.flags).toBe(``)
  const accepted = `<!-- agent -->\n<!-- gate-passed ${`a1`.repeat(20)} -->`
  expect(GATE_PASSED.test(accepted)).toBe(true)
  expect(accepted).toContain(GATE_MARKER)
})

Deno.test(`a start date arrives at 00:00 UTC on its own day`, () => {
  const ref = `not before 2026-11-23`
  expect(startDateArrived(ref, new Date(`2026-11-22T23:59:59.999Z`))).toBe(false)
  expect(startDateArrived(ref, new Date(`2026-11-23T00:00:00.000Z`))).toBe(true)
})

Deno.test(`a start date that passed has arrived`, () => {
  expect(startDateArrived(`not before 2026-11-23`, new Date(`2026-12-01T12:00:00.000Z`))).toBe(true)
})

Deno.test(`only a well-formed start date entry can arrive`, () => {
  const now = new Date(`2026-11-23T12:00:00.000Z`)
  for (const ref of [`acme/seed#1`, `not before 2026-11`, `not before 2026-11-23 or later`]) {
    expect(startDateArrived(ref, now)).toBe(false)
  }
})

Deno.test(`a start date's reason names the date in the old engine's words`, () => {
  expect(startDateReason(`not before 2026-11-23`)).toBe(`its start date 2026-11-23 arrived`)
})

Deno.test(`a JSR ref names one exact version of one package`, () => {
  expect(JSR_REF.exec(`jsr:@acme/platform@1.2.3-rc.1`)?.slice(1)).toEqual([
    `acme`,
    `platform`,
    `1.2.3-rc.1`,
  ])
  for (
    const ref of [
      `jsr:@spy4x/platform@^1.2.3`,
      `jsr:@spy4x/platform@1.2`,
      `jsr:@spy4x/platform@01.2.3`,
      `jsr:@spy4x/platform@1.2.3+build`,
      `jsr:@Spy4x/platform@1.2.3`,
      `npm:@spy4x/platform@1.2.3`,
      `acme/platform#1`,
    ]
  ) {
    expect(JSR_REF.test(ref)).toBe(false)
  }
})

Deno.test(`a project is its issue's repository name`, () => {
  expect(projectOf(`acme/seed#3`)).toBe(`seed`)
})

Deno.test(`refsIn reads URLs, owner/repo#n, repo#n and bare #n`, () => {
  expect(refsIn(`https://github.com/acme/seed/issues/6 a/b#1 seed#2 #4 x/y/z#5 /q#6`, OWN))
    .toEqual([
      `acme/seed#6`,
      `a/b#1`,
      `acme/seed#2`,
      `acme/shop#4`,
      `y/z#5`,
      `acme/q#6`,
    ])
})

Deno.test(`refsIn never reads the previous reference as a prefix`, () => {
  expect(refsIn(`#1#2`, OWN)).toEqual([`acme/shop#1`, `acme/shop#2`])
})

Deno.test(`needsFirst reads the refs of the "Needs first" paragraph only`, () => {
  const body = [
    `Intro names #7.`,
    ``,
    `**Needs first:** https://github.com/acme/seed/issues/696, acme/ts-libs#819, #97,`,
    `#5 and #5 again, and #3 itself.`,
    ``,
    `## Done when`,
    ``,
    `- [ ] after #8`,
  ].join(`\n`)
  expect(needsFirst(body, OWN)).toEqual([
    `acme/seed#696`,
    `acme/ts-libs#819`,
    `acme/shop#97`,
    `acme/shop#5`,
  ])
  expect(needsFirst(`No prerequisites.`, OWN)).toEqual([])
  expect(needsFirst(`It needs first a design pass, see #40.`, OWN)).toEqual([])
})

Deno.test(`textBlockers reads each blocker wording, in any case, bold, listed or as a heading`, () => {
  const body = [
    `**Blocked by acme/preact-components#878**`,
    `Depends on: #96`,
    `- builds on #102 and https://github.com/acme/seed/issues/7`,
    `1. Waits on acme/ts-libs#5`,
    `## Blocked by #11`,
    `> __Depends on__ #12`,
  ].join(`\n`)
  expect(textBlockers(body, [], OWN)).toEqual([
    `acme/preact-components#878`,
    `acme/shop#96`,
    `acme/shop#102`,
    `acme/seed#7`,
    `acme/ts-libs#5`,
    `acme/shop#11`,
    `acme/shop#12`,
  ])
})

Deno.test(`textBlockers ignores the wordings inside a sentence and the issue itself`, () => {
  const body = `This was blocked by #4 once.\nIt depends on nothing.\nBlocked by #3.`
  expect(textBlockers(body, [], OWN)).toEqual([])
})

Deno.test(`textBlockers takes the refs the object starts with, not those after its sentence`, () => {
  const body = `Depends on #12. Also see #13 for context and PR #14.\nBlocked by #15; see #16`
  expect(textBlockers(body, [], OWN)).toEqual([`acme/shop#12`, `acme/shop#15`])
})

Deno.test(`textBlockers ignores a ref in parentheses`, () => {
  expect(textBlockers(`Blocked by: nothing now (was #12)`, [], OWN)).toEqual([])
  expect(textBlockers(`Blocked by #11 (and #12)`, [], OWN)).toEqual([`acme/shop#11`])
})

Deno.test(`textBlockers reads "Blocked on", "Waiting on" and "Needs" before a ref`, () => {
  const body =
    `Blocked on #12\nWaiting on #13\nNeeds: #14\nNeeds a design, see #15\nNeeds first a design #16`
  expect(textBlockers(body, [], OWN)).toEqual([
    `acme/shop#12`,
    `acme/shop#13`,
    `acme/shop#14`,
  ])
})

Deno.test(`textBlockers resolves a bare repo#n to the issue's owner`, () => {
  expect(textBlockers(`Needs seed#96`, [], OWN)).toEqual([`acme/seed#96`])
})

Deno.test(`textBlockers reads an unchecked task box and skips a checked one`, () => {
  const body =
    `- [ ] Blocked by #12\n* [ ] Depends on #13\n- [x] Blocked by #14\n- [X] Waits on #15`
  expect(textBlockers(body, [], OWN)).toEqual([`acme/shop#12`, `acme/shop#13`])
})

Deno.test(`textBlockers skips fenced code in the body and the comments`, () => {
  const body = [
    `\`\`\`md`,
    `Blocked by #12`,
    `\`\`\``,
    `**Needs first:** #13`,
    `~~~`,
    `#14`,
    `~~~`,
    `Depends on #15`,
  ].join(`\n`)
  const comments = [owner(`~~~~\nWaits on #16\n~~~\nBuilds on #17\n~~~~\nWaits on #18`)]
  expect(textBlockers(body, comments, OWN)).toEqual([
    `acme/shop#13`,
    `acme/shop#15`,
    `acme/shop#18`,
  ])
})

Deno.test(`textBlockers reads the owner's comments, marker or not, and nobody else's`, () => {
  const comments = [
    owner(`<!-- agent -->\nWaits on #20`),
    owner(`Depends on #21`),
    { author: { login: `stranger` }, body: `Blocked by #22` },
    { author: null, body: `Blocked by #23` },
  ]
  expect(textBlockers(`**Needs first:** #19`, comments, OWN)).toEqual([
    `acme/shop#19`,
    `acme/shop#20`,
    `acme/shop#21`,
  ])
})

Deno.test(`textBlockers reads no further than the text cap and the newest owner comments`, () => {
  const late = `${`x`.repeat(TEXT_MAX)}\nBlocked by #40`
  const comments = [owner(`Blocked by #41`), ...Array(COMMENTS_MAX).fill(owner(`Hello`))]
  expect(textBlockers(late, comments, OWN)).toEqual([])
})

Deno.test(`textBlockers reads names with _, "and" or "or" in them after any separator`, () => {
  const body = `__Blocked by__ my_repo#4, or_x/a_b#5 and_more#6 or #7 & _lead#8`
  expect(textBlockers(body, [], OWN)).toEqual([
    `acme/my_repo#4`,
    `or_x/a_b#5`,
    `acme/and_more#6`,
    `acme/shop#7`,
    `acme/_lead#8`,
  ])
})

Deno.test(`the worst text an issue can hold is read in under two seconds`, () => {
  // A long word before a ref, a line of spaces and lines of `_` before a lone `#` were the slow
  // inputs: 14 s, no end, and 18.4 s.
  const word = `Needs first: ${`a`.repeat(TEXT_MAX - 17)} #1`
  const spaces = ` `.repeat(TEXT_MAX)
  const refs = `#1`.repeat(TEXT_MAX / 2)
  const underscores = Array(65).fill(`Needs ${`_`.repeat(989)}#`).join(`\n`)
  for (const [body, comments] of [[word, [spaces, refs]], [underscores, [underscores]]]) {
    const started = performance.now()
    textBlockers(
      body as string,
      Array.from({ length: COMMENTS_MAX }, (_, i) => owner(comments[i % comments.length])),
      OWN,
    )
    expect(performance.now() - started).toBeLessThan(2_000)
  }
})

const SEED_LINE = `Needs pipelines: 20 green pull_request_metadata in acme/seed after 2231`
const SEED_ENTRY = `pipelines acme/seed pull_request_metadata 20 after 2231`

Deno.test(`a "Needs pipelines" line becomes its pipelines entry`, () => {
  expect(neededPipelines(`Some text.\n\n${SEED_LINE}\n`)).toEqual([SEED_ENTRY])
  expect(PIPELINES_REF.test(SEED_ENTRY)).toBe(true)
  expect(pipelinesEntry(`acme/seed`, `pull_request_metadata`, 20, 2231)).toBe(SEED_ENTRY)
})

Deno.test(`a "Needs pipelines" line counts in a list, in bold and after a quote`, () => {
  for (
    const body of [
      `- **Needs pipelines:** 20 green pull_request_metadata in acme/seed after 2231`,
      `1. __Needs pipelines__: 20 green pull_request_metadata in acme/seed after 2231 (the cron)`,
      `> ${SEED_LINE}`,
      `needs PIPELINES: 20 GREEN pull_request_metadata IN acme/seed AFTER 2231.`,
    ]
  ) {
    expect(neededPipelines(body)).toEqual([SEED_ENTRY])
  }
})

Deno.test(`a "Needs pipelines" line in fenced code, a sentence or inline code sets nothing`, () => {
  for (
    const body of [
      "```\n" + SEED_LINE + "\n```",
      "~~~md\n" + SEED_LINE,
      `We once wrote ${SEED_LINE}`,
      "`" + SEED_LINE + "`",
    ]
  ) {
    expect(neededPipelines(body)).toEqual([])
  }
})

Deno.test(`a "Needs pipelines" event that is not lowercase sets nothing`, () => {
  expect(neededPipelines(`Needs pipelines: 20 green Pull_Request in acme/seed after 2231`))
    .toEqual([])
})

Deno.test(`a "Needs pipelines" count outside 1 to 200, or with a leading zero, sets nothing`, () => {
  for (const count of [`0`, `201`, `020`, `1000`]) {
    expect(neededPipelines(`Needs pipelines: ${count} green push in acme/seed after 2231`))
      .toEqual([])
  }
  expect(neededPipelines(`Needs pipelines: 1 green push in a/b after 1`)).toEqual([
    `pipelines a/b push 1 after 1`,
  ])
  expect(neededPipelines(`Needs pipelines: 200 green push in a/b after 1`)).toEqual([
    `pipelines a/b push 200 after 1`,
  ])
})

Deno.test(`a "Needs pipelines" repository named . or .. sets nothing`, () => {
  for (const repo of [`../x`, `./x`, `a/..`, `a/.`]) {
    expect(neededPipelines(`Needs pipelines: 1 green push in ${repo} after 1`)).toEqual([])
  }
  expect(neededPipelines(`Needs pipelines: 1 green push in a.b/c..d after 1`)).toEqual([
    `pipelines a.b/c..d push 1 after 1`,
  ])
})

Deno.test(`a "Needs pipelines" baseline glued to more of a word sets nothing`, () => {
  for (const after of [`2231abc`, `2231.5`, `2231-x`, `1234567890`]) {
    expect(neededPipelines(`Needs pipelines: 1 green push in a/b after ${after}`)).toEqual([])
  }
})

Deno.test(`two identical "Needs pipelines" lines make one entry`, () => {
  expect(neededPipelines(`${SEED_LINE}\n${SEED_LINE}\n- ${SEED_LINE}`)).toEqual([SEED_ENTRY])
})

Deno.test(`a "Needs pipelines" line past the longest text read sets nothing`, () => {
  expect(neededPipelines(`${` `.repeat(TEXT_MAX)}\n${SEED_LINE}`)).toEqual([])
})

Deno.test(`the worst "Needs pipelines" body is read in under two seconds`, () => {
  const phrase = `Needs pipelines: 1 green a in `
  const bodies = [
    phrase.repeat(Math.ceil(TEXT_MAX / phrase.length)),
    `${phrase}\n`.repeat(Math.ceil(TEXT_MAX / phrase.length)),
    `${phrase}${`a`.repeat(TEXT_MAX)}`,
    `${phrase}a/${`a`.repeat(TEXT_MAX)}`,
    `> `.repeat(TEXT_MAX / 2),
  ]
  for (const body of bodies) {
    const started = performance.now()
    expect(neededPipelines(body)).toEqual([])
    expect(performance.now() - started).toBeLessThan(2_000)
  }
})

Deno.test(`"Needs first:" counts at a line or sentence start, not inside a sentence`, () => {
  for (
    const body of [
      `Needs first: #40`,
      `> - **Needs first:** #40`,
      `Plan below. Needs first: #40`,
      `Ready? needs first: #40`,
    ]
  ) {
    expect(needsFirst(body, OWN)).toEqual([`acme/shop#40`])
  }
  for (
    const body of [
      `A line that says needs first: #40 names nothing.`,
      `Write "Needs first: #40" in the body.`,
      `See \`Needs first: #40\`.`,
    ]
  ) {
    expect(needsFirst(body, OWN)).toEqual([])
  }
})

Deno.test(`the worst "Needs first" body is searched in under two seconds`, () => {
  const bodies = [
    `. `.repeat(TEXT_MAX / 2),
    `.${` `.repeat(TEXT_MAX)}`,
    `${` `.repeat(TEXT_MAX)}-`,
    `> - `.repeat(TEXT_MAX / 4),
    `Needs first`.repeat(TEXT_MAX / 11),
  ]
  for (const body of bodies) {
    const started = performance.now()
    expect(needsFirst(body, OWN)).toEqual([])
    expect(performance.now() - started).toBeLessThan(2_000)
  }
})

/** 2026-11-12 in UTC: {@link startDateHold} holds an issue whose date is later. */
const TODAY = new Date(`2026-11-12T23:59:59.999Z`)

Deno.test(`a future "Not before:" line holds the issue with an entry naming its date`, () => {
  for (
    const body of [
      `Not before: 2026-11-13`,
      `Plan.\n\n> - **Not before:** 2026-11-13, after the launch`,
      `1. not before: 2026-11-13`,
    ]
  ) {
    expect(startDateHold(body, TODAY)).toBe(`not before 2026-11-13`)
  }
  expect(NOT_BEFORE_REF.test(startDateHold(`Not before: 2026-11-13`, TODAY)!)).toBe(true)
})

Deno.test(`a "Not before:" date that arrived in UTC holds nothing`, () => {
  expect(startDateHold(`Not before: 2026-11-12`, TODAY)).toBeNull()
  expect(startDateHold(`Not before: 2026-11-11`, TODAY)).toBeNull()
  expect(startDateHold(`Not before: 2026-11-13`, new Date(`2026-11-13T00:00:00.000Z`)))
    .toBeNull()
})

Deno.test(`the latest of several "Not before:" lines counts`, () => {
  const body = `Not before: 2026-11-20\nNot before: 2026-12-01\nNot before: 2026-11-15`
  expect(startDateHold(body, TODAY)).toBe(`not before 2026-12-01`)
})

Deno.test(`a quoted, fenced, impossible or malformed "Not before" sets nothing`, () => {
  for (
    const body of [
      `Write "Not before: 2026-12-01" to hold it.`,
      `See \`Not before: 2026-12-01\`.`,
      "```\nNot before: 2026-12-01\n```",
      `Not before: 2026-11-31`,
      `Not before: 2026-13-01`,
      `Not before: 2026-12-011`,
      `Not before 2026-12-01`,
      `Not before: soon`,
    ]
  ) {
    expect(startDateHold(body, TODAY)).toBeNull()
  }
})

Deno.test(`a "Not before:" line in an unchecked task box holds the issue`, () => {
  expect(startDateHold(`- [ ] Not before: 2026-11-13`, TODAY)).toBe(`not before 2026-11-13`)
})

Deno.test(`a bold "Not before:" line in a starred unchecked task box holds the issue`, () => {
  expect(startDateHold(`* [ ] **Not before:** 2026-11-13`, TODAY)).toBe(`not before 2026-11-13`)
})

Deno.test(`a "Not before:" line in a checked task box sets nothing`, () => {
  expect(startDateHold(`- [x] Not before: 2026-11-13`, TODAY)).toBeNull()
  expect(startDateHold(`- [X] Not before: 2026-11-13`, TODAY)).toBeNull()
})

Deno.test(`a "Not before:" line inside a one-line HTML comment sets nothing`, () => {
  expect(startDateHold(`<!-- Not before: 2026-11-13 -->`, TODAY)).toBeNull()
})

Deno.test(`a "Not before:" line inside a multi-line HTML comment sets nothing`, () => {
  expect(startDateHold(`<!--\nNot before: 2026-11-13\n-->`, TODAY)).toBeNull()
})

Deno.test(`a "Not before:" line after the agent marker comment holds the issue`, () => {
  expect(startDateHold(`<!-- agent -->\nNot before: 2026-11-13`, TODAY))
    .toBe(`not before 2026-11-13`)
})

Deno.test(`an unclosed HTML comment hides every "Not before:" line after it`, () => {
  expect(startDateHold(`<!-- unclosed\nNot before: 2026-11-13`, TODAY)).toBeNull()
})

Deno.test(`a "Not before:" line in indented code after a blank line sets nothing`, () => {
  expect(startDateHold(`text\n\n    Not before: 2026-11-13`, TODAY)).toBeNull()
})

Deno.test(`a tab-indented "Not before:" line at the body's start sets nothing`, () => {
  expect(startDateHold(`\tNot before: 2026-11-13`, TODAY)).toBeNull()
})

Deno.test(`a "Not before:" line indented by two spaces holds the issue`, () => {
  expect(startDateHold(`  Not before: 2026-11-13`, TODAY)).toBe(`not before 2026-11-13`)
})

Deno.test(`a visible "Not before:" date counts, not a later one inside a closed comment`, () => {
  const body = `<!--\nNot before: 2026-12-01\n-->\nNot before: 2026-11-13`
  expect(startDateHold(body, TODAY)).toBe(`not before 2026-11-13`)
})

Deno.test(`a body full of HTML comment openings is read in under a second`, () => {
  // It takes a few milliseconds; a stripper that rescans from each `<!--` takes seconds, and the
  // slack keeps a loaded machine from failing it.
  for (const body of [`<!--`.repeat(TEXT_MAX / 4), `<!---->\n`.repeat(TEXT_MAX / 8)]) {
    const started = performance.now()
    expect(startDateHold(`${body}\nNot before: 2026-11-13`, TODAY)).toBeNull()
    expect(performance.now() - started).toBeLessThan(1000)
  }
})

Deno.test(`a "Not before:" line past the longest text read sets nothing`, () => {
  expect(startDateHold(`${` `.repeat(TEXT_MAX)}\nNot before: 2026-12-01`, TODAY)).toBeNull()
})

Deno.test(`the worst "Not before" body is read in under two seconds`, () => {
  const phrase = `Not before: 2026-`
  const bodies = [
    phrase.repeat(Math.ceil(TEXT_MAX / phrase.length)),
    `${phrase}\n`.repeat(Math.ceil(TEXT_MAX / phrase.length)),
    `> `.repeat(TEXT_MAX / 2),
    `${` `.repeat(TEXT_MAX - 1)}-`,
  ]
  for (const body of bodies) {
    const started = performance.now()
    expect(startDateHold(body, TODAY)).toBeNull()
    expect(performance.now() - started).toBeLessThan(2_000)
  }
})

Deno.test(`a later step names its first step in a "Step of" or "Step 2 of" line`, () => {
  const body =
    `Step of #5 (step 2 of 3).\nStep 3 of acme/seed#9\nStep of https://github.com/acme/shop/issues/7`
  expect(stepOf(body, OWN)).toEqual([`acme/shop#5`, `acme/seed#9`, `acme/shop#7`])
})

Deno.test(`a "Step of" line inside fenced code, mid-sentence or naming itself counts for nothing`, () => {
  const body = "```\nStep of #5\n```\nThis is no Step of #6.\nStep of #3"
  expect(stepOf(body, OWN)).toEqual([])
})

const ownerComment = (body: string) => ({ author: { login: `acme` }, body })

Deno.test(`replacedBy reads an agent-prefixed "Superseded by" issue URL`, () => {
  const comments = [
    ownerComment(
      `<!-- agent -->\nSuperseded by https://github.com/acme/shop/issues/3340, see notes.`,
    ),
  ]
  expect(replacedBy(comments, OWN)).toBe(`acme/shop#3340`)
})

Deno.test(`replacedBy normalizes replaced by, duplicate of and moved to with markdown prefixes`, () => {
  const cases = [
    `**Replaced by:** #3340`,
    `> - duplicate of shop#3340`,
    `1. __MOVED TO__ acme/shop#3340`,
    `Done. Superseded by: #3340`,
    `__Superseded by__: **#3340**`,
  ]
  for (const body of cases) {
    expect(replacedBy([ownerComment(body)], OWN), body).toBe(`acme/shop#3340`)
  }
})

Deno.test(`replacedBy ignores non-owner comments and deleted authors`, () => {
  const comments = [
    { author: { login: `stranger` }, body: `Superseded by #3340` },
    { author: null, body: `Replaced by #3341` },
  ]
  expect(replacedBy(comments, OWN)).toBeNull()
})

Deno.test(`replacedBy returns the newest owner replacement comment`, () => {
  const comments = [
    ownerComment(`Superseded by #100`),
    ownerComment(`Actually, not a replacement.`),
    ownerComment(`Replaced by #200`),
    { author: { login: `stranger` }, body: `Moved to #300` },
  ]
  expect(replacedBy(comments, OWN)).toBe(`acme/shop#200`)
})

Deno.test(`replacedBy ignores self-references`, () => {
  expect(replacedBy([ownerComment(`Superseded by #3`)], OWN)).toBeNull()
  expect(replacedBy([ownerComment(`Duplicate of acme/shop#3`)], OWN)).toBeNull()
})

Deno.test(`replacedBy ignores pull request URLs`, () => {
  const comments = [ownerComment(`Superseded by https://github.com/acme/shop/pull/3340`)]
  expect(replacedBy(comments, OWN)).toBeNull()
})

Deno.test(`replacedBy ignores fenced code blocks, HTML comments and indented code`, () => {
  const cases = [
    "```\nSuperseded by #3340\n```",
    `<!-- Superseded by #3340 -->`,
    `context\n\n    Superseded by #3340`,
  ]
  for (const body of cases) {
    expect(replacedBy([ownerComment(body)], OWN), body).toBeNull()
  }
})

Deno.test(`replacedBy ignores mid-sentence mentions and normal close notes`, () => {
  const cases = [
    `This was not superseded by #3340`,
    `Fixed in #3340`,
    `Closed because it is already replaced by #3340`,
  ]
  for (const body of cases) {
    expect(replacedBy([ownerComment(body)], OWN), body).toBeNull()
  }
})

Deno.test(`replacedBy scans worst-case untrusted input without backtracking`, () => {
  const bad = `${` `.repeat(20_000)}${`_`.repeat(20_000)}${`#`.repeat(25_536)}`
  const comments = Array.from({ length: COMMENTS_MAX }, () => ownerComment(bad))
  expect(replacedBy(comments, OWN)).toBeNull()
})
