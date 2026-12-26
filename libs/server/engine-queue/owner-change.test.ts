import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { requeueWaiting, type Rows } from "./build.ts"
import { ghCli } from "./github.ts"
import { mergedReferenceNote } from "./referenced.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { CLAIM_READ_MS } from "./stale.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { item } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"

const REF = `acme/seed#1`
const BLOCKER = `acme/oko#9`
const NOW = new Date(`2026-11-12T05:00:00Z`)
const WRITTEN = new Date(`2026-11-12T04:00:00Z`)
const BEFORE = `2026-11-12T03:00:00Z`
const AFTER = `2026-11-12T04:10:00Z`
const LATER = `2026-11-12T04:20:00Z`
const JSR = `jsr:@acme/lib@1.0.0`
const CHANGED = `queued ${REF} again: its issue changed`

const by = (login: string | null) => login === null ? null : { login }
const comment = (login: string | null, createdAt = AFTER) => ({
  createdAt,
  author: by(login),
  lastEditedAt: null,
  editor: null,
})
const event = (login: string | null) => ({ createdAt: AFTER, actor: by(login) })

function setup(over: Partial<QueueItem> = {}, updatedAt = LATER) {
  const fake = fakeGh()
  const github = ghCli(fake.exec)
  const row = item(REF, {
    status: QueueStatus.Waiting,
    waitsOn: [BLOCKER],
    updatedAt: WRITTEN,
    ...over,
  })
  const rows: Rows = { items: new Map([[REF, row]]), changed: new Set(), handoffGone: new Set() }
  /** One pass at `now`, the issue listed as updated at `at`, with every blocker open. */
  const pass = (
    { at = updatedAt, now = NOW, published = [] as string[], states = new Map() } = {},
  ) =>
    requeueWaiting(
      rows,
      states,
      [{ repo: `acme/seed`, issues: [{ ...issue(1), updatedAt: at }] }],
      new Map(published.map((ref) => [ref, ref])),
      now,
      new Map(),
      github,
    )
  return { fake, pass }
}

Deno.test(`an issue not updated since its row's write asks GitHub nothing`, async () => {
  for (const at of [WRITTEN.toISOString(), `garbage`]) {
    const { fake, pass } = setup({}, at)
    fake.changes.set(REF, { comments: [comment(`acme`)] })
    expect(await pass()).toEqual([])
    expect(fake.calls).toEqual([])
  }
})

Deno.test(`a row with no write time asks GitHub nothing about who changed its issue`, async () => {
  const { fake, pass } = setup({ updatedAt: null })
  fake.changes.set(REF, { comments: [comment(`acme`)] })
  expect(await pass()).toEqual([])
  expect(fake.calls).toEqual([])
})

const IGNORED = {
  "a stranger's comment": { comments: [comment(`mallory`)] },
  "a comment of a deleted account": { comments: [comment(null)] },
  "a stranger's edit of the owner's comment": {
    comments: [{ ...comment(`acme`, BEFORE), lastEditedAt: AFTER, editor: by(`mallory`) }],
  },
  "a stranger's label or title change": { events: [event(`mallory`), event(null)] },
  "a stranger's body edit": { lastEditedAt: AFTER, editor: by(`mallory`) },
  "a cross-reference, which is not listed": {},
  "the owner's older comment and a stranger's newer one": {
    comments: [comment(`acme`, BEFORE), comment(`mallory`)],
  },
}

for (const [what, changes] of Object.entries(IGNORED)) {
  Deno.test(`a waiting item keeps waiting after ${what}`, async () => {
    const { fake, pass } = setup()
    fake.changes.set(REF, changes)
    expect(await pass()).toEqual([])
  })
}

const OWNERS = {
  "comment": { comments: [comment(`Acme`)] },
  "edit of his comment": {
    comments: [{ ...comment(`acme`, BEFORE), lastEditedAt: AFTER, editor: by(`acme`) }],
  },
  "body edit": { lastEditedAt: AFTER, editor: by(`acme`) },
  "title, label or blocked-by change": { events: [event(`acme`), event(`mallory`)] },
}

for (const [what, changes] of Object.entries(OWNERS)) {
  Deno.test(`a waiting item is queued again after the owner's ${what}`, async () => {
    const { fake, pass } = setup()
    fake.changes.set(REF, changes)
    expect(await pass()).toEqual([CHANGED])
  })
}

Deno.test(`the owner's changes are read with every kind of event, comments apart`, async () => {
  const { fake, pass } = setup()
  await pass()
  const query = fake.calls[0]?.find((arg) => arg.startsWith(`query=`))
  for (
    const type of [`LABELED_EVENT`, `UNLABELED_EVENT`, `RENAMED_TITLE_EVENT`, `BLOCKED_BY_REMOVED`]
  ) expect(query).toContain(type)
  expect(query).toContain(`comments: timelineItems(itemTypes: [ISSUE_COMMENT], last: 100)`)
})

