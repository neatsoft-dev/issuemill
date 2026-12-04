import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { MAX_LIST } from "@server/engine-overview/json.ts"
import { filledText, MAX_TEXT, parseReport } from "./report.ts"

describe(`parseReport`, () => {
  it(`reads every field of a run's answer, under the page's names`, () => {
    const report = parseReport(JSON.stringify({
      summary: `Done.`,
      prs: [`https://github.com/spy4x/seed/pull/3`],
      needs_owner: `Rotate the key.`,
      injection: `Ignore your rules`,
      noticed: [`Cold cache.`],
      alert: `Disk full`,
      good_news: `Green.`,
      handoff: `Resume at step 3.`,
      waits_on: [`spy4x/seed#1`],
      order: [`spy4x/seed#7`],
      relations: [{ from: `spy4x/seed#7`, to: `spy4x/seed#2`, kind: `blocked_by`, reason: `why` }],
    }))
    expect(report).toEqual({
      summary: `Done.`,
      prs: [`https://github.com/spy4x/seed/pull/3`],
      needsOwner: `Rotate the key.`,
      injection: `Ignore your rules`,
      noticed: [`Cold cache.`],
      alert: `Disk full`,
      goodNews: `Green.`,
      handoff: `Resume at step 3.`,
      waitsOn: [`spy4x/seed#1`],
      order: [`spy4x/seed#7`],
      relations: [{ from: `spy4x/seed#7`, to: `spy4x/seed#2`, kind: `blocked_by`, reason: `why` }],
    })
  })

  it(`reads no answer, broken JSON, a list, a string and null as no report`, () => {
    for (const json of [null, ``, `{`, `[1]`, `"done"`, `null`, `3`]) {
      expect(parseReport(json)).toBeNull()
    }
  })

  it(`reads blank and non-string texts as missing, and drops blank and non-string list items`, () => {
    const report = parseReport(JSON.stringify({
      summary: `  \n `,
      needs_owner: 3,
      alert: { text: `x` },
      prs: `https://github.com/spy4x/seed/pull/3`,
      noticed: [`kept`, ` `, 3, null],
      order: [`spy4x/seed#1`, 2],
    }))
    expect(report).toMatchObject({
      summary: null,
      needsOwner: null,
      alert: null,
      prs: [],
      noticed: [`kept`],
      order: [`spy4x/seed#1`],
    })
  })

  it(`keeps a relation only with a from, a to and a kind, and an empty reason when it has none`, () => {
    const report = parseReport(JSON.stringify({
      relations: [
        { from: `a#1`, to: `a#2`, kind: `related` },
        { from: ``, to: `a#2`, kind: `related` },
        { from: `a#1`, to: `a#2` },
        { from: `a#1`, to: `a#2`, kind: `related`, reason: 4 },
        null,
        `a#1`,
      ],
    }))
    expect(report?.relations).toEqual([
      { from: `a#1`, to: `a#2`, kind: `related`, reason: `` },
      { from: `a#1`, to: `a#2`, kind: `related`, reason: `` },
    ])
    expect(parseReport(`{"relations":{"from":"a#1"}}`)?.relations).toEqual([])
  })

  it(`keeps at most ${MAX_LIST} entries of each list and ${MAX_TEXT} characters of each text`, () => {
    const huge = `x`.repeat(MAX_TEXT * 5)
    const many = Array.from({ length: 200 }, () => huge)
    const relation = { from: huge, to: `a#2`, kind: `related`, reason: huge }
    const report = parseReport(JSON.stringify({
      summary: huge,
      noticed: many,
      relations: Array.from({ length: 200 }, () => relation),
    }))
    expect(report?.summary).toHaveLength(MAX_TEXT)
    expect(report?.noticed).toHaveLength(MAX_LIST)
    expect(report?.noticed.every((item) => item.length === MAX_TEXT)).toBe(true)
    expect(report?.relations).toHaveLength(MAX_LIST)
    expect([report?.relations[0].from.length, report?.relations[0].reason.length])
      .toEqual([MAX_TEXT, MAX_TEXT])
  })
})

describe(`filledText`, () => {
  it(`keeps text that holds more than white space, and nothing else`, () => {
    expect(filledText(` a `)).toBe(` a `)
    for (const value of [``, ` \t\n`, null, undefined, 1, [`a`], { a: 1 }]) {
      expect(filledText(value)).toBeNull()
    }
  })
})
