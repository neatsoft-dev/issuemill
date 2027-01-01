/**
 * Leaving an open note from code, in a browser DOM (happy-dom): the signed-in shell around the real
 * note editor and stores. Duplicate and the rail's group picker both leave the note, so with
 * unsaved text each asks first, and "Stay" changes nothing. Every read gets a refusal and the
 * copy's create is faked, so the page never reaches a server.
 */
import "@preact/signals"
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, beforeEach, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { Router, useLocation } from "wouter-preact"
import { memoryLocation } from "wouter-preact/memory-location"
import { GroupRole } from "@domain/groups"
import { UserMFAStatus, UserRole } from "@domain/identity"
import { noteAttachmentsStore } from "../state/attachments.ts"
import { groupsStore } from "../state/groups.ts"
import { leaveGuard } from "../state/leave.ts"
import { type NoteItem, notesStore } from "../state/notes.ts"
import { selectionStore } from "../state/selection.ts"
import { sessionState } from "../state/session.ts"
import { AppShell } from "./AppShell.tsx"
import { noteEditorPageActions, NoteEditorView } from "./NoteEditorView.tsx"
import { runActionCommand } from "./shortcuts.ts"

const window = new Window({ url: `http://app.localhost/notes` })
const NAMES = [
  `window`,
  `document`,
  `location`,
  `history`,
  `getComputedStyle`,
  `requestAnimationFrame`,
  `cancelAnimationFrame`,
  `HTMLElement`,
  `HTMLAnchorElement`,
  `Element`,
  `Node`,
  `ResizeObserver`,
  `FormData`,
  `localStorage`,
  `fetch`,
] as const
const own = Object.getOwnPropertyDescriptors(globalThis) as Record<string, PropertyDescriptor>
const signedOut = sessionState.value
const realCreate = notesStore.quickCreate

const HOME = `01900000-0000-7000-8000-0000000000a1`
const WORK = `01900000-0000-7000-8000-0000000000a2`
const NOTE = `01900000-0000-7000-8000-0000000000b1`

const saved: NoteItem = {
  id: NOTE,
  groupId: HOME,
  title: `Groceries`,
  body: `Milk`,
  tagIds: [],
  version: 1,
  changeSequence: `1`,
  createdByUserId: 1,
  updatedByUserId: 1,
  createdAt: `2026-10-01T00:00:00.000Z`,
  updatedAt: `2026-10-01T00:00:00.000Z`,
} as NoteItem

const user = {
  id: 1,
  firstName: `Ada`,
  lastName: `Lovelace`,
  mfa: UserMFAStatus.NOT_CONFIGURED,
  role: UserRole.VIEWER,
  createdAt: new Date(`2026-10-01T00:00:00Z`),
  updatedAt: new Date(`2026-10-01T00:00:00Z`),
  deletedAt: null,
  lastLoginAt: new Date(`2026-10-01T00:00:00Z`),
}

let root: HTMLElement | null = null
let path: () => string = () => ``
let go: (to: string) => void = () => {}
/** The copies the page asked for. */
let created: { title: string; body?: string }[] = []
/** What a copy's create waits for, as it would for a slow server. */
let server: Promise<void> = Promise.resolve()

beforeAll(() => {
  const refuse = () =>
    Promise.resolve(Response.json({ error: { code: `NO`, message: `No` } }, { status: 503 }))
  for (const name of NAMES) {
    const value = (window as unknown as Record<string, unknown>)[name]
    Object.defineProperty(globalThis, name, {
      value: name === `fetch`
        ? refuse
        : name === `window`
        ? window
        : typeof value === `function` && !/^[A-Z]/.test(name)
        ? value.bind(window)
        : value,
      configurable: true,
      writable: true,
    })
  }
  Object.assign(notesStore, {
    quickCreate: async (input: { groupId: string; id: string; title: string; body?: string }) => {
      created.push({ title: input.title, body: input.body })
      await server
      const note = { ...saved, ...input } as NoteItem
      notesStore.notes.value = [note, ...notesStore.notes.value]
      return { note }
    },
  })
})

beforeEach(() => {
  created = []
  server = Promise.resolve()
  sessionState.value = { ...signedOut, isReady: true, user }
  groupsStore.groups.value = [[HOME, `Home`], [WORK, `Work`]].map(([id, name]) => ({
    id,
    name,
    role: GroupRole.OWNER,
    authorizationRevision: `1`,
    changeSequence: `1`,
    updatedAt: `2026-10-01T00:00:00.000Z`,
  }))
  groupsStore.loading.value = false
  selectionStore.groupId.value = HOME
  // The group is open already, so the editor finds the note without a read.
  notesStore.groupId.value = HOME
  notesStore.notes.value = [saved]
})

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  root?.remove()
  root = null
  notesStore.reset()
  notesStore.discardDraft()
  groupsStore.reset()
  selectionStore.groupId.value = null
  sessionState.value = signedOut
})

