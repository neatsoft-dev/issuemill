import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { SecretScan } from "@server/engine-pushes/+lib.ts"
import { ghCli } from "./github.ts"
import {
  fileNotes,
  noteMarker,
  type NoteStore,
  noteTitle,
  type PendingNote,
} from "./owner-notes.ts"
import { type FakeGh, fakeGh } from "./testing/fake-gh.ts"

const REPO = `acme/seed`
const ID = `019a0000-0000-7000-8000-000000000001`

/** A note `Add X` on a decision of `seed` with no issue. */
const pendingNote = (change: Partial<PendingNote> = {}): PendingNote => ({
  id: ID,
  project: `seed`,
  option: null,
  note: `Add X`,
  question: `Ship v2?\nOr wait?`,
  context: ``,
  answeredAt: new Date(`2026-11-19T09:00:00.000Z`),
  ...change,
})

/** A store over a list: `filed` holds the marked ids, `gone` the ids undone after the read. */
function memoryStore(notes: PendingNote[]) {
  const filed = new Set<string>()
  const gone = new Set<string>()
  const store: NoteStore = {
    pending: () => Promise.resolve(notes.filter((note) => !filed.has(note.id))),
    async locked(id, file) {
      if (filed.has(id) || gone.has(id)) return false
      if (await file()) filed.add(id)
      return true
    },
  }
  return { store, filed, gone }
}

/** A fake `gh` whose body search in {@link REPO} finds `hits`, numbering created issues from 1. */
function gitHub(hits: unknown[] = []): FakeGh {
  const gh = fakeGh()
  gh.stepHits.set(REPO, hits)
  return gh
}

const clean: SecretScan = () => Promise.resolve(true)

/** The `gh issue create` commands sent. */
const creates = (gh: FakeGh) =>
  gh.calls.filter((argv) => argv[1] === `issue` && argv[2] === `create`)

/** The body of the `n`th create. */
const bodyOf = (gh: FakeGh, n = 0) => creates(gh)[n][creates(gh)[n].indexOf(`--body`) + 1]

Deno.test(`a note on an ask with no issue is filed with its labels, quoted and marked`, async () => {
  const gh = gitHub()
  const { store, filed } = memoryStore([pendingNote()])
  const lines = await fileNotes(store, ghCli(gh.exec), clean)
  expect(lines).toEqual([`filed the owner's note ${ID} as ${REPO}#1`])
  expect(creates(gh)).toEqual([[
    `gh`,
    `issue`,
    `create`,
    `-R`,
    REPO,
    `--title`,
    `Ship v2?`,
    `--body`,
    `<!-- agent -->\n<!-- issue-origin {"v":1,"provider":"unknown","model":"unknown","effort":"unknown","actor":"issuemill","trigger":"owner-request","why":"The owner left a note on the dashboard."} -->\n\nAsked for by the owner, 2026-11-19, on the run dashboard.\n\n> Add X\n\nThe question it answers:\n\n> Ship v2?\n> Or wait?\n\n${
      noteMarker(ID)
    }\n`,
    `--label`,
    `p2-high`,
    `--label`,
    `enhancement`,
    `--label`,
    `origin-owner`,
  ]])
  expect(gh.calls[2]).toContain(`"${ID}" in:body`)
  expect(filed.has(ID)).toBe(true)
})

Deno.test(`a picked option is kept beside the note, and the context is quoted`, async () => {
  const gh = gitHub()
  const { store } = memoryStore([pendingNote({ option: `Ship it`, context: `  Seed v2.\n` })])
  await fileNotes(store, ghCli(gh.exec), clean)
  expect(bodyOf(gh)).toContain(`> Picked "Ship it".\n>\n> Add X\n\n`)
  expect(bodyOf(gh)).toContain(`Context:\n\n> Seed v2.\n\n${noteMarker(ID)}`)
})

Deno.test(`a 2000-character note files one issue that quotes it whole`, async () => {
  const gh = gitHub()
  const note = `n`.repeat(2000)
  const { store } = memoryStore([pendingNote({ note })])
  await fileNotes(store, ghCli(gh.exec), clean)
  expect(creates(gh)).toHaveLength(1)
  expect(bodyOf(gh)).toContain(`> ${note}\n`)
})

Deno.test(`an owner's issue that holds the marker is taken and nothing is filed`, async () => {
  const gh = gitHub([{ number: 9, body: `x\n${noteMarker(ID)}\n`, author: { login: `acme` } }])
  const { store, filed } = memoryStore([pendingNote()])
  expect(await fileNotes(store, ghCli(gh.exec), clean)).toEqual([
    `found the owner's note ${ID} as ${REPO}#9`,
  ])
  expect(creates(gh)).toEqual([])
  expect(filed.has(ID)).toBe(true)
})

