/** Limits' group daily limits against fake API answers: the save, its toast with Undo, refusals. */
import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { RealtimeRequestError } from "@spy4x/realtime"
import type { GroupLimitChange } from "@domain/engine"
import { LIMITS_TEXT } from "@ui/limits-text.ts"
import { engineProjectsStore } from "./engine-projects.ts"
import {
  createGroupLimits,
  GROUP_LIMIT_TOAST,
  type GroupLimitDependencies,
  groupLimitHttp,
} from "./group-limit-actions.ts"

const GROUP = `01a1cc62-8ac8-75b4-ba95-0229c4530d01`
type Put = { group: string; value: number; expected: number }
type Shown = { tone: string; title?: string; body?: string; undo?: () => void }

const landed = (put: Put, todayMicros = 4_000_000, previous = put.expected): GroupLimitChange => ({
  group: put.group,
  limitUsd: put.value,
  previous,
  todayMicros,
})

/** A fake API that keeps every call and answers each from `answer`; records applied and toasts. */
function fake(answer: (put: Put) => Promise<GroupLimitChange>, focus?: (group: string) => void) {
  const puts: Put[] = []
  const applied: [string, number, number | undefined][] = []
  const shown: Shown[] = []
  const removed: string[] = []
  const dependencies: GroupLimitDependencies = {
    setGroupLimit: (body) => {
      puts.push(body)
      return answer(body)
    },
    applied: (group, value, today) => applied.push([group, value, today]),
    toasts: {
      success: (toast) => {
        shown.push({
          tone: `success`,
          title: toast.title,
          body: toast.body,
          undo: toast.action?.onAction,
        })
        return toast.id ?? ``
      },
      error: (toast) => {
        shown.push({ tone: `error`, body: toast.body })
        return toast.id ?? ``
      },
      remove: (id) => void removed.push(String(id)),
    } as GroupLimitDependencies[`toasts`],
    focus,
  }
  return { puts, applied, shown, removed, limits: createGroupLimits(dependencies) }
}

/** Lets the promises an Undo starts settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe(`Limits' group daily limits`, () => {
  it(`saves over the limit shown, says so with today's spend, and Undo swaps the two numbers back after focusing the field`, async () => {
    const order: string[] = []
    const { puts, applied, shown, limits } = fake((put) => {
      order.push(`put ${put.value}`)
      return Promise.resolve(landed(put))
    }, (group) => order.push(`focus ${group}`))

    expect(await limits.change(GROUP, `Clients`, 50, 300)).toBeNull()
    expect(shown).toEqual([{
      tone: `success`,
      title: `Clients's daily limit set to $50.`,
      body: `$4.00 spent today.`,
      undo: shown[0].undo,
    }])
    shown[0].undo!()
    await settle()
    expect(order).toEqual([`put 50`, `focus ${GROUP}`, `put 300`])
    expect(puts).toEqual([
      { group: GROUP, value: 50, expected: 300 },
      { group: GROUP, value: 300, expected: 50 },
    ])
    expect(applied).toEqual([[GROUP, 50, 4_000_000], [GROUP, 300, 4_000_000]])
  })

  it(`says a limit at today's spend or of 0 starts nothing`, async () => {
    const { shown, limits } = fake((put) => Promise.resolve(landed(put, 5_000_000)))
    await limits.change(GROUP, `Clients`, 5, 300)
    await limits.change(GROUP, `Clients`, 0, 5)
    expect(shown.map((toast) => toast.body)).toEqual([
      LIMITS_TEXT.groupLimitAt,
      LIMITS_TEXT.groupLimitUnset,
    ])
  })

  it(`offers no Undo for a limit that was that number already`, async () => {
    const { shown, limits } = fake((put) => Promise.resolve(landed(put, 0, put.value)))
    await limits.change(GROUP, `Clients`, 50, 300)
    expect(shown[0].title).toBe(`Clients's daily limit is $50.`)
    expect(shown[0].undo).toBeUndefined()
  })

  it(`answers a 409 with the API's words and shows the limit now, raising no toast`, async () => {
    const message = `The group's daily limit changed since you opened this page. It's now $80.`
    const { applied, shown, limits } = fake(() =>
      Promise.reject(
        new RealtimeRequestError(`conflict`, message, {
          code: `GROUP_LIMIT_CHANGED`,
          current: 80,
        }, { reason: `GROUP_LIMIT_CHANGED` }),
      )
    )
    expect(await limits.change(GROUP, `Clients`, 50, 300)).toBe(message)
    expect(applied).toEqual([[GROUP, 80, undefined]])
    expect(shown).toEqual([])
  })

  it(`answers a failure that is no API refusal with its own words`, async () => {
    const { limits } = fake(() => Promise.reject(new TypeError(`fetch failed`)))
    expect(await limits.change(GROUP, `Clients`, 50, 300)).toBe(LIMITS_TEXT.groupLimitFailed)
  })

  it(`raises no toast for a save that lands after the page closed, and takes its toast away`, async () => {
    let resolve = (_: GroupLimitChange) => {}
    const { shown, removed, limits } = fake(() => new Promise((done) => resolve = done))
    const saving = limits.change(GROUP, `Clients`, 50, 300)
    limits.dispose()
    resolve(landed({ group: GROUP, value: 50, expected: 300 }))
    expect(await saving).toBeNull()
    expect(shown).toEqual([])
    expect(removed).toEqual([GROUP_LIMIT_TOAST])
  })
})

describe(`Limits' group daily limits over HTTP`, () => {
  it(`puts the confirmed limit into that group's row only, keeping its spend when none came`, () => {
    const other = { id: `other`, name: `Other`, limitUsd: 9, todayMicros: 1 }
    engineProjectsStore.groupLimits.value = [
      { id: GROUP, name: `Clients`, limitUsd: 300, todayMicros: 2 },
      other,
    ]
    groupLimitHttp.applied(GROUP, 50, 7)
    groupLimitHttp.applied(GROUP, 60)
    expect(engineProjectsStore.groupLimits.value).toEqual([
      { id: GROUP, name: `Clients`, limitUsd: 60, todayMicros: 7 },
      other,
    ])
    engineProjectsStore.reset()
  })
})