afterAll(async () => {
  notesStore.quickCreate = realCreate
  for (const name of NAMES) {
    if (own[name]) Object.defineProperty(globalThis, name, own[name])
    else delete (globalThis as Record<string, unknown>)[name]
  }
  await window.happyDOM.close()
})

/** The note's page or, anywhere else, nothing: what `app.tsx` routes these addresses to. */
function Page() {
  const [at] = useLocation()
  if (at === `/notes/new`) return <NoteEditorView key="new" />
  const id = at.slice(`/notes/`.length)
  return at.startsWith(`/notes/`) ? <NoteEditorView key={id} noteId={id} /> : null
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function openPage(at: string): Promise<void> {
  const memory = memoryLocation({ path: at, record: true })
  path = () => memory.history.at(-1)!
  go = memory.navigate
  root = window.document.createElement(`div`) as unknown as HTMLElement
  window.document.body.appendChild(root as never)
  await act(() =>
    render(
      <Router hook={memory.hook}>
        <AppShell user={user} wsStatus="open">
          <Page />
        </AppShell>
      </Router>,
      root!,
    )
  )
  await settle()
}

function find<T extends HTMLElement = HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector)
  if (!found) throw new Error(`the page shows no ${selector}`)
  return found
}

const title = () => find<HTMLInputElement>(`[data-e2e=note-title]`)

async function typeTitle(value: string): Promise<void> {
  title().value = value
  await act(() => {
    title().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
  })
}

/** Runs the palette's Duplicate as the palette does: the command, then its dialog's `close`. */
async function duplicate(): Promise<void> {
  await act(() => {
    runActionCommand(`note-duplicate`, { noteEditor: noteEditorPageActions.value })
    document.dispatchEvent(new window.Event(`close`) as unknown as Event)
  })
  await settle()
}

async function click(target: HTMLElement): Promise<void> {
  await act(() => target.click())
  await settle()
}

async function chooseWork(): Promise<void> {
  await click(find(`[data-e2e=group-picker]`))
  await click(find(`[data-e2e=group-picker-${WORK}]`))
}

const question = () => document.querySelector(`[role=alertdialog]`)

/** Answers "Leave without saving?" with the button called `name`. */
async function answer(name: `Stay` | `Leave`): Promise<void> {
  const buttons = [...find(`[role=alertdialog]`).querySelectorAll<HTMLElement>(`button`)]
  await click(buttons.find((button) => button.textContent?.trim() === name)!)
}

describe(`Duplicate on an open note`, () => {
  it(`copies nothing and keeps the unsaved text when the person stays`, async () => {
    await openPage(`/notes/${NOTE}`)
    await typeTitle(`Groceries for Friday`)

    await duplicate()
    expect(question()).not.toBeNull()
    expect(created).toEqual([])
    await answer(`Stay`)

    expect(created).toEqual([])
    expect(path()).toBe(`/notes/${NOTE}`)
    expect(title().value).toBe(`Groceries for Friday`)
  })

  it(`copies the saved note and opens the copy when the person discards the unsaved text`, async () => {
    await openPage(`/notes/${NOTE}`)
    await typeTitle(`Groceries for Friday`)

    await duplicate()
    await answer(`Leave`)

    expect(created).toEqual([{ title: `Groceries (copy)`, body: `Milk` }])
    expect(path()).not.toBe(`/notes/${NOTE}`)
    expect(title().value).toBe(`Groceries (copy)`)
  })

  it(`copies at once with nothing unsaved`, async () => {
    await openPage(`/notes/${NOTE}`)

    await duplicate()

    expect(question()).toBeNull()
    expect(title().value).toBe(`Groceries (copy)`)
  })

  for (const [name, first] of [[`a saved note`, null], [`discarded text`, `Old thought`]]) {
    it(`asks before losing text typed while the copy of ${name} is being made`, async () => {
      const slow = Promise.withResolvers<void>()
      server = slow.promise
      await openPage(`/notes/${NOTE}`)
      if (first) await typeTitle(first)
      await duplicate()
      if (first) await answer(`Leave`)

      await typeTitle(`Typed while waiting`)
      slow.resolve()
      await settle()

      expect(question()).not.toBeNull()
      expect(path()).toBe(`/notes/${NOTE}`)
      await answer(`Stay`)
      expect(title().value).toBe(`Typed while waiting`)
    })
  }
})

