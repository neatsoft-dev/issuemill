import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { asIs, canonOf } from "./aliases.ts"
import { anyIssueClosed, requeueReason, requeueWaiting, type Rows } from "./build.ts"
import { ownerChanged } from "./owner-change.ts"
import { ghCli } from "./github.ts"
import { mergedReferenceNote } from "./referenced.ts"
import { type QueueItem, QueueStatus } from "./queue.ts"
import { CLAIM_READ_MS } from "./stale.ts"
import { fakeGh } from "./testing/fake-gh.ts"
import { item } from "./testing/inputs.ts"
import { issue } from "./testing/sample.ts"
import { deferBlockedWakes } from "./tick.ts"
import { applyWakes, bumpWakes, WakeKind, type Wakes } from "./wakes.ts"

const REF = `acme/seed#1`
const BLOCKER = `acme/oko#9`
const other = `acme/seed#2`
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
      github,
    )
  return { fake, pass, rows, row, github }
}

const removal = {
  ...event(`Acme`),
  blockingIssue: { number: 9, repository: { nameWithOwner: `acme/oko` } },
}

Deno.test(`#3043 the owner's removal wakes an issue even without an updated timestamp`, async () => {
  for (const at of [BEFORE, WRITTEN.toISOString(), LATER]) {
    const { fake, pass, row, rows } = setup({}, at)
    fake.views.set(REF, fake.view(issue(1), `acme/seed`))
    fake.changes.set(REF, { events: [removal] })
    await pass()
    expect(row.status).toBe(QueueStatus.Queued)
    expect(row.waitsOn).toEqual([])
    expect(rows.changed.has(REF)).toBe(true)
    expect(fake.calls[0].join(` `)).toContain(`blockingIssue`)
  }
})

Deno.test(`#3043 only the removed blocker goes and live declarations stay`, async () => {
  for (const hold of [other, JSR, `not before 2030-01-01`, `body`, `link`, `readded`]) {
    const stored = [other, JSR, `not before 2030-01-01`].includes(hold)
    const { fake, pass, row, rows } = setup({ waitsOn: stored ? [BLOCKER, hold] : [BLOCKER] })
    fake.changes.set(REF, { events: [removal] })
    fake.views.set(REF, {
      ...fake.view(issue(1), `acme/seed`),
      body: hold === `body` ? `Needs first: #2` : ``,
    })
    if (hold === `link` || hold === `readded`) {
      const repo = hold === `link` ? `acme/seed` : `acme/oko`
      fake.blockedBy.set(REF, [{
        repository_url: `https://api.github.com/repos/${repo}`,
        number: hold === `link` ? 2 : 9,
        state: `open`,
      }])
    }
    await pass()
    expect(row.status).toBe(QueueStatus.Waiting)
    expect(row.waitsOn).toEqual([stored ? hold : hold === `readded` ? BLOCKER : other])
    expect(rows.changed.has(REF)).toBe(hold !== `readded`)
  }
})

Deno.test(`#3043 only a matching owner removal after the write with readable blockers counts`, async () => {
  const changes = [
    { actor: by(`mallory`) },
    { actor: null },
    { blockingIssue: null },
    { blockingIssue: { ...removal.blockingIssue, number: 8 } },
    { createdAt: BEFORE },
    { createdAt: WRITTEN.toISOString() },
    { failed: `view` },
    { failed: `links` },
    { failed: `timeline` },
  ]
  for (const change of changes) {
    const { fake, pass, row } = setup()
    fake.changes.set(REF, { events: [{ ...removal, ...change }] })
    if (change.failed !== `view`) fake.views.set(REF, fake.view(issue(1), `acme/seed`))
    if (change.failed === `links`) fake.failing.add(`blocked_by ${REF}`)
    if (change.failed === `timeline`) fake.failing.add(REF)
    await pass()
    expect(row.status).toBe(QueueStatus.Waiting)
    expect(row.waitsOn).toEqual([BLOCKER])
  }
})

