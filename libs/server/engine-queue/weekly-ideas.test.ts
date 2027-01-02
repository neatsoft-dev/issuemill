import "../engine-settings/testing.ts"
import { expect } from "@std/expect"
import { ERROR_MAX } from "./answered.ts"
import { ghCli } from "./github.ts"
import { fakeGh, type View } from "./testing/fake-gh.ts"
import {
  APPROVED_PRIORITY,
  type PendingWeeklyIdea,
  syncWeeklyIdeaLabels,
  type WeeklyIdeaSyncResult,
  type WeeklyIdeaSyncStore,
} from "./weekly-ideas.ts"

const OWNER = `acme`
const REF = `acme/shop#42`
const DECIDED_AT = new Date(`2027-01-01T12:00:00.000Z`)

function view(labels: string[], author = OWNER): View {
  return {
    number: 42,
    title: `Low priority idea`,
    author: { login: author },
    labels: labels.map((name) => ({ name })),
    milestone: null,
    createdAt: `2026-12-01T00:00:00.000Z`,
    updatedAt: `2026-12-01T00:00:00.000Z`,
    state: `OPEN`,
    body: `Idea details`,
    comments: [],
    url: `https://github.com/acme/shop/issues/42`,
  }
}

function pendingIdea(overrides: Partial<PendingWeeklyIdea> = {}): PendingWeeklyIdea {
  return {
    id: `01940000-0000-7000-8000-000000000001`,
    issue: REF,
    priority: `p4-low`,
    decidedAt: DECIDED_AT,
    syncAction: `approve`,
    ...overrides,
  }
}

function memoryStore(
  rows: PendingWeeklyIdea[],
  accepted: () => boolean = () => true,
): { store: WeeklyIdeaSyncStore; recorded: WeeklyIdeaSyncResult[] } {
  const recorded: WeeklyIdeaSyncResult[] = []
  return {
    recorded,
    store: {
      pending: () => Promise.resolve(rows),
      record: (result) => {
        if (!accepted()) return Promise.resolve(false)
        recorded.push(result)
        return Promise.resolve(true)
      },
    },
  }
}

function editCalls(calls: string[][]): string[][] {
  return calls.filter((call) => call[0] === `gh` && call[1] === `issue` && call[2] === `edit`)
}

Deno.test(`no pending weekly ideas makes zero GitHub calls and zero updates`, async () => {
  const fake = fakeGh()
  const { store, recorded } = memoryStore([])
  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })
  expect(results).toEqual([])
  expect(recorded).toEqual([])
  expect(fake.calls).toEqual([])
})

Deno.test(`approve swaps p4-low to p3-medium by adding before removing`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`]))
  const { store, recorded } = memoryStore([pendingIdea()])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--add-label`, APPROVED_PRIORITY],
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, `p4-low`],
  ])
  expect(fake.views.get(REF)?.labels.map(({ name }) => name)).toEqual([APPROVED_PRIORITY])
  expect(results).toEqual([{
    id: pendingIdea().id,
    issue: REF,
    action: `approve`,
    decidedAt: DECIDED_AT,
    status: `applied`,
    error: null,
  }])
  expect(recorded).toEqual(results)
})

Deno.test(`approve swaps p5-someday to p3-medium`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p5-someday`]))
  const { store } = memoryStore([pendingIdea({ priority: `p5-someday` })])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--add-label`, APPROVED_PRIORITY],
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, `p5-someday`],
  ])
  expect(fake.views.get(REF)?.labels.map(({ name }) => name)).toEqual([APPROVED_PRIORITY])
  expect(results[0].status).toBe(`applied`)
})

Deno.test(`approve removes both p4-low and p5-someday when an issue carries both`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`, `p5-someday`, `bug`]))
  const { store } = memoryStore([pendingIdea({ priority: `p4-low` })])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--add-label`, APPROVED_PRIORITY],
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, `p4-low`],
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, `p5-someday`],
  ])
  expect(fake.views.get(REF)?.labels.map(({ name }) => name)).toEqual([`bug`, APPROVED_PRIORITY])
  expect(results[0].status).toBe(`applied`)
})

Deno.test(`approve is a write no-op when the issue already carries only p3-medium`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([APPROVED_PRIORITY]))
  const { store, recorded } = memoryStore([pendingIdea()])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([])
  expect(results[0].status).toBe(`applied`)
  expect(recorded[0].error).toBeNull()
})