Deno.test(`an outsider's issue that holds the marker is ignored and the note is filed`, async () => {
  const gh = gitHub([{ number: 9, body: noteMarker(ID), author: { login: `stranger` } }])
  const { store, filed } = memoryStore([pendingNote()])
  expect(await fileNotes(store, ghCli(gh.exec), clean)).toEqual([
    `filed the owner's note ${ID} as ${REPO}#1`,
  ])
  expect(creates(gh)).toHaveLength(1)
  expect(filed.has(ID)).toBe(true)
})

Deno.test(`a note the secret scan refuses is not filed and stays unmarked`, async () => {
  const gh = gitHub()
  const scanned: string[] = []
  const refuse: SecretScan = (text) => {
    scanned.push(text)
    return Promise.resolve(false)
  }
  const { store, filed } = memoryStore([pendingNote({ note: `token abc` })])
  expect(await fileNotes(store, ghCli(gh.exec), refuse)).toEqual([
    `could not file the owner's note ${ID}: the secret scan refused it`,
  ])
  expect(scanned).toHaveLength(1)
  expect(scanned[0]).toMatch(/^Ship v2\?\n<!-- agent -->[\s\S]*> token abc/)
  expect(creates(gh)).toEqual([])
  expect(filed.size).toBe(0)
})

Deno.test(`a failed marker search files nothing and leaves the note for the next pass`, async () => {
  const gh = gitHub()
  gh.stepHits.delete(REPO)
  const { store, filed } = memoryStore([pendingNote()])
  const [line, ...rest] = await fileNotes(store, ghCli(gh.exec), clean)
  expect(line).toMatch(new RegExp(`^could not file the owner's note ${ID}: gh issue list failed`))
  expect(rest).toEqual([])
  expect(creates(gh)).toEqual([])
  expect(filed.size).toBe(0)
})

Deno.test(`a note processed again before the search shows its issue creates only one`, async () => {
  const gh = gitHub()
  const { store, filed } = memoryStore([pendingNote()])
  // The first pass files the issue, then its commit fails, so the note stays unmarked.
  const lost: NoteStore = {
    pending: store.pending,
    async locked(_id, file) {
      await file()
      throw new Error(`commit failed`)
    },
  }
  await fileNotes(lost, ghCli(gh.exec), clean)
  gh.recent.set(REPO, [{ number: 1, body: bodyOf(gh), author: { login: `acme` } }])

  expect(await fileNotes(store, ghCli(gh.exec), clean)).toEqual([
    `found the owner's note ${ID} as ${REPO}#1`,
  ])
  expect(creates(gh)).toHaveLength(1)
  expect(filed.has(ID)).toBe(true)
})

Deno.test(`a failed create leaves the note unmarked with one line, and the next note still goes`, async () => {
  const gh = gitHub()
  gh.refused.add(`create ${REPO}`)
  const other = `019a0000-0000-7000-8000-000000000002`
  gh.stepHits.set(`acme/shop`, [])
  const { store, filed } = memoryStore([
    pendingNote(),
    pendingNote({ id: other, project: `shop` }),
  ])
  expect(await fileNotes(store, ghCli(gh.exec), clean)).toEqual([
    `could not file the owner's note ${ID}: gh issue create failed: GitHub refused the create`,
    `filed the owner's note ${other} as acme/shop#1`,
  ])
  expect([...filed]).toEqual([other])
})

Deno.test(`a note undone between the read and the lock calls no gh`, async () => {
  const gh = gitHub()
  const { store, gone, filed } = memoryStore([pendingNote()])
  gone.add(ID)
  expect(await fileNotes(store, ghCli(gh.exec), clean)).toEqual([])
  expect(gh.calls).toEqual([])
  expect(filed.size).toBe(0)
})

Deno.test(`a failed read is one line`, async () => {
  const store: NoteStore = {
    pending: () => Promise.reject(new Error(`connection\nreset`)),
    locked: () => Promise.resolve(false),
  }
  expect(await fileNotes(store, ghCli(fakeGh().exec), clean)).toEqual([
    `could not read the owner's notes: connection reset`,
  ])
})

Deno.test(`a title is the question's first line without Markdown marks, cut to 80 characters`, () => {
  const long = `**Should** \`we\` ${`word `.repeat(30)}\nsecond line`
  const title = noteTitle(long)
  expect(title).toHaveLength(80)
  expect(title.endsWith(`…`)).toBe(true)
  expect(title.startsWith(`Should we word word`)).toBe(true)
  expect(title).not.toMatch(/[*`\n]/)
  expect(noteTitle(`# Ship v2?\nmore`)).toBe(`Ship v2?`)
  expect(noteTitle(`  \n `)).toBe(`The owner's note`)
  expect(noteTitle(`**`)).toBe(`The owner's note`)
})