Deno.test(`#3043 unchanged dependency checks rotate past failures and duplicate waits`, async () => {
  const { fake, github, rows, row } = setup({ waitsOn: [BLOCKER, BLOCKER] })
  fake.failing.add(REF)
  const issues = [1, 2, 3, 4, 5].map((n) => ({ ...issue(n), updatedAt: BEFORE }))
  for (const listed of issues.slice(1)) {
    const ref = `acme/seed#${listed.number}`
    rows.items.set(ref, { ...row, issue: ref })
    fake.changes.set(ref, { events: [removal] })
    fake.views.set(ref, fake.view(listed, `acme/seed`))
  }
  for (let i = 0; i < issues.length; i++) {
    fake.calls.length = 0
    await requeueWaiting(rows, null, [{ repo: `acme/seed`, issues }], new Map(), NOW, github)
    expect(fake.calls.length).toBeLessThanOrEqual(3)
    expect(rows.changed.size).toBe(i)
  }
  expect(row.status).toBe(QueueStatus.Waiting)
})

const alias = canonOf(new Map([[`acme/old`, `acme/oko`]]))

Deno.test(`#3043 focus keeps only the closed hold for releaseWaiting after the latest owner removal`, async () => {
  const { fake, github, rows, row } = setup({ waitsOn: [BLOCKER, other] })
  fake.views.set(REF, fake.view(issue(1), `acme/seed`))
  fake.changes.set(REF, {
    events: [
      { ...removal, createdAt: LATER },
      { ...removal, actor: null },
    ],
  })
  const issues = [{ ...issue(1), updatedAt: BEFORE }]
  const states = new Map([[other, { open: false, title: null }]])
  await requeueWaiting(rows, states, [{ repo: `acme/seed`, issues }], new Map(), NOW, github, [
    `acme/seed`,
  ])
  expect(row.status).toBe(QueueStatus.Waiting)
  expect(row.waitsOn).toEqual([other])
  expect(rows.changed.has(REF)).toBe(true)
})

for (const actor of [by(`mallory`), null]) {
  for (const createdAt of [AFTER, LATER]) {
    Deno.test(`#3043 a tied or later removal by ${actor?.login ?? `an unknown actor`} at ${createdAt} blocks release`, async () => {
      const { fake, github, rows, row } = setup({}, BEFORE)
      const blockingIssue = { number: 9, repository: { nameWithOwner: `Acme/Old` } }
      fake.views.set(REF, fake.view(issue(1), `acme/seed`))
      fake.changes.set(REF, { events: [{ actor, createdAt, blockingIssue }, removal] })
      const issues = [{ ...issue(1), updatedAt: BEFORE }]
      await requeueWaiting(
        rows,
        null,
        [{ repo: `acme/seed`, issues }],
        new Map(),
        NOW,
        github,
        [],
        alias,
      )
      expect(row.status).toBe(QueueStatus.Waiting)
      expect(row.waitsOn).toEqual([BLOCKER])
    })
  }
}

Deno.test(`#3043 a cached owner removal cannot clear a re-added link removed by someone else`, async () => {
  const { fake, pass, row } = setup({}, BEFORE)
  fake.views.set(REF, fake.view(issue(1), `acme/seed`))
  fake.changes.set(REF, { events: [removal] })
  fake.blockedBy.set(REF, [{
    repository_url: `https://api.github.com/repos/acme/oko`,
    number: 9,
    state: `open`,
  }])
  await pass()
  expect(row.status).toBe(QueueStatus.Waiting)
  fake.blockedBy.delete(REF)
  fake.failing.add(REF)
  await pass()
  expect(row.status).toBe(QueueStatus.Waiting)
  fake.failing.delete(REF)
  fake.changes.set(REF, { events: [removal, { ...removal, actor: null, createdAt: LATER }] })
  await pass()
  expect(row.status).toBe(QueueStatus.Waiting)
})

