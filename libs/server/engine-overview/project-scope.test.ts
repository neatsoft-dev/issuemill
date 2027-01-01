import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { LABEL_MAX, type WaitingRow } from "@domain/engine"
import type { GroupScope } from "@server/engine-settings/+lib.ts"
import { buildProjectAliases } from "./project-aliases.ts"
import { cutRow, HIDDEN_ISSUE as CUT, issueScope } from "./project-scope.ts"

const G1 = `01900000-0000-7000-8000-000000000001`
const G2 = `01900000-0000-7000-8000-000000000002`

/** `Shop` and `notes` are known projects of no group; `Site` and `other/lib` are no project. */
const GROUPS = new Map([[`shop`, { group: { id: G1 } }], [`site`, { group: { id: G2 } }]])
const NAMES = [`shop`, `Shop`, `site`, `notes`]

const reader = (unassigned: boolean, ...groups: string[]): GroupScope => ({
  groups: new Set(groups),
  unassigned,
})
const operator = reader(false, G1)

describe(`issueScope`, () => {
  const readers: [string, GroupScope | null, string[]][] = [
    [`an operator in the first group`, operator, [`shop`]],
    [`an administrator in the first group`, reader(true, G1), [
      `shop`,
      `Shop`,
      `SHOP`,
      `notes`,
      `lib`,
    ]],
    [`an operator in the second group`, reader(false, G2), [`site`, `SITE`, `Site`]],
    [
      `an administrator in every group`,
      reader(true, G1, G2),
      [`shop`, `Shop`, `SHOP`, `site`, `SITE`, `Site`, `notes`, `lib`],
    ],
    [`the host`, null, [`shop`, `Shop`, `SHOP`, `site`, `SITE`, `Site`, `notes`, `lib`]],
  ]
  for (const [who, scope, seen] of readers) {
    it(`shows ${who} the issues of ${seen.join(`, `)} only`, () => {
      const { seesName, seesIssue, cutText } = issueScope(scope, GROUPS, NAMES)
      const all = [`shop`, `Shop`, `SHOP`, `site`, `SITE`, `Site`, `notes`, `lib`]
      expect(all.filter(seesName)).toEqual(seen)
      expect(all.filter((name) => seesIssue(`acme/${name}#1`))).toEqual(seen)
      expect(all.filter((name) => cutText(`acme/${name}#1`) !== CUT)).toEqual(seen)
    })
  }

  it(`shows a run's own project of no group, and no other project of none`, () => {
    const own = issueScope(operator, GROUPS, NAMES, `inbox`)
    expect(own.cutText(`acme/inbox#1, inbox#2, INBOX#3, acme/notes#4`))
      .toBe(`acme/inbox#1, inbox#2, INBOX#3, ${CUT}`)
  })

  const texts: [string, string, string][] = [
    [`a full reference`, `See acme/site#6.`, `See ${CUT}.`],
    [`seen and unseen ones side by side`, `acme/shop#5, acme/site#6`, `acme/shop#5, ${CUT}`],
    [`two with nothing between`, `acme/shop#1acme/site#3`, `acme/shop#1${CUT}`],
    [`an issue's address`, `https://github.com/acme/site/issues/6`, CUT],
    [`a pull request's address`, `https://github.com/acme/site/pull/6/files`, `${CUT}/files`],
    [`a discussion's address`, `https://github.com/acme/site/discussions/6`, CUT],
    [`an address with its anchor`, `github.com/acme/site/pull/6#issuecomment-1 ok`, `${CUT} ok`],
    [`an API address`, `https://api.github.com/repos/acme/site/pulls/6`, CUT],
    [`a host in any letter case`, `HTTPS://WWW.GitHub.com/acme/site/issues/6`, CUT],
    [`an address run into a word`, `seehttps://github.com/acme/site/issues/6`, `see${CUT}`],
    [
      `the address of a Markdown link`,
      `[fix](https://github.com/acme/site/issues/6)`,
      `[fix](${CUT})`,
    ],
    [
      `a seen address`,
      `https://github.com/acme/shop/pull/6#x`,
      `https://github.com/acme/shop/pull/6#x`,
    ],
    [`a short reference to a known project`, `site#6 and SITE#7`, `${CUT} and ${CUT}`],
    [`one in Markdown emphasis`, `_site#6_`, `${CUT}_`],
    [`one with a space or an escape`, `acme/site #6, site\\#6, shop #5`, `${CUT}, ${CUT}, shop #5`],
    [`one with a word before its number`, `acme/site PR #6, site issue #7`, `${CUT}, ${CUT}`],
    [
      `a branch's or a file's name before a number`,
      `fix/menu PR #6, a.ts #7`,
      `fix/menu PR #6, a.ts #7`,
    ],
    [`a command's repository`, `gh pr view 6 --repo acme/site.`, `gh pr view 6 ${CUT}.`],
    [`a command's repository, in short`, `gh pr view 6 -R=acme/site`, `gh pr view 6 ${CUT}`],
    [
      `a seen or unknown repository of a command`,
      `--repo acme/shop -r libs/ui`,
      `--repo acme/shop -r libs/ui`,
    ],
    [`a command's quoted repository`, `gh pr view 6 --repo "acme/site"`, `gh pr view 6 ${CUT}`],
    [`one quoted in short`, `gh pr view 6 -R 'acme/site' --web`, `gh pr view 6 ${CUT} --web`],
    [
      `names in code, bold or emphasis`,
      `\`acme/site\` #6, **site** #6, _site_ #6`,
      `\`${CUT}, **${CUT}, ${CUT}`,
    ],
    [
      `punctuation before the number`,
      `acme/site: #6; site (#7); site.#8`,
      `${CUT}; ${CUT}); ${CUT}`,
    ],
    [`a number without a sign`, `acme/site issue 6, site PR 7`, `${CUT}, ${CUT}`],
    [`a number before its project`, `PR #6 in acme/site, #7 of \`site\`.`, `${CUT}, ${CUT}\`.`],
    [
      `a seen or unknown project after a number`,
      `PR #6 in acme/shop, #7 on main`,
      `PR #6 in acme/shop, #7 on main`,
    ],
    [`a number between a word and its project`, `fixed #6 in acme/site.`, `${CUT}.`],
    [
      `a number beside another reference`,
      `shop#5 from site#6, #1 on site: #6`,
      `shop#5 from ${CUT}, #1 on ${CUT}`,
    ],
    [
      `a word run into its number`,
      `site PR#6, site issue#6, acme/site PR\\#6`,
      `${CUT}, ${CUT}, ${CUT}`,
    ],
    [
      `a seen one with a word run into its number`,
      `shop PR#6, acme/shop PR\\#6`,
      `shop PR#6, acme/shop PR\\#6`,
    ],
    [`a path of the API`, `gh api /repos/acme/site/issues/6/comments`, `gh api /${CUT}/comments`],
    [`an address with a port`, `https://github.com:443/acme/site/issues/6`, CUT],
    [`numbers of no known project`, `PR#12, step#3, #4`, `PR#12, step#3, #4`],
    [`a text with none`, `jsr:@scope/name@1.2.3 v2`, `jsr:@scope/name@1.2.3 v2`],
    [`an empty text`, ``, ``],
    [`an encoded slash and hash`, `see acme%2Fsite%236.`, `see ${CUT}.`],
    [`an encoded owner`, `%61cme/site#6`, CUT],
    [`an encoded slug in an address`, `https://github.com/acme/s%69te/issues/6`, CUT],
    [`an encoded digit`, `site#%36`, CUT],
    [`hex in either letter case`, `acme%2fsite%236 acme%2Fsite%236`, `${CUT} ${CUT}`],
    [
      `an encoded address of a seen project`,
      `https://github.com/acme/s%68op/issues/6`,
      `https://github.com/acme/s%68op/issues/6`,
    ],
    [`percent signs that encode nothing`, `100% of %zz, %E2%9C`, `100% of %zz, %E2%9C`],
    [`an encoding of an encoding`, `acme/s%2569te#6`, `acme/s%2569te#6`],
    [
      `a Markdown link with an encoded address`,
      `[fix](https://github.com/acme/site%2Fissues%2F6)`,
      `[fix](${CUT})`,
    ],
    [
      `an address nested in a query`,
      `/go?u=https%3A%2F%2Fgithub.com%2Facme%2Fsite%2Fissues%2F6`,
      `/go?u=${CUT}`,
    ],
    [`an emphasised seen name after a number`, `#6 in _shop_`, `#6 in _shop_`],
    [`an emphasised name after a number`, `#6 in _site_, #7 in __site__`, `${CUT}, ${CUT}`],
    [`a source file and a line`, `to/file.ts#12 a/b.jsonc#3`, `to/file.ts#12 a/b.jsonc#3`],
    [
      `an address of a repository named like a file`,
      `https://github.com/acme/file.ts/issues/3`,
      CUT,
    ],
    [`a repository named like no source file`, `other/lib#3 vercel/next.js#4`, `${CUT} ${CUT}`],
    [`a seen name against its number, then another`, `shop#5 from site`, `shop#5 from site`],
    [`an unseen name against its number, then another`, `site#5 from shop`, CUT],
    [
      `a name between two numbers`,
      `shop#5 from site.#8; shop#5 from site; PR 8`,
      `${CUT}.#8; ${CUT}; PR 8`,
    ],
    [
      `an emphasised name between two numbers`,
      `shop#5 from **site**: **#8**, shop#5 from **site** — PR #8, shop#5 from __site__: __#8__`,
      `${CUT}**: **#8**, ${CUT}** — PR #8, ${CUT}: __#8__`,
    ],
    [
      `any name with a number later on its line`,
      `shop#5 from site PR **#8**\nshop#5 from site: issue **#8**\nshop#5 from site, see the PR (8)`,
      `${CUT} PR **#8**\n${CUT}: issue **#8**\n${CUT}, see the PR (8)`,
    ],
    [
      `a name with a number on the next line only`,
      `shop#5 from site\n8 left`,
      `shop#5 from site\n8 left`,
    ],
    [
      `a number apart from the name before it`,
      `shop: #5 in site, shop PR #5 in site, PR#6 in site, shop# PR#6 in site`,
      `${CUT}, ${CUT}, ${CUT}, ${CUT}`,
    ],
  ]
  for (const [what, text, cut] of texts) {
    it(`cuts what an operator does not see from ${what}`, () => {
      expect(issueScope(operator, GROUPS, NAMES).cutText(text)).toBe(cut)
    })
  }

  it(`leaves a long text of one name, or of many, as it is and still cuts the reference after it`, () => {
    const { cutText } = issueScope(operator, GROUPS, NAMES)
    const longs = [
      `a`.repeat(20_000),
      `a/`.repeat(10_000),
      `github.com/`.repeat(1_800),
      `%41`.repeat(6_667),
      `a%`.repeat(10_000),
    ]
    for (const long of longs) {
      expect(cutText(long)).toBe(long)
      expect(cutText(`${long} acme/site#6`)).toBe(`${long} ${CUT}`)
    }
  })

  it(`cuts a known project named like a source file`, () => {
    const groups = new Map([...GROUPS, [`site.ts`, { group: { id: G2 } }]])
    expect(issueScope(operator, groups, NAMES).cutText(`acme/site.ts#3`)).toBe(CUT)
  })

  const own = issueScope(operator, GROUPS, NAMES)
  const { cutLabels, keepsEntry } = own

  it(`keeps a cut option label within the length an answer may post`, () => {
    const label = `site#6 `.repeat(28)
    expect(label.length).toBeLessThan(LABEL_MAX)
    expect(cutLabels([label])).toEqual([`${CUT} `.repeat(28).slice(0, LABEL_MAX)])
  })

  it(`numbers labels cut to one text by their full labels, whatever their order`, () => {
    const [first, second] = [`Wait for site#1`, `Wait for site#2`]
    expect(cutLabels([second, first])).toEqual([`Wait for ${CUT} (2)`, `Wait for ${CUT} (1)`])
    expect(cutLabels([first, second])).toEqual([`Wait for ${CUT} (1)`, `Wait for ${CUT} (2)`])
    expect(cutLabels([`site#3`, `site#1`, `site#2`]))
      .toEqual([`${CUT} (3)`, `${CUT} (1)`, `${CUT} (2)`])
  })

  it(`gives equal full labels one number, and none when no other label shares their text`, () => {
    expect(cutLabels([`site#1`, `site#1`, `site#2`]))
      .toEqual([`${CUT} (1)`, `${CUT} (1)`, `${CUT} (2)`])
    expect(cutLabels([`site#1`, `site#1`, `Skip`])).toEqual([CUT, CUT, `Skip`])
  })

  it(`shortens a numbered label so that its number fits the length`, () => {
    const start = `x`.repeat(LABEL_MAX - 6)
    const labels = cutLabels([`${start} site#1`, `${start} site#2`])
    expect(labels).toEqual([`${start} a (1)`, `${start} a (2)`])
    expect(labels[0]).toHaveLength(LABEL_MAX)
  })

  it(`keeps four labels apart when shortening them for their numbers drops what differs`, () => {
    const start = `x`.repeat(174)
    const labels = [`site#1 A`, `site#2 A`, `site#3 B`, `site#4 B`].map((end) => `${start} ${end}`)
    const shown = cutLabels(labels)
    expect(new Set(shown).size).toBe(4)
    expect(cutLabels(labels.toReversed())).toEqual(shown.toReversed())
  })

  it(`keeps no entry of a list that names an unseen repository, even one named like a file`, () => {
    const entries = [`acme/private.ts#12`, `acme/shop#1`, `acme/site#2`, `not an issue`]
    expect(entries.filter(keepsEntry)).toEqual([`acme/shop#1`, `not an issue`])
  })

  it(`shows a row's answered option as that option, one the row lost as a label alone, and no unseen issue`, () => {
    const row = (option: string): WaitingRow => ({
      project: `shop`,
      kind: `decision`,
      title: ``,
      url: null,
      issue: `acme/private.ts#12`,
      runId: null,
      reason: ``,
      options: [{ label: `site#1`, detail: `` }, { label: `site#2`, detail: `` }],
      context: ``,
      since: `2026-11-12T09:00:00.000Z`,
      ask: true,
      askId: null,
      answer: { id: G1, kind: `answer`, option, note: null, at: `2026-11-12T09:00:00.000Z` },
      pushedAt: null,
    })
    const shown = (option: string) => cutRow(row(option), own).answer!.option
    expect([shown(`site#2`), shown(`site#9`)]).toEqual([`${CUT} (2)`, CUT])
    expect(cutRow(row(``), own).issue).toBeNull()
  })

  it(`hides short-form references under an alias of another group's project`, () => {
    const ownerOf = (name: string) => name.toLowerCase() === `issuemill` ? `site` : name
    const aliased = issueScope(
      operator,
      GROUPS,
      [`shop`, `site`],
      null,
      ownerOf,
    )
    expect(aliased.cutText(`See issuemill#42 and shop#1`)).toBe(`See ${CUT} and shop#1`)
  })

  it(`redacts mixed-case refs when an unfolded alias case-collides with another group's project`, () => {
    const aliases = buildProjectAliases([
      { project: `site`, shadow: false, repoId: `10`, repoName: `acme/site` },
      { project: `site-old`, shadow: true, repoId: `10`, repoName: `acme/site` },
      { project: `SITE-OLD`, shadow: false, repoId: `20`, repoName: `acme/SITE-OLD` },
    ])
    const groups = new Map([
      [`site`, { group: { id: G2 } }],
      [`SITE-OLD`, { group: { id: G1 } }],
    ])
    const scoped = issueScope(
      operator,
      groups,
      aliases.knownNames([`site`, `SITE-OLD`]),
      `SITE-OLD`,
      aliases.ownerOf,
    )
    expect(scoped.cutText(`Site-Old#42, site-old#42, SITE-OLD#42`))
      .toBe(`${CUT}, ${CUT}, SITE-OLD#42`)
  })

  it(`redacts a colliding repo_name short name in another group when exact-case name matches own project`, () => {
    const aliases = buildProjectAliases([
      { project: `taken`, shadow: false, repoId: `400`, repoName: null },
      { project: `old`, shadow: false, repoId: `300`, repoName: `acme/Taken` },
    ])
    const groups = new Map([
      [`taken`, { group: { id: G1 } }],
      [`old`, { group: { id: G2 } }],
    ])
    const scoped = issueScope(
      operator,
      groups,
      aliases.knownNames([`taken`, `old`]),
      `taken`,
      aliases.ownerOf,
    )
    expect(scoped.cutText(`acme/Taken#42 and Taken#42 and taken#42`))
      .toBe(`${CUT} and ${CUT} and taken#42`)
  })

  it(`redacts shadow alias references when the alias retains a stale group row`, () => {
    const aliases = buildProjectAliases([
      { project: `site`, shadow: false, repoId: `10`, repoName: `acme/site` },
      { project: `site-old`, shadow: true, repoId: `10`, repoName: `acme/site` },
    ])
    const groups = new Map([
      [`site`, { group: { id: G2 } }],
      [`site-old`, { group: { id: G1 } }],
    ])
    const scoped = issueScope(
      operator,
      groups,
      aliases.knownNames([`site`, `site-old`]),
      null,
      aliases.ownerOf,
    )
    expect(scoped.cutText(`site-old#42, Site-Old#42, acme/site-old#42`))
      .toBe(`${CUT}, ${CUT}, ${CUT}`)
  })
})
