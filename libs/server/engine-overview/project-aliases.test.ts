import { describe, it } from "@std/testing/bdd"
import { expect } from "@std/expect"
import { buildProjectAliases, EMPTY_PROJECT_ALIASES } from "./project-aliases.ts"
import { HIDDEN_ISSUE, issueScope } from "./project-scope.ts"

describe(`buildProjectAliases`, () => {
  it(`returns identity mappings for empty rows and null repo_id`, () => {
    expect(buildProjectAliases([])).toBe(EMPTY_PROJECT_ALIASES)

    const aliases = buildProjectAliases([
      { project: `alpha`, shadow: false, repoId: null, repoName: `acme/alpha-new` },
    ])
    expect(aliases.ownerOf(`alpha`)).toBe(`alpha`)
    expect(aliases.ownerOf(`alpha-new`)).toBe(`alpha-new`)
    expect(aliases.displayNameOf(`alpha`)).toBe(`alpha`)
    expect(aliases.repoOf(`alpha`)).toBeNull()
    expect(aliases.aliasesOf(`alpha`)).toEqual([])
  })

  it(`maps a single repo_id row's verified repo_name short name to the row`, () => {
    const aliases = buildProjectAliases([
      { project: `old`, shadow: false, repoId: `100`, repoName: `acme/new` },
    ])
    expect(aliases.ownerOf(`old`)).toBe(`old`)
    expect(aliases.ownerOf(`new`)).toBe(`old`)
    expect(aliases.ownerOf(`NEW`)).toBe(`old`)
    expect(aliases.displayNameOf(`old`)).toBe(`new`)
    expect(aliases.repoOf(`old`)).toBe(`acme/new`)
    expect(aliases.aliasesOf(`old`)).toEqual([`new`])
    expect(aliases.knownNames([`other`])).toEqual([`other`, `old`, `new`])
  })

  it(`picks the single live row as owner and keeps separate repo_id apart`, () => {
    const aliases = buildProjectAliases([
      {
        project: `ringmaster`,
        shadow: false,
        repoId: `1449783249`,
        repoName: `acme/issuemill`,
      },
      {
        project: `ringmaster-next`,
        shadow: true,
        repoId: `1449783249`,
        repoName: `acme/issuemill`,
      },
      {
        project: `ringmaster-prototype`,
        shadow: true,
        repoId: `1449464653`,
        repoName: `acme/ringmaster-prototype`,
      },
    ])

    expect(aliases.ownerOf(`ringmaster`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`ringmaster-next`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`issuemill`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`IssueMill`)).toBe(`ringmaster`)
    expect(aliases.displayNameOf(`ringmaster`)).toBe(`issuemill`)
    expect(aliases.repoOf(`ringmaster`)).toBe(`acme/issuemill`)
    expect(aliases.aliasesOf(`ringmaster`)).toEqual([`ringmaster-next`, `issuemill`])

    // Prototype has its own repo_id and stays separate.
    expect(aliases.ownerOf(`ringmaster-prototype`)).toBe(`ringmaster-prototype`)
    expect(aliases.displayNameOf(`ringmaster-prototype`)).toBe(`ringmaster-prototype`)
    expect(aliases.aliasesOf(`ringmaster-prototype`)).toEqual([])
  })

  it(`uses the tie-breaker for all-shadow shared repo_id groups and separates ties without one`, () => {
    const rows = [
      { project: `alpha`, shadow: true, repoId: `200`, repoName: `acme/alpha-v2` },
      { project: `beta`, shadow: true, repoId: `200`, repoName: `acme/alpha-v2` },
    ]
    const unresolved = buildProjectAliases(rows)
    expect(unresolved.ownerOf(`alpha`)).toBe(`alpha`)
    expect(unresolved.ownerOf(`beta`)).toBe(`beta`)
    expect(unresolved.ownerOf(`alpha-v2`)).toBe(`alpha-v2`)
    expect(unresolved.displayNameOf(`alpha`)).toBe(`alpha`)
    expect(unresolved.repoOf(`alpha`)).toBeNull()

    const resolved = buildProjectAliases(rows, new Map([[`200`, `beta`]]))
    expect(resolved.ownerOf(`alpha`)).toBe(`beta`)
    expect(resolved.ownerOf(`beta`)).toBe(`beta`)
    expect(resolved.ownerOf(`alpha-v2`)).toBe(`beta`)
    expect(resolved.displayNameOf(`beta`)).toBe(`alpha-v2`)
    expect(resolved.repoOf(`beta`)).toBe(`acme/alpha-v2`)
  })

  it(`keeps ambiguous repo_id with multiple live rows completely separate`, () => {
    const aliases = buildProjectAliases([
      { project: `ledger`, shadow: false, repoId: `965065702`, repoName: `acme/wallet` },
      { project: `wallet`, shadow: false, repoId: `965065702`, repoName: `acme/wallet` },
    ])
    expect(aliases.ownerOf(`ledger`)).toBe(`ledger`)
    expect(aliases.ownerOf(`wallet`)).toBe(`wallet`)
    expect(aliases.displayNameOf(`ledger`)).toBe(`ledger`)
    expect(aliases.displayNameOf(`wallet`)).toBe(`wallet`)
    expect(aliases.repoOf(`ledger`)).toBeNull()
    expect(aliases.repoOf(`wallet`)).toBeNull()
    expect(aliases.aliasesOf(`ledger`)).toEqual([])
    expect(aliases.aliasesOf(`wallet`)).toEqual([])
  })

  it(`does not let repo_name short name hijack a different or null repo_id row`, () => {
    const aliases = buildProjectAliases([
      { project: `old`, shadow: false, repoId: `300`, repoName: `acme/Taken` },
      { project: `taken`, shadow: false, repoId: `400`, repoName: null },
      { project: `other`, shadow: false, repoId: `500`, repoName: `acme/free` },
      { project: `free`, shadow: true, repoId: null, repoName: null },
    ])
    expect(aliases.ownerOf(`taken`)).toBe(`taken`)
    expect(aliases.ownerOf(`Taken`)).toBe(`taken`)
    expect(aliases.displayNameOf(`old`)).toBe(`old`)
    expect(aliases.repoOf(`old`)).toBeNull()
    expect(aliases.aliasesOf(`old`)).toEqual([])

    expect(aliases.ownerOf(`free`)).toBe(`free`)
    expect(aliases.displayNameOf(`other`)).toBe(`other`)
    expect(aliases.repoOf(`other`)).toBeNull()
  })

  for (
    const { source, rows, extra } of [
      {
        source: `a null repo_id`,
        rows: [{ project: `SITE-OLD`, shadow: false, repoId: null, repoName: null }],
      },
      { source: `an extra project`, rows: [], extra: [`SITE-OLD`] },
      {
        source: `an ambiguous repo_id`,
        rows: [
          { project: `SITE-OLD`, shadow: false, repoId: `20`, repoName: null },
          { project: `other`, shadow: false, repoId: `20`, repoName: null },
        ],
      },
    ]
  ) {
    it(`keeps a shadow alias separate from ${source} with different case`, () => {
      const aliases = buildProjectAliases(
        [
          { project: `site`, shadow: false, repoId: `10`, repoName: null },
          { project: `site-old`, shadow: true, repoId: `10`, repoName: null },
          ...rows,
        ],
        undefined,
        extra,
      )
      expect(aliases.ownerOf(`SITE-OLD`)).toBe(`SITE-OLD`)
      expect(aliases.ownerOf(`site-old`)).toBe(`site`)
      expect(aliases.ownerOf(`SiTe`)).toBe(`site`)
    })
  }

  it(`keeps a null repo_id project separate from a differently cased owner`, () => {
    const aliases = buildProjectAliases([
      { project: `Foo`, shadow: false, repoId: `10`, repoName: null },
      { project: `foo`, shadow: false, repoId: null, repoName: null },
    ])
    expect(aliases.ownerOf(`foo`)).toBe(`foo`)
  })

  it(`prefers exact case match over lower-case conflict`, () => {
    const aliases = buildProjectAliases([
      { project: `Foo`, shadow: false, repoId: `1`, repoName: null },
      { project: `foo`, shadow: false, repoId: `2`, repoName: null },
    ])
    expect(aliases.ownerOf(`Foo`)).toBe(`Foo`)
    expect(aliases.ownerOf(`foo`)).toBe(`foo`)
    expect(aliases.ownerOf(`FOO`)).toBe(`FOO`)
  })

  it(`does not let colliding repo_name short names across distinct repo_ids hijack scope`, () => {
    const aliases = buildProjectAliases([
      { project: `proj-b`, shadow: false, repoId: `600`, repoName: `org-b/shared` },
      { project: `proj-a`, shadow: false, repoId: `700`, repoName: `org-a/shared` },
    ])
    expect(aliases.ownerOf(`shared`)).toBe(`shared`)
    expect(aliases.ownerOf(`SHARED`)).toBe(`SHARED`)
    expect(aliases.displayNameOf(`proj-b`)).toBe(`proj-b`)
    expect(aliases.displayNameOf(`proj-a`)).toBe(`proj-a`)
    expect(aliases.repoOf(`proj-b`)).toBeNull()
    expect(aliases.repoOf(`proj-a`)).toBeNull()

    const gA = `01900000-0000-7000-8000-000000000001`
    const gB = `01900000-0000-7000-8000-000000000002`
    const groups = new Map([
      [`proj-a`, { group: { id: gA } }],
      [`proj-b`, { group: { id: gB } }],
    ])
    const scopeA = { groups: new Set([gA]), unassigned: false }
    const { cutText } = issueScope(
      scopeA,
      groups,
      [`proj-a`, `proj-b`, `shared`],
      `proj-a`,
      aliases.ownerOf,
    )
    expect(cutText(`See org-b/shared#42 and shared#42`)).toBe(
      `See ${HIDDEN_ISSUE} and ${HIDDEN_ISSUE}`,
    )
  })

  it(`does not let an ambiguous repo_id group's short name be claimed by another repo_id`, () => {
    const aliases = buildProjectAliases([
      { project: `proj-b1`, shadow: false, repoId: `800`, repoName: `org-b/shared` },
      { project: `proj-b2`, shadow: false, repoId: `800`, repoName: `org-b/shared` },
      { project: `proj-a`, shadow: false, repoId: `900`, repoName: `org-a/shared` },
    ])
    expect(aliases.ownerOf(`shared`)).toBe(`shared`)
    expect(aliases.ownerOf(`SHARED`)).toBe(`SHARED`)
    expect(aliases.displayNameOf(`proj-b1`)).toBe(`proj-b1`)
    expect(aliases.displayNameOf(`proj-b2`)).toBe(`proj-b2`)
    expect(aliases.displayNameOf(`proj-a`)).toBe(`proj-a`)
    expect(aliases.repoOf(`proj-b1`)).toBeNull()
    expect(aliases.repoOf(`proj-b2`)).toBeNull()
    expect(aliases.repoOf(`proj-a`)).toBeNull()

    const gA = `01900000-0000-7000-8000-000000000001`
    const gB = `01900000-0000-7000-8000-000000000002`
    const groups = new Map([
      [`proj-a`, { group: { id: gA } }],
      [`proj-b1`, { group: { id: gB } }],
      [`proj-b2`, { group: { id: gB } }],
    ])
    const scopeA = { groups: new Set([gA]), unassigned: false }
    const { cutText } = issueScope(
      scopeA,
      groups,
      aliases.knownNames([`proj-a`, `proj-b1`, `proj-b2`, `shared`]),
      `proj-a`,
      aliases.ownerOf,
    )
    expect(cutText(`See shared#42`)).toBe(`See ${HIDDEN_ISSUE}`)
  })

  it(`does not let repo_name short name hijack extraProjects without queue_projects rows`, () => {
    const aliases = buildProjectAliases(
      [{ project: `proj-a`, shadow: false, repoId: `950`, repoName: `org-a/shared` }],
      new Map(),
      [`shared`, `SHARED`],
    )
    expect(aliases.ownerOf(`shared`)).toBe(`shared`)
    expect(aliases.ownerOf(`SHARED`)).toBe(`SHARED`)
    expect(aliases.displayNameOf(`proj-a`)).toBe(`proj-a`)
    expect(aliases.repoOf(`proj-a`)).toBeNull()

    const gA = `01900000-0000-7000-8000-000000000001`
    const groups = new Map([[`proj-a`, { group: { id: gA } }]])
    const scopeA = { groups: new Set([gA]), unassigned: false }
    const { cutText } = issueScope(
      scopeA,
      groups,
      aliases.knownNames([`proj-a`, `shared`, `SHARED`]),
      `proj-a`,
      aliases.ownerOf,
    )
    expect(cutText(`See shared#42 and SHARED#9`)).toBe(`See ${HIDDEN_ISSUE} and ${HIDDEN_ISSUE}`)
  })
})
