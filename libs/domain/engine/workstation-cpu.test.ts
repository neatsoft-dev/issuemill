import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import {
  WORKSTATION_CPU_RETRY_EVENT,
  WORKSTATION_CPU_SET_EVENT,
  WorkstationCpu,
  WorkstationCpuRetryBody,
  workstationQuota,
} from "./+lib.ts"

const automatic = { selection: `automatic`, focus: 12.5, normal: 50, away: 100 } as const
const active = { onlineCpus: 8, paused: false, lastPercent: null, sessions: [`unlocked`] } as const

describe(`Workstation CPU settings`, () => {
  it(`accepts fractional percentages through 100 for every selection`, () => {
    for (const selection of [`automatic`, `focus`, `normal`, `away`]) {
      expect(WorkstationCpu.allows({ ...automatic, selection })).toBe(true)
    }
  })

  it(`requires every field and rejects unknown keys, Pause and unknown selections`, () => {
    for (const key of Object.keys(automatic)) {
      const input = { ...automatic }
      Reflect.deleteProperty(input, key)
      expect(WorkstationCpu.allows(input)).toBe(false)
    }
    const invalid = [{ group: 1 }, { other: true }, { selection: `pause` }, { selection: `idle` }]
    for (const extra of invalid) {
      expect(WorkstationCpu.allows({ ...automatic, ...extra })).toBe(false)
    }
  })

  it(`rejects invalid percentages in each mode`, () => {
    for (const key of [`focus`, `normal`, `away`]) {
      for (const value of [0, -1, NaN, Infinity, -Infinity, 100.01, `50`]) {
        expect(WorkstationCpu.allows({ ...automatic, [key]: value })).toBe(false)
      }
    }
  })

  it(`accepts only expected in a retry request and exports audit event names`, () => {
    expect(WORKSTATION_CPU_SET_EVENT).toBe(`engine.workstation_cpu_set`)
    expect(WORKSTATION_CPU_RETRY_EVENT).toBe(`engine.workstation_cpu_retry`)
    expect(WorkstationCpuRetryBody.allows({ expected: automatic })).toBe(true)
    for (
      const bad of [
        {},
        { expected: { ...automatic, focus: 0 } },
        { expected: automatic, command: `systemctl` },
        { expected: automatic, unit: `app-issuemill.slice` },
        { expected: automatic, slice: `other.slice` },
        { expected: automatic, value: automatic },
      ]
    ) {
      expect(WorkstationCpuRetryBody.allows(bad)).toBe(false)
    }
  })
})

describe(`Workstation quota`, () => {
  it(`scales the same percentage with online capacity without compounding or rounding`, () => {
    const first = workstationQuota(automatic, active)
    expect(first).toEqual({ percent: 50, cpus: 4 })
    expect(workstationQuota(automatic, { ...active, onlineCpus: 16, lastPercent: 50 }))
      .toEqual({ percent: 50, cpus: 8 })
    expect(workstationQuota({ ...automatic, normal: 6.25 }, active))
      .toEqual({ percent: 6.25, cpus: 0.5 })
  })

  it(`requires a positive safe integer count of online CPUs`, () => {
    for (const onlineCpus of [0, -1, 1.5, NaN, Infinity, 2 ** 53]) {
      expect(() => workstationQuota(automatic, { ...active, onlineCpus })).toThrow(RangeError)
    }
  })

  it(`rejects a percentage too small to represent as a positive quota`, () => {
    const tiny = { ...automatic, normal: Number.MIN_VALUE }
    expect(WorkstationCpu.allows(tiny)).toBe(true)
    expect(() => workstationQuota(tiny, active)).toThrow(RangeError)
  })

  it(`refuses invalid previous budgets when paused or unable to read sessions`, () => {
    for (const lastPercent of [0, -1, NaN, Infinity, -Infinity, 101]) {
      const state = { ...active, lastPercent }
      expect(() => workstationQuota(automatic, { ...state, paused: true })).toThrow(RangeError)
      expect(() => workstationQuota(automatic, { ...state, sessions: null })).toThrow(RangeError)
    }
  })

  it(`uses Normal for any unlocked desktop and Away after lock or logout`, () => {
    for (const sessions of [[`locked`, `unlocked`], [`unlocked`, `locked`]] as const) {
      expect(workstationQuota(automatic, { ...active, sessions })?.percent).toBe(50)
    }
    for (const sessions of [[`locked`, `locked`], []] as const) {
      expect(workstationQuota(automatic, { ...active, sessions })?.percent).toBe(100)
    }
  })

  it(`never raises the cap on an unreadable desktop or a failed session listing`, () => {
    for (const sessions of [null, [`locked`, `unknown`], [`unknown`, `unlocked`]] as const) {
      const state = { ...active, sessions }
      expect(workstationQuota(automatic, state)?.percent).toBe(50)
      expect(workstationQuota(automatic, { ...state, lastPercent: 80 })?.percent).toBe(50)
      const reversed = { ...automatic, away: 20 }
      expect(workstationQuota(reversed, { ...state, lastPercent: 20 })?.percent).toBe(20)
    }
  })

  it(`keeps each manual budget through lock changes and reevaluates on return to automatic`, () => {
    for (const selection of [`focus`, `normal`, `away`] as const) {
      const manual = { ...automatic, selection }
      for (const sessions of [[`unlocked`], [`locked`], [`unknown`], null] as const) {
        expect(workstationQuota(manual, { ...active, sessions, lastPercent: 10 })?.percent)
          .toBe(automatic[selection])
      }
      const resumed = { ...active, sessions: [], lastPercent: manual[selection] }
      expect(workstationQuota(automatic, resumed)?.percent).toBe(100)
    }
  })

  it(`holds the last percentage through edits and lock changes while paused`, () => {
    const edited = { ...automatic, selection: `focus`, focus: 75 } as const
    const paused = { ...active, paused: true, lastPercent: 25 }
    expect(workstationQuota(edited, paused)).toEqual({ percent: 25, cpus: 2 })
    expect(workstationQuota(automatic, { ...paused, sessions: [`locked`] })?.percent).toBe(25)
    expect(workstationQuota(automatic, { ...paused, lastPercent: null })).toBeNull()
  })
})