describe(`Leaving with a keyboard shortcut`, () => {
  it(`asks before "g r" loses unsaved text, and stays where it was`, async () => {
    await openPage(`/notes/${NOTE}`)
    await typeTitle(`Groceries for Friday`)

    await act(() => {
      // A letter typed in a field is text, not a shortcut.
      ;(document.activeElement as HTMLElement | null)?.blur()
      for (const key of [`g`, `r`]) {
        document.dispatchEvent(
          new window.KeyboardEvent(`keydown`, {
            key,
            code: `Key${key.toUpperCase()}`,
            bubbles: true,
          }) as unknown as Event,
        )
      }
    })
    expect(question()).not.toBeNull()
    await answer(`Stay`)

    expect(path()).toBe(`/notes/${NOTE}`)
    expect(title().value).toBe(`Groceries for Friday`)
  })
})

describe(`Leaving from the command palette`, () => {
  for (const label of [`Go to runs`, `Sign out`]) {
    it(`asks before "${label}" loses unsaved text, and stays where it was`, async () => {
      await openPage(`/notes/${NOTE}`)
      await typeTitle(`Groceries for Friday`)

      await act(() => {
        document.dispatchEvent(
          new window.KeyboardEvent(`keydown`, {
            key: `k`,
            code: `KeyK`,
            ctrlKey: true,
            bubbles: true,
          }) as unknown as Event,
        )
      })
      await click(
        [...document.querySelectorAll<HTMLElement>(`[data-e2e=palette] [role=option]`)]
          .find((option) => option.textContent?.includes(label))!,
      )
      expect(question()).not.toBeNull()
      await answer(`Stay`)

      expect(path()).toBe(`/notes/${NOTE}`)
      expect(title().value).toBe(`Groceries for Friday`)
    })
  }
})

describe(`Choosing another group`, () => {
  for (const [name, at] of [[`an open note`, `/notes/${NOTE}`], [`a new note`, `/notes/new`]]) {
    it(`keeps the group and the unsaved text of ${name} when the person stays`, async () => {
      await openPage(at)
      await typeTitle(`Half a thought`)

      await chooseWork()
      expect(question()).not.toBeNull()
      expect(selectionStore.groupId.value).toBe(HOME)
      await answer(`Stay`)

      expect(selectionStore.groupId.value).toBe(HOME)
      expect(path()).toBe(at)
      expect(title().value).toBe(`Half a thought`)
    })

    it(`switches and shows the list when the person discards the unsaved text of ${name}`, async () => {
      await openPage(at)
      await typeTitle(`Half a thought`)

      await chooseWork()
      await answer(`Leave`)

      expect(selectionStore.groupId.value).toBe(WORK)
      expect(path()).toBe(`/notes`)
    })
  }

  it(`switches at once with nothing unsaved`, async () => {
    await openPage(`/notes/${NOTE}`)

    await chooseWork()

    expect(question()).toBeNull()
    expect(selectionStore.groupId.value).toBe(WORK)
    expect(path()).toBe(`/notes`)
  })

  it(`only switches, with no question, on a page that is not a note`, async () => {
    await openPage(`/tags`)

    await chooseWork()

    expect(question()).toBeNull()
    expect(selectionStore.groupId.value).toBe(WORK)
    expect(path()).toBe(`/tags`)
  })
})

