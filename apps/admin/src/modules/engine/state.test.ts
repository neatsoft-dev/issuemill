import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineOverview } from "@domain/engine"
import type { AdminFetch } from "../../state.ts"
import { createEngineState } from "./state.ts"

const OVERVIEW = { now: `2026-11-12T10:00:00.000Z`, empty: true } as EngineOverview

describe(`engine admin state`, () => {
  it(`reads the overview from the admin route, and keeps it when a later read fails`, async () => {
    const paths: string[] = []
    const answers = [
      { ok: true, data: OVERVIEW },
      { ok: false, status: 500, error: { message: `Server error` } },
    ]
    const request = ((path: string) => {
      paths.push(path)
      return Promise.resolve(answers.shift())
    }) as unknown as AdminFetch
    const state = createEngineState(request)
    await state.refresh()
    expect(state.read.value).toEqual({ overview: OVERVIEW, error: null })
    await state.refresh()
    expect(state.read.value).toEqual({ overview: OVERVIEW, error: `Server error` })
    expect(paths).toEqual([`/api/admin/engine/overview`, `/api/admin/engine/overview`])
  })
})