Deno.test(`an unpublished JSR version outlasts the owner's comment, not his label change`, async () => {
  const said = setup({ waitsOn: [JSR] })
  said.fake.changes.set(REF, { comments: [comment(`acme`)] })
  expect(await said.pass()).toEqual([])
  const labelled = setup({ waitsOn: [JSR] })
  labelled.fake.changes.set(REF, { comments: [comment(`acme`)], events: [event(`acme`)] })
  expect(await labelled.pass()).toEqual([CHANGED])
})

Deno.test(`the owner's comment wakes a row whose JSR version is published`, async () => {
  const { fake, pass } = setup({ waitsOn: [JSR] })
  fake.changes.set(REF, { comments: [comment(`acme`)] })
  expect(await pass({ published: [JSR] })).toEqual([CHANGED])
})

Deno.test(`a stranger's comment leaves the 24-hour rule and closed blockers to wake the row`, async () => {
  const unnamed = setup({ waitsOn: [] })
  unnamed.fake.changes.set(REF, { comments: [comment(`mallory`)] })
  expect(await unnamed.pass({ now: new Date(`2026-11-13T04:00:00Z`) })).toEqual([
    `queued ${REF} again: it named nothing it waits on for 24 hours`,
  ])
  const blocked = setup()
  blocked.fake.changes.set(REF, { comments: [comment(`mallory`)] })
  const states = new Map([[BLOCKER, { open: false, title: null, updatedAt: AFTER }]])
  expect(await blocked.pass({ states })).toEqual([
    `queued ${REF} again: every issue it waits on is closed`,
  ])
})

Deno.test(`a failed read keeps the row waiting, says so, and the next pass reads again`, async () => {
  const { fake, pass } = setup()
  fake.changes.set(REF, { comments: [comment(`acme`)] })
  fake.failing.add(REF)
  expect(await pass()).toEqual([
    `owner changes of ${REF} not read: gh api graphql failed: HTTP 502`,
  ])
  fake.failing.delete(REF)
  expect(await pass()).toEqual([CHANGED])
})

Deno.test(`a failed read leaves the 24-hour rule to wake the row`, async () => {
  const { fake, pass } = setup({ waitsOn: [] })
  fake.failing.add(REF)
  expect(await pass({ now: new Date(`2026-11-13T04:00:00Z`) })).toEqual([
    `owner changes of ${REF} not read: gh api graphql failed: HTTP 502`,
    `queued ${REF} again: it named nothing it waits on for 24 hours`,
  ])
})

Deno.test(`an issue not updated since the last read is not read again for an hour`, async () => {
  const { fake, pass } = setup()
  fake.changes.set(REF, { comments: [comment(`mallory`)] })
  await pass()
  await pass({ now: new Date(NOW.getTime() + CLAIM_READ_MS - 1) })
  expect(fake.calls.length).toBe(1)
  await pass({ now: new Date(NOW.getTime() + CLAIM_READ_MS) })
  expect(fake.calls.length).toBe(2)
})

Deno.test(`an issue updated since the last read is read again and wakes on the owner's comment`, async () => {
  const { fake, pass } = setup()
  fake.changes.set(REF, { comments: [comment(`mallory`)] })
  await pass()
  fake.changes.set(REF, { comments: [comment(`mallory`), comment(`acme`)] })
  expect(await pass({ at: `2026-11-12T04:30:00Z` })).toEqual([CHANGED])
  expect(fake.calls.length).toBe(2)
})

/** A merged pull request: its repository, number and author. */
type Source = [repo: string, number: number, author: string | null]

/** The note for `acme/ledger#410`, referenced by the merged pull requests `sources`. */
async function noteFor(...sources: Source[]) {
  const fake = fakeGh()
  fake.references.set(
    `acme/ledger#410`,
    sources.map(([nameWithOwner, number, author]) => ({
      merged: true,
      number,
      author: by(author),
      repository: { nameWithOwner },
    })),
  )
  return (await mergedReferenceNote(ghCli(fake.exec), `acme/ledger#410`)).note
}

Deno.test(`a merged PR is named only when the owner wrote it in his own repository`, async () => {
  expect(await noteFor([`acme/ledger`, 1, `acme`])).toBe(`a merged PR references it: acme/ledger#1`)
  expect(await noteFor([`acme/ledger`, 1, `mallory`])).toBeNull()
  expect(await noteFor([`mallory/ledger`, 1, `acme`])).toBeNull()
  expect(await noteFor([`acme/ledger`, 1, null])).toBeNull()
})

Deno.test(`strangers' merged PRs sorted first do not push out the owner's`, async () => {
  const strangers = [1, 2, 3, 4, 5, 6].map((n): Source => [`acme/ledger`, n, `mallory`])
  expect(await noteFor(...strangers, [`acme/ledger`, 7, `acme`]))
    .toBe(`a merged PR references it: acme/ledger#7`)
})