it(`retries a failed file list without replacing the draft or queued file`, async () => {
  const { flush } = noteAttachmentsStore
  const file = { id: NOTE, name: `scan.pdf`, size: 10, type: `application/pdf` }
  const body = () => find<HTMLTextAreaElement>(`[data-e2e=note-body]`)
  let retries = 0
  try {
    await openPage(`/notes/${NOTE}`)
    body().value = `Socks and gloves`
    await act(() => {
      body().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    noteAttachmentsStore.flush = () => {
      retries++
      noteAttachmentsStore.loading.value = true
      return Promise.resolve()
    }
    await act(() => {
      noteAttachmentsStore.groupId.value = HOME
      noteAttachmentsStore.recordId.value = NOTE
      noteAttachmentsStore.error.value = { text: `internal failure` }
      noteAttachmentsStore.rows.value = [{ ...file, status: `waiting` }]
    })
    const section = find(`[data-e2e=note-attachments]`)
    expect(section.textContent).toContain(`Could not load the files`)
    expect(section.textContent).not.toContain(`internal failure`)
    const retry = [...section.querySelectorAll(`button`)].find((button) =>
      button.textContent === `Try again`
    )!
    expect(retry.type).toBe(`button`)
    retry.focus()
    await act(() => retry.click())
    await act(() => retry.click())
    expect(retries).toBe(1)
    expect(section.textContent).toContain(file.name)
    expect(section.querySelector(`[data-e2e=note-attachments-count]`) === null).toBe(true)
    await act(() => {
      noteAttachmentsStore.loading.value = false
    })
    expect(document.activeElement === retry).toBe(true)
    await act(() => retry.click())
    expect(retries).toBe(2)
    await act(() => {
      noteAttachmentsStore.loading.value = false
      noteAttachmentsStore.error.value = null
    })
    expect(section.textContent).not.toContain(`Try again`)
    expect(section.textContent).toContain(file.name)
    expect(document.activeElement?.id).toBe(`note-attachments-attach`)
    expect(body().value).toBe(`Socks and gloves`)
  } finally {
    noteAttachmentsStore.flush = flush
    noteAttachmentsStore.groupId.value = null
    noteAttachmentsStore.recordId.value = null
    noteAttachmentsStore.rows.value = []
    noteAttachmentsStore.error.value = null
    noteAttachmentsStore.loading.value = false
  }
})

describe(`a write that finishes after its page was left (spy4x/seed#3023)`, () => {
  const COPY = `01900000-0000-7000-8000-0000000000b2`
  const created = { ...saved, id: COPY, title: `First` }
  const real = {
    create: notesStore.create,
    save: notesStore.save,
    attached: noteAttachmentsStore.created,
  }
  let adopted: string[] = []

  beforeEach(() => {
    adopted = []
    noteAttachmentsStore.created = (id) => Promise.resolve(void adopted.push(id))
  })
  afterEach(() => {
    Object.assign(notesStore, { create: real.create, save: real.save })
    noteAttachmentsStore.created = real.attached
  })

  const body = () => find<HTMLTextAreaElement>(`[data-e2e=note-body]`)

  async function typeBody(value: string): Promise<void> {
    body().value = value
    await act(() => {
      body().dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
  }

  async function submit(): Promise<void> {
    await act(() => {
      find(`[data-e2e=note-save]`).closest(`form`)!.dispatchEvent(
        new window.SubmitEvent(`submit`, { bubbles: true, cancelable: true }) as unknown as Event,
      )
    })
  }

  /** Leaves for `to` as a link does, answering "Leave" to the question about unsaved text. */
  async function leaveFor(to: string): Promise<void> {
    await act(() => leaveGuard.navigate(() => go(to)))
    await answer(`Leave`)
  }

  /** Starts a create the test answers with the returned function. */
  async function startCreate() {
    await openPage(`/notes/new`)
    const reply = Promise.withResolvers<NoteItem | null>()
    let asked = 0
    notesStore.create = () => (asked++, reply.promise)
    await typeTitle(created.title)
    await submit()
    expect(asked).toBe(1)
    return async () => {
      reply.resolve(created)
      await settle()
    }
  }

  it(`keeps another note's draft open when the create finishes`, async () => {
    const finish = await startCreate()
    await leaveFor(`/notes/${NOTE}`)
    expect(path()).toBe(`/notes/${NOTE}`)
    await typeBody(`Socks and gloves`)

    await finish()
    expect([path(), body().value, question() !== null])
      .toEqual([`/notes/${NOTE}`, `Socks and gloves`, false])
    expect(adopted).toEqual([])
  })

  it(`stays on the page the person went to when the create finishes`, async () => {
    const finish = await startCreate()
    await leaveFor(`/notes`)
    await finish()
    expect(path()).toBe(`/notes`)
  })

  it(`opens the created note when the person stayed`, async () => {
    const finish = await startCreate()
    await finish()
    expect([path(), adopted]).toEqual([`/notes/${COPY}`, [COPY]])
  })

  it(`keeps the page the person went to when a save finishes`, async () => {
    await openPage(`/notes/${NOTE}`)
    const reply = Promise.withResolvers<boolean>()
    let asked = 0
    notesStore.save = () => (asked++, reply.promise)
    await typeBody(`Socks and gloves`)
    await submit()
    expect(asked).toBe(1)
    await leaveFor(`/notes/new`)
    await typeTitle(`Second`)

    reply.resolve(true)
    await settle()
    expect([path(), notesStore.draft.value.title]).toEqual([`/notes/new`, `Second`])
  })
})