for (const condition of [JSR, `not before 2026-01-01`]) {
  Deno.test(`#3043 ${condition} waits across passes until the other blocker closes`, async () => {
    const { fake, pass, row } = setup({ waitsOn: [BLOCKER, other, condition] }, BEFORE)
    fake.views.set(REF, fake.view(issue(1), `acme/seed`))
    fake.views.set(other, { ...fake.view(issue(2), `acme/seed`), state: `CLOSED` })
    fake.changes.set(REF, { events: [removal] })
    for (const open of [true, true, undefined, false]) {
      const states = open === undefined ? new Map() : new Map([[other, { open }]])
      await pass({ states, published: [JSR] })
      expect(row.status).toBe(open === false ? QueueStatus.Queued : QueueStatus.Waiting)
      expect(row.waitsOn).toEqual(open === false ? [] : [other, condition])
    }
  })
}

Deno.test(`#3043 the live wake bumps pins only once the other blocker closes`, async () => {
  const { fake, github, row, rows } = setup({ waitsOn: [BLOCKER, other, JSR] }, BEFORE)
  fake.views.set(REF, fake.view(issue(1), `acme/seed`))
  fake.changes.set(REF, { events: [removal] })
  const bumps: string[] = []
  for (const open of [true, false]) {
    const wakes: Wakes = {
      published: new Map([[JSR, JSR]]),
      unsettled: new Set(),
      lines: [],
      woken: new Map([[REF, {
        ...row,
        kind: WakeKind.Jsr,
        after: false,
        why: `published`,
        bump: [JSR],
      }]]),
    }
    const states = new Map([[other, { open, title: null }]])
    const issues = [{ ...issue(1), updatedAt: BEFORE }]
    await requeueWaiting(
      rows,
      states,
      [{ repo: `acme/seed`, issues }],
      wakes.published,
      NOW,
      github,
      [
        `acme/seed`,
      ],
    )
    deferBlockedWakes(rows, wakes, states)
    await bumpWakes(wakes, new Set([`seed`]), (_, refs) => {
      bumps.push(...refs)
      return Promise.resolve(`bumped`)
    })
    applyWakes(rows, wakes)
    expect(row.status).toBe(open ? QueueStatus.Waiting : QueueStatus.Queued)
    expect(bumps).toEqual(open ? [] : [JSR])
  }
  expect(row.reason).toContain(`bumped`)
})

for (const hold of [other, JSR, `not before 2026-01-01`]) {
  Deno.test(`#3043 removing a blocker wakes both queues when ${hold} is satisfied`, async () => {
    const { fake, github, pass, row } = setup({ waitsOn: [BLOCKER, hold] }, BEFORE)
    fake.views.set(REF, fake.view(issue(1), `acme/seed`))
    fake.views.set(other, { ...fake.view(issue(2), `acme/seed`), state: `CLOSED` })
    fake.changes.set(REF, { events: [removal] })
    const changed = ownerChanged(
      github,
      new Map([[REF, Date.parse(BEFORE)]]),
      NOW,
      () => {},
      [row],
      asIs,
      `held`,
    )
    const reason = await requeueReason(
      anyIssueClosed(github),
      row,
      changed,
      new Map([[JSR, JSR]]),
      NOW,
    )
    expect(row.waitsOn).toEqual([BLOCKER, hold])
    await pass({ states: new Map([[other, { open: false }]]), published: [JSR] })
    expect([typeof reason, row.status]).toEqual([`string`, QueueStatus.Queued])
  })
}

Deno.test(`an unchanged issue without dependencies asks GitHub nothing`, async () => {
  for (const at of [WRITTEN.toISOString(), `garbage`]) {
    const { fake, pass } = setup({ waitsOn: [] }, at)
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
  "title or label change": { events: [event(`acme`), event(`mallory`)] },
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

Deno.test(`a stranger's comment leaves closed blockers to wake the row`, async () => {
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
