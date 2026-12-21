import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { signal } from "@preact/signals"
import { createNowScope } from "./now-scope.ts"

const A = `00000000-0000-7000-8000-00000000000a`
const B = `00000000-0000-7000-8000-00000000000b`

function scope(selected: string | null, groups: number) {
  const picked = signal<string | null>(selected)
  const count = signal(groups)
  return { picked, count, ...createNowScope(picked, count) }
}

describe(`Now's scope`, () => {
  it(`is the selected group until all groups is pressed`, () => {
    const { nowGroup, allMyGroups } = scope(A, 2)
    expect(nowGroup.value).toBe(A)
    allMyGroups.value = true
    expect(nowGroup.value).toBeNull()
  })

  it(`is every group while no group is selected`, () => {
    expect(scope(null, 2).nowGroup.value).toBeNull()
  })

  it(`turns all groups off when the picker selects another group`, () => {
    const { nowGroup, allMyGroups, picked } = scope(A, 2)
    allMyGroups.value = true
    picked.value = B
    expect(allMyGroups.value).toBe(false)
    expect(nowGroup.value).toBe(B)
  })

  it(`keeps all groups on while the selection is unchanged or briefly unknown`, () => {
    const { nowGroup, allMyGroups, picked } = scope(A, 2)
    allMyGroups.value = true
    picked.value = null
    expect(allMyGroups.value).toBe(true)
    expect(nowGroup.value).toBeNull()
  })

  it(`follows the selected group when the person has fewer than two groups, whatever was pressed`, () => {
    const { nowGroup, allMyGroups, count } = scope(A, 1)
    allMyGroups.value = true
    expect(nowGroup.value).toBe(A)
    count.value = 2
    expect(nowGroup.value).toBeNull()
  })
})
