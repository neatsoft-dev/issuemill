import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { EngineOverview, EngineRunPage } from "@domain/engine"
import type { AdminFetch } from "../../state.ts"
import { createEngineRunState, createEngineState } from "./state.ts"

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

const A = `01a1cd00-0000-7000-8000-00000000000a`
const B = `01a1cd00-0000-7000-8000-00000000000b`
const RUN = { id: A, now: `2026-11-12T10:00:00.000Z` } as EngineRunPage

/** A request whose answers wait until the test settles them, in any order. */
function pendingRequest() {
  const pending: { path: string; settle: (answer: unknown) => void }[] = []
  const request =
    ((path: string) =>
      new Promise((settle) => pending.push({ path, settle }))) as unknown as AdminFetch
  return { request, pending }
}

describe(`engine admin run state`, () => {
  it(`reads the run from the admin route, and keeps it when a later read fails`, async () => {
    const { request, pending } = pendingRequest()
    const state = createEngineRunState(request)
    const first = state.load(A)
    pending[0].settle({ ok: true, data: RUN })
    await first
    expect(state.read.value).toEqual({ id: A, run: RUN, error: null, missing: false })
    const second = state.load(A)
    pending[1].settle({ ok: false, status: 500, error: { message: `Server error` } })
    await second
    expect(state.read.value).toEqual({ id: A, run: RUN, error: `Server error`, missing: false })
    expect(pending.map((p) => p.path)).toEqual([
      `/api/admin/engine/runs/${A}`,
      `/api/admin/engine/runs/${A}`,
    ])
  })

  it(`records a 404 as a run the mirror does not hold`, async () => {
    const { request, pending } = pendingRequest()
    const state = createEngineRunState(request)
    const load = state.load(A)
    pending[0].settle({ ok: false, status: 404, error: { message: `No such run` } })
    await load
    expect(state.read.value).toEqual({ id: A, run: null, error: null, missing: true })
  })

  it(`drops the answer for a run the person already left for another`, async () => {
    const { request, pending } = pendingRequest()
    const state = createEngineRunState(request)
    const first = state.load(A)
    const second = state.load(B)
    pending[0].settle({ ok: true, data: RUN })
    await first
    expect(state.read.value).toEqual({ id: B, run: null, error: null, missing: false })
    pending[1].settle({ ok: true, data: { ...RUN, id: B } })
    await second
    expect(state.read.value.run?.id).toBe(B)
  })
})
