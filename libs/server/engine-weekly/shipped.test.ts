import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { groupShippedIssues, isFeatTitle } from "./shipped.ts"

describe(`isFeatTitle`, () => {
  it(`matches conventional-commit feat titles`, () => {
    expect(isFeatTitle(`feat: add weekly page`)).toBe(true)
    expect(isFeatTitle(`feat(weekly): store ideas`)).toBe(true)
    expect(isFeatTitle(`feat!: replace digest format`)).toBe(true)
    expect(isFeatTitle(`FEAT(api): support paging`)).toBe(true)
  })

  it(`does not match non-feature titles or null`, () => {
    expect(isFeatTitle(`fix: handle empty body`)).toBe(false)
    expect(isFeatTitle(`chore(deps): bump std`)).toBe(false)
    expect(isFeatTitle(`feature: not conventional`)).toBe(false)
    expect(isFeatTitle(null)).toBe(false)
  })
})

describe(`groupShippedIssues`, () => {
  it(`returns an empty list when nothing shipped`, () => {
    expect(groupShippedIssues([])).toEqual([])
  })

  it(`classifies feat PRs as features and everything else as otherCount`, () => {
    const grouped = groupShippedIssues([
      {
        issue: `acme/alpha#12`,
        title: `Add weekly view`,
        project: `alpha`,
        prTitles: [`feat(ui): add weekly view`],
      },
      {
        issue: `acme/alpha#4`,
        title: `Add export`,
        project: `alpha`,
        prTitles: [`fix: tweak lint`, `feat!: add export`],
      },
      {
        issue: `acme/alpha#9`,
        title: `Fix crash`,
        project: `alpha`,
        prTitles: [`fix: guard null`],
      },
      {
        issue: `acme/alpha#10`,
        title: `No PR title`,
        project: `alpha`,
        prTitles: [],
      },
      {
        issue: `acme/beta#1`,
        title: `Small chore`,
        project: `beta`,
        prTitles: [`chore: tidy config`],
      },
    ])

    expect(grouped).toEqual([
      {
        project: `alpha`,
        features: [
          {
            issue: `acme/alpha#4`,
            title: `Add export`,
            url: `https://github.com/acme/alpha/issues/4`,
          },
          {
            issue: `acme/alpha#12`,
            title: `Add weekly view`,
            url: `https://github.com/acme/alpha/issues/12`,
          },
        ],
        otherCount: 2,
      },
      {
        project: `beta`,
        features: [],
        otherCount: 1,
      },
    ])
  })

  it(`sorts projects by total shipped descending, then name ascending`, () => {
    const grouped = groupShippedIssues([
      { issue: `acme/zeta#1`, title: `Z1`, project: `zeta`, prTitles: [`fix: z1`] },
      { issue: `acme/beta#1`, title: `B1`, project: `beta`, prTitles: [`fix: b1`] },
      { issue: `acme/alpha#1`, title: `A1`, project: `alpha`, prTitles: [`feat: a1`] },
      { issue: `acme/alpha#2`, title: `A2`, project: `alpha`, prTitles: [`fix: a2`] },
    ])
    expect(grouped.map((g) => g.project)).toEqual([`alpha`, `beta`, `zeta`])
  })
})