Deno.test(`approve retry removes remaining low priority without re-adding p3-medium`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([APPROVED_PRIORITY, `p4-low`]))
  const { store } = memoryStore([pendingIdea()])

  await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, `p4-low`],
  ])
})

Deno.test(`undo_approve restores the original priority before removing p3-medium`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([APPROVED_PRIORITY]))
  const { store } = memoryStore([
    pendingIdea({
      priority: `p5-someday`,
      decidedAt: null,
      syncAction: `undo_approve`,
    }),
  ])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--add-label`, `p5-someday`],
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, APPROVED_PRIORITY],
  ])
  expect(fake.views.get(REF)?.labels.map(({ name }) => name)).toEqual([`p5-someday`])
  expect(results[0].status).toBe(`applied`)
})

Deno.test(`undo_approve is a write no-op when already restored`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`]))
  const { store } = memoryStore([
    pendingIdea({
      priority: `p4-low`,
      decidedAt: null,
      syncAction: `undo_approve`,
    }),
  ])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([])
  expect(results[0].status).toBe(`applied`)
})

Deno.test(`undo_approve retry removes p3-medium without re-adding original priority`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`, APPROVED_PRIORITY]))
  const { store } = memoryStore([
    pendingIdea({
      priority: `p4-low`,
      decidedAt: null,
      syncAction: `undo_approve`,
    }),
  ])

  await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([
    [`gh`, `issue`, `edit`, `42`, `-R`, `acme/shop`, `--remove-label`, APPROVED_PRIORITY],
  ])
})

Deno.test(`GitHub refusal on approve records a scrubbed single-line error capped at ERROR_MAX`, async () => {
  const secret = `ghp_` + `a1b2c3d4e5f6`.repeat(3)
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`]))
  const inner = ghCli(fake.exec)
  const failing = {
    ...inner,
    addLabel: () =>
      Promise.reject(new Error(`failed\nAuthorization: Bearer ${secret} ` + `x`.repeat(400))),
  }
  const { store, recorded } = memoryStore([pendingIdea()])

  const results = await syncWeeklyIdeaLabels(store, failing, { owner: OWNER })

  expect(results[0].status).toBe(`failed`)
  expect(recorded[0].error).not.toBeNull()
  expect(recorded[0].error!).not.toContain(secret)
  expect(recorded[0].error!).not.toContain(`\n`)
  expect(recorded[0].error!.length).toBeLessThanOrEqual(ERROR_MAX)
})

Deno.test(`GitHub refusal on undo_approve records failed status and error`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([APPROVED_PRIORITY]))
  fake.refused.add(`label ${REF}`)
  const { store, recorded } = memoryStore([
    pendingIdea({ decidedAt: null, syncAction: `undo_approve` }),
  ])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(results[0].status).toBe(`failed`)
  expect(recorded[0].error).toContain(`gh issue edit failed: GitHub refused`)
})

Deno.test(`outside-author issue is refused without label writes and marks failed`, async () => {
  const fake = fakeGh()
  fake.views.set(REF, view([`p4-low`], `stranger`))
  const { store, recorded } = memoryStore([pendingIdea()])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(editCalls(fake.calls)).toEqual([])
  expect(results[0].status).toBe(`failed`)
  expect(recorded[0].error).toContain(`not authored by ${OWNER}`)
})

Deno.test(`one failing row does not block subsequent pending rows`, async () => {
  const fake = fakeGh()
  const ref2 = `acme/shop#43`
  fake.views.set(REF, view([`p4-low`]))
  fake.refused.add(`label ${REF}`)
  fake.views.set(ref2, {
    ...view([`p4-low`]),
    number: 43,
    url: `https://github.com/acme/shop/issues/43`,
  })
  const row1 = pendingIdea({ id: `01940000-0000-7000-8000-000000000001`, issue: REF })
  const row2 = pendingIdea({ id: `01940000-0000-7000-8000-000000000002`, issue: ref2 })
  const { store, recorded } = memoryStore([row1, row2])

  const results = await syncWeeklyIdeaLabels(store, ghCli(fake.exec), { owner: OWNER })

  expect(results.map((r) => [r.id, r.status])).toEqual([
    [row1.id, `failed`],
    [row2.id, `applied`],
  ])
  expect(recorded).toHaveLength(2)
  expect(fake.views.get(ref2)?.labels.map(({ name }) => name)).toEqual([APPROVED_PRIORITY])
})
