/** A project's group move on its page, against fake API answers. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { ProjectGroupChange } from "@domain/engine"
import { createProjectGroup, type ProjectGroupDependencies } from "./project-account.ts"

type Put = { group: string; expected: string | null }

const SERVER_FAILED = `The server couldn't save this change. Try again in a minute.`
const GROUP_A = `01a1cc62-8ac8-75b4-ba95-0229c4530fa1`
const GROUP_B = `01a1cc62-8ac8-75b4-ba95-0229c4530fa2`

/** A fake API that keeps every call and answers each from `answer`, recording applied/refreshes. */
function fake(answer: (put: Put) => Promise<ProjectGroupChange>) {
  const puts: Put[] = []
  const applied: (string | null)[] = []
  let refreshes = 0
  const dependencies: ProjectGroupDependencies = {
    setGroup: (_project, body) => {
      puts.push(body)
      return answer(body)
    },
    applied: (_project, groupId) => applied.push(groupId),
    refresh: () => {
      refreshes++
    },
  }
  return {
    puts,
    applied,
    get refreshes() {
      return refreshes
    },
    group: createProjectGroup(`shop`, dependencies, `failed`),
  }
}

const landed = (put: Put): ProjectGroupChange => ({
  name: `shop`,
  group: put.group,
  previous: put.expected,
})

describe(`The project's group`, () => {
  it(`moves a project with expected group, applies optimistically, and refreshes`, async () => {
    const f = fake((put) => Promise.resolve(landed(put)))
    const outcome = await f.group.set(GROUP_B, GROUP_A)
    expect(f.puts).toEqual([{ group: GROUP_B, expected: GROUP_A }])
    expect(f.applied).toEqual([GROUP_B])
    expect(f.refreshes).toBe(1)
    expect(outcome).toEqual({
      change: { name: `shop`, group: GROUP_B, previous: GROUP_A },
      conflict: false,
    })
    expect(f.group.value.value).toBeNull()
  })

  it(`moves an ungrouped project with expected null`, async () => {
    const f = fake((put) => Promise.resolve(landed(put)))
    const outcome = await f.group.set(GROUP_A, null)
    expect(f.puts).toEqual([{ group: GROUP_A, expected: null }])
    expect(outcome.change?.previous).toBeNull()
  })

  it(`ignores a second move while the first is in flight`, async () => {
    let answer!: (change: ProjectGroupChange) => void
    const f = fake(() => new Promise((done) => (answer = done)))
    const first = f.group.set(GROUP_B, GROUP_A)
    expect(f.group.value.value).toBe(GROUP_B)
    expect(await f.group.set(GROUP_A, GROUP_B)).toEqual({ change: null, conflict: false })
    answer(landed({ group: GROUP_B, expected: GROUP_A }))
    await first
    expect(f.puts).toEqual([{ group: GROUP_B, expected: GROUP_A }])
  })

  it(`refreshes and signals conflict on 409 GROUP_CHANGED`, async () => {
    const words = `The group changed since you opened this page. Nothing was saved.`
    const f = fake(() =>
      Promise.reject(
        new RealtimeRequestError(`conflict`, words, { current: GROUP_B }, {
          reason: `GROUP_CHANGED`,
        }),
      )
    )
    expect(await f.group.set(GROUP_B, GROUP_A)).toEqual({ change: null, conflict: true })
    expect(f.applied).toEqual([])
    expect(f.refreshes).toBe(1)
    expect(f.group.message.value).toBe(words)
    expect(f.group.value.value).toBeNull()
  })

  it(`falls back to its own words when the request never answered`, async () => {
    const f = fake(() => Promise.reject(new Error(`network`)))
    expect(await f.group.set(GROUP_B, GROUP_A)).toEqual({ change: null, conflict: false })
    expect(f.applied).toEqual([])
    expect(f.refreshes).toBe(0)
    expect(f.group.message.value).toBe(`failed`)
  })

  it(`words a server fault as every setting does`, async () => {
    for (const code of [`internal`, `timeout`] as const) {
      const f = fake(() => Promise.reject(new RealtimeRequestError(code, `internal error`)))
      expect(await f.group.set(GROUP_B, GROUP_A)).toEqual({ change: null, conflict: false })
      expect(f.group.message.value).toBe(SERVER_FAILED)
    }
  })

  it(`reports nothing once the page closed`, async () => {
    let answer!: (change: ProjectGroupChange) => void
    const f = fake(() => new Promise((done) => (answer = done)))
    const saving = f.group.set(GROUP_B, GROUP_A)
    f.group.dispose()
    answer(landed({ group: GROUP_B, expected: GROUP_A }))
    expect(await saving).toEqual({ change: null, conflict: false })
  })
})
