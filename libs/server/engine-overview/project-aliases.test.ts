import { describe, it } from "@std/testing/bdd"
import { expect } from "@std/expect"
import { buildProjectAliases, EMPTY_PROJECT_ALIASES } from "./project-aliases.ts"

describe(`buildProjectAliases`, () => {
  it(`returns identity mappings for empty rows and null repo_id`, () => {
    expect(buildProjectAliases([])).toBe(EMPTY_PROJECT_ALIASES)

    const aliases = buildProjectAliases([
      { project: `alpha`, shadow: false, repoId: null, repoName: `spy4x/alpha-new` },
    ])
    expect(aliases.ownerOf(`alpha`)).toBe(`alpha`)
    expect(aliases.ownerOf(`alpha-new`)).toBe(`alpha-new`)
    expect(aliases.displayNameOf(`alpha`)).toBe(`alpha`)
    expect(aliases.repoOf(`alpha`)).toBeNull()
    expect(aliases.aliasesOf(`alpha`)).toEqual([])
  })

  it(`maps a single repo_id row's verified repo_name short name to the row`, () => {
    const aliases = buildProjectAliases([
      { project: `old`, shadow: false, repoId: `100`, repoName: `spy4x/new` },
    ])
    expect(aliases.ownerOf(`old`)).toBe(`old`)
    expect(aliases.ownerOf(`new`)).toBe(`old`)
    expect(aliases.ownerOf(`NEW`)).toBe(`old`)
    expect(aliases.displayNameOf(`old`)).toBe(`new`)
    expect(aliases.repoOf(`old`)).toBe(`spy4x/new`)
    expect(aliases.aliasesOf(`old`)).toEqual([`new`])
    expect(aliases.knownNames([`other`])).toEqual([`other`, `old`, `new`])
  })

  it(`picks the single live row as owner and keeps separate repo_id apart`, () => {
    const aliases = buildProjectAliases([
      {
        project: `ringmaster`,
        shadow: false,
        repoId: `1449783249`,
        repoName: `spy4x/issuemill`,
      },
      {
        project: `ringmaster-next`,
        shadow: true,
        repoId: `1449783249`,
        repoName: `spy4x/issuemill`,
      },
      {
        project: `ringmaster-prototype`,
        shadow: true,
        repoId: `1449464653`,
        repoName: `spy4x/ringmaster-prototype`,
      },
    ])

    expect(aliases.ownerOf(`ringmaster`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`ringmaster-next`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`issuemill`)).toBe(`ringmaster`)
    expect(aliases.ownerOf(`IssueMill`)).toBe(`ringmaster`)
    expect(aliases.displayNameOf(`ringmaster`)).toBe(`issuemill`)
    expect(aliases.repoOf(`ringmaster`)).toBe(`spy4x/issuemill`)
    expect(aliases.aliasesOf(`ringmaster`)).toEqual([`ringmaster-next`, `issuemill`])

    // Prototype has its own repo_id and stays separate.
    expect(aliases.ownerOf(`ringmaster-prototype`)).toBe(`ringmaster-prototype`)
    expect(aliases.displayNameOf(`ringmaster-prototype`)).toBe(`ringmaster-prototype`)
    expect(aliases.aliasesOf(`ringmaster-prototype`)).toEqual([])
  })

  it(`uses the tie-breaker for all-shadow shared repo_id groups and separates ties without one`, () => {
    const rows = [
      { project: `alpha`, shadow: true, repoId: `200`, repoName: `spy4x/alpha-v2` },
      { project: `beta`, shadow: true, repoId: `200`, repoName: `spy4x/alpha-v2` },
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
    expect(resolved.repoOf(`beta`)).toBe(`spy4x/alpha-v2`)
  })

  it(`keeps ambiguous repo_id with multiple live rows completely separate`, () => {
    const aliases = buildProjectAliases([
      { project: `financy`, shadow: false, repoId: `965065702`, repoName: `spy4x/pursekin` },
      { project: `pursekin`, shadow: false, repoId: `965065702`, repoName: `spy4x/pursekin` },
    ])
    expect(aliases.ownerOf(`financy`)).toBe(`financy`)
    expect(aliases.ownerOf(`pursekin`)).toBe(`pursekin`)
    expect(aliases.displayNameOf(`financy`)).toBe(`financy`)
    expect(aliases.displayNameOf(`pursekin`)).toBe(`pursekin`)
    expect(aliases.repoOf(`financy`)).toBeNull()
    expect(aliases.repoOf(`pursekin`)).toBeNull()
    expect(aliases.aliasesOf(`financy`)).toEqual([])
    expect(aliases.aliasesOf(`pursekin`)).toEqual([])
  })

  it(`does not let repo_name short name hijack a different or null repo_id row`, () => {
    const aliases = buildProjectAliases([
      { project: `old`, shadow: false, repoId: `300`, repoName: `spy4x/Taken` },
      { project: `taken`, shadow: false, repoId: `400`, repoName: null },
      { project: `other`, shadow: false, repoId: `500`, repoName: `spy4x/free` },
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

  it(`prefers exact case match over lower-case conflict`, () => {
    const aliases = buildProjectAliases([
      { project: `Foo`, shadow: false, repoId: `1`, repoName: null },
      { project: `foo`, shadow: false, repoId: `2`, repoName: null },
    ])
    expect(aliases.ownerOf(`Foo`)).toBe(`Foo`)
    expect(aliases.ownerOf(`foo`)).toBe(`foo`)
    expect(aliases.ownerOf(`FOO`)).toBe(`FOO`)
  })
})
