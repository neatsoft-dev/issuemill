import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { LABEL_MAX } from "@domain/engine"
import type { GroupScope } from "@server/engine-settings/groups.ts"
import { HIDDEN_ISSUE as CUT, issueScope } from "./project-scope.ts"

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
  ]
  for (const [what, text, cut] of texts) {
    it(`cuts what an operator does not see from ${what}`, () => {
      expect(issueScope(operator, GROUPS, NAMES).cutText(text)).toBe(cut)
    })
  }

  it(`leaves a long text of one name, or of many, as it is and still cuts the reference after it`, () => {
    const { cutText } = issueScope(operator, GROUPS, NAMES)
    for (const long of [`a`.repeat(20_000), `a/`.repeat(10_000), `github.com/`.repeat(1_800)]) {
      expect(cutText(long)).toBe(long)
      expect(cutText(`${long} acme/site#6`)).toBe(`${long} ${CUT}`)
    }
  })

  it(`keeps a cut option label within the length an answer may post`, () => {
    const { cutLabel } = issueScope(operator, GROUPS, NAMES)
    const label = `site#6 `.repeat(28)
    expect(label.length).toBeLessThan(LABEL_MAX)
    expect(cutLabel(label)).toBe(`${CUT} `.repeat(28).slice(0, LABEL_MAX))
  })
})
