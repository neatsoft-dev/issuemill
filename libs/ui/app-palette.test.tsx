/**
 * The signed-in shell's command palette: what it lists, the words that find each command, and what
 * picking one asks the app to do. The palette's own search and keyboard are preact-ui's.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"
import { AppPalette, type PaletteChoice, paletteHotkeys, paletteOptions } from "./app-palette.tsx"
import {
  CHAT_PATH,
  isHiddenPath,
  PROJECT_NEW_PATH,
  RINGMASTER_PATHS,
  SCREEN_PATHS,
} from "./shell/progressive.tsx"

const EN = createTranslator({ language: `en`, catalogs: [{ source: app }] })
const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })

const window = new Window({ url: `http://app.localhost/` })
const own = {
  document: globalThis.document,
  getComputedStyle: globalThis.getComputedStyle,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  Object.assign(globalThis, {
    document: window.document,
    getComputedStyle: window.getComputedStyle.bind(window),
    HTMLElement: window.HTMLElement,
  })
})

afterAll(async () => {
  Object.assign(globalThis, own)
  await window.happyDOM.close()
})

let root: HTMLElement | null = null

afterEach(async () => {
  if (root) await act(() => render(null, root!))
  document.body.innerHTML = ``
  root = null
})

describe("paletteOptions", () => {
  it("lists the seven pages, the daily digests, the weekly messages, the chat, the profile, Add project, Keyboard shortcuts and Sign out, each with the spec's aliases", () => {
    expect(paletteOptions(EN, {}).map((option) => [option.label, option.aliases, option.kbd]))
      .toEqual([
        [`Go to Now`, [`Go to Now`, `home`, `live`, `dashboard`], undefined],
        [
          `Go to Needs you`,
          [
            `Go to Needs you`,
            `needs you`,
            `answer`,
            `decisions`,
            `questions`,
            `queue`,
            `ответить`,
            `вопросы`,
          ],
          undefined,
        ],
        [`Go to projects`, [`Go to projects`, `repos`, `repositories`], undefined],
        [`Go to runs`, [`Go to runs`, `sessions`, `history`], undefined],
        [`Go to spend`, [`Go to spend`, `cost`, `budget`, `money`, `usage`], undefined],
        [
          `Go to limits`,
          [`Go to limits`, `limit`, `lead limit`, `budget`, `concurrency`, `slots`],
          undefined,
        ],
        [
          `Go to priorities`,
          [`Go to priorities`, `order`, `rank`, `queue`, `приоритеты`],
          undefined,
        ],
        [
          `Go to all groups`,
          [
            `Go to all groups`,
            `groups`,
            `overview`,
            `accounts`,
            `claude accounts`,
            `subscriptions`,
            `weekly usage`,
            `holds`,
            `held`,
            `группы`,
          ],
          undefined,
        ],
        [
          `Go to daily digests`,
          [`Go to daily digests`, `digest`, `report`, `nightly`, `daily report`],
          undefined,
        ],
        [
          `Go to weekly messages`,
          [`Go to weekly messages`, `week`, `ideas`, `shipped`, `approve`, `skip`, `идеи`],
          undefined,
        ],
        [`Go to chat`, [`Go to chat`, `ask`, `question`, `chat`, `чат`, `вопрос`], undefined],
        [`Go to profile`, [`Go to profile`, `settings`, `account`], undefined],
        [`Add project`, [`Add project`, `register`, `new project`, `repo`], undefined],
        [`Keyboard shortcuts`, [`Keyboard shortcuts`, `keys`, `hotkeys`, `help`], `?`],
        [`Sign out`, [`Sign out`, `log out`, `logout`], undefined],
      ])
  })

  it("asks the app to go to each page and the chat, add a project, open the shortcuts or sign out", () => {
    expect(paletteOptions(EN, {}).map((option) => option.choice)).toEqual([
      { kind: `page`, href: RINGMASTER_PATHS.now },
      { kind: `page`, href: RINGMASTER_PATHS.needsYou },
      { kind: `page`, href: RINGMASTER_PATHS.projects },
      { kind: `page`, href: RINGMASTER_PATHS.runs },
      { kind: `page`, href: RINGMASTER_PATHS.spend },
      { kind: `page`, href: RINGMASTER_PATHS.limits },
      { kind: `page`, href: RINGMASTER_PATHS.priorities },
      { kind: `page`, href: RINGMASTER_PATHS.allGroups },
      { kind: `page`, href: RINGMASTER_PATHS.digests },
      { kind: `page`, href: RINGMASTER_PATHS.weekly },
      { kind: `page`, href: CHAT_PATH },
      { kind: `page`, href: SCREEN_PATHS.profile },
      { kind: `page`, href: PROJECT_NEW_PATH },
      { kind: `shortcuts` },
      { kind: `sign-out` },
    ])
  })

  it("offers nothing that leads to one of Seed's hidden features", () => {
    // All groups is Issuemill's own page under Limits: its words name groups, its address does not
    // lead to Seed's.
    const words = paletteOptions(EN, {})
      .filter((option) => option.id !== `page-${RINGMASTER_PATHS.allGroups}`)
      .flatMap((option) => [option.label, ...option.aliases!])
      .join(` `).toLowerCase()
    for (const hidden of [`note`, `tag`, `group`, `invit`, `billing`, `benchmark`, `newsletter`]) {
      expect(words).not.toContain(hidden)
    }
    const pages = paletteOptions(EN, {}).flatMap((option) =>
      option.choice.kind === `page` ? [option.choice.href] : []
    )
    expect(pages.filter(isHiddenPath)).toEqual([])
  })

  it("labels each command in the person's language and keeps its English label as an alias", () => {
    const [now] = paletteOptions(RU, {})
    expect(now.label).toBe(`Перейти к «Сейчас»`)
    expect(now.aliases).toContain(`Go to Now`)
  })

  it("lists Connect an app only for a person who may approve one", () => {
    const connect = (connectApp: boolean) =>
      paletteOptions(EN, { connectApp }).filter((option) => option.label === `Connect an app`)
    expect(connect(false)).toEqual([])
    expect(connect(true).map((option) => option.choice))
      .toEqual([{ kind: `page`, href: `/apps/new` }])
    expect(connect(true)[0].aliases).toContain(`gemini`)
  })

  it("lists the open page's own commands first, and names no single keys while they are off", () => {
    const options = paletteOptions(EN, {
      pageCommands: [{ id: `overview-range`, label: `Change date range`, aliases: [], kbd: `d` }],
      singleKeys: false,
    })
    expect(options[0].choice).toEqual({ kind: `command`, id: `overview-range` })
    expect(options.map((option) => option.kbd).filter(Boolean)).toEqual([])
  })

  it("names a page command's key, leaving out only a single key while single keys are off", () => {
    const pageCommands = [
      { id: `note-duplicate`, label: `Duplicate note`, kbd: `d` },
      { id: `note-attach`, label: `Attach files`, kbd: `mod+s` },
      { id: `note-move`, label: `Move note` },
    ]
    const keys = (singleKeys: boolean) =>
      paletteOptions(EN, { pageCommands, singleKeys }).slice(0, 3).map((option) => option.kbd)
    expect(keys(true)).toEqual([`d`, `mod+s`, undefined])
    expect(keys(false)).toEqual([undefined, `mod+s`, undefined])
  })
})

describe("paletteHotkeys", () => {
  it("opens with Ctrl K and /, and with Ctrl K alone while single keys are off", () => {
    expect(paletteHotkeys(true)).toEqual([`mod+k`, `/`])
    expect(paletteHotkeys(false)).toEqual([`mod+k`])
  })
})

describe("AppPalette", () => {
  it("draws no trigger, opens with Ctrl K and hands the picked command to the app", async () => {
    const picked: PaletteChoice[] = []
    root = document.createElement(`div`)
    document.body.append(root)
    await act(() => render(<AppPalette onSelect={(choice) => void picked.push(choice)} />, root!))
    // No trigger: no button outside the closed dialog, which only the keys open.
    const outside = [...document.querySelectorAll(`button`)].filter((b) => !b.closest(`dialog`))
    expect(outside.length).toBe(0)
    expect(document.querySelector(`dialog[open]`) === null).toBe(true)
    await act(() => {
      document.body.dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key: `k`,
          code: `KeyK`,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }) as unknown as KeyboardEvent,
      )
    })
    expect(document.querySelector(`dialog[open]`) === null).toBe(false)
    const runs = [...document.querySelectorAll<HTMLElement>(`[role=option]`)]
      .find((option) => option.textContent?.includes(`Go to runs`))
    expect(Boolean(runs)).toBe(true)
    await act(() => runs!.click())
    expect(picked).toEqual([{ kind: `page`, href: RINGMASTER_PATHS.runs }])
  })

  it("finds Now's Answer command by its alias reply and hands its ask's id to the app", async () => {
    const picked: PaletteChoice[] = []
    root = document.createElement(`div`)
    document.body.append(root)
    const pageCommands = [
      { id: `now-ask:a`, label: `Answer: Ship today?`, aliases: [`reply`, `decide`] },
      { id: `now-ask:b`, label: `Mark done: CI is red`, aliases: [`done`, `close`, `resolve`] },
    ]
    await act(() =>
      render(
        <AppPalette pageCommands={pageCommands} onSelect={(choice) => void picked.push(choice)} />,
        root!,
      )
    )
    await act(() => {
      document.body.dispatchEvent(
        new window.KeyboardEvent(`keydown`, {
          key: `k`,
          code: `KeyK`,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }) as unknown as KeyboardEvent,
      )
    })
    const input = document.querySelector<HTMLInputElement>(`dialog[open] input`)!
    await act(() => {
      input.value = `reply`
      input.dispatchEvent(new window.Event(`input`, { bubbles: true }) as unknown as Event)
    })
    const shown = [...document.querySelectorAll<HTMLElement>(`[role=option]`)]
    expect(shown.map((option) => option.textContent)).toEqual([
      expect.stringContaining(`Answer: Ship today?`),
    ])
    await act(() => shown[0].click())
    expect(picked).toEqual([{ kind: `command`, id: `now-ask:a` }])
  })
})
