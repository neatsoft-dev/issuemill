/**
 * The SPA's hotkeys in a browser DOM (happy-dom): the rows of `spaShortcutRows`, bound by
 * `useShortcuts` as `AppShell` binds them, and the "Keyboard shortcuts" dialog `?` opens.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { Window } from "happy-dom"
import { render } from "preact"
import { useSignal } from "@preact/signals"
import { act } from "preact/test-utils"
import { RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { ShortcutsList } from "@ui/shell/shortcuts.tsx"
import { useShortcuts } from "@platform/shortcuts.ts"
import { spaShortcutRows } from "./shortcuts.ts"

const window = new Window({ url: "http://app.localhost/" })
const own = {
  document: globalThis.document,
  getComputedStyle: globalThis.getComputedStyle,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  // The dialog locks the page's scroll after reading its style (`getComputedStyle`).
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

/** The SPA's rows, bound, with the dialog they open. */
function Keys({ navigate }: { navigate: (href: string) => void }) {
  const open = useSignal(false)
  const rows = spaShortcutRows({ navigate, openShortcuts: () => open.value = true })
  useShortcuts(rows, true)
  return (
    <>
      <input data-e2e="field" />
      <ShortcutsList
        rows={rows}
        open={open.value}
        onOpen={() => open.value = true}
        onClose={() => open.value = false}
        singleKeys
        onSingleKeys={() => {}}
      />
    </>
  )
}

/** Mounts the keys; returns where they navigated. */
async function mount(): Promise<string[]> {
  const went: string[] = []
  root = document.createElement(`div`)
  document.body.append(root)
  await act(() => render(<Keys navigate={(href) => void went.push(href)} />, root!))
  return went
}

/** Presses the key `code` that types `key`, on `target` (the page by default). */
async function press(key: string, code: string, target: EventTarget = document.body) {
  await act(() => {
    target.dispatchEvent(
      new window.KeyboardEvent(`keydown`, {
        key,
        code,
        bubbles: true,
        cancelable: true,
      }) as unknown as KeyboardEvent,
    )
  })
}

describe("the SPA's hotkeys", () => {
  it("go to Now, Projects, Runs, Spend and the profile with g n, g p, g r, g s and g ,", async () => {
    const went = await mount()
    for (const [key, code] of [[`n`, `KeyN`], [`p`, `KeyP`], [`r`, `KeyR`], [`s`, `KeyS`]]) {
      await press(`g`, `KeyG`)
      await press(key, code)
    }
    await press(`g`, `KeyG`)
    await press(`,`, `Comma`)
    expect(went).toEqual([
      RINGMASTER_PATHS.now,
      RINGMASTER_PATHS.projects,
      RINGMASTER_PATHS.runs,
      RINGMASTER_PATHS.spend,
      SCREEN_PATHS.profile,
    ])
  })

  it("match the physical key on a Cyrillic layout: п then т is g n", async () => {
    const went = await mount()
    await press(`п`, `KeyG`)
    await press(`т`, `KeyN`)
    expect(went).toEqual([RINGMASTER_PATHS.now])
  })

  it("do nothing while the person types in a field", async () => {
    const went = await mount()
    const field = document.querySelector(`[data-e2e=field]`)!
    await press(`g`, `KeyG`, field)
    await press(`n`, `KeyN`, field)
    await press(`?`, `Slash`, field)
    expect(went).toEqual([])
    expect(document.querySelector(`dialog[open]`)).toBe(null)
  })

  it("open the Keyboard shortcuts dialog with ?, listing every hotkey", async () => {
    await mount()
    expect(document.querySelector(`dialog[open]`)).toBe(null)
    await press(`?`, `Slash`)
    const rows = [...document.querySelectorAll(`dialog[open] dl > div`)].map((row) =>
      `${row.querySelector(`dt`)?.textContent}: ${row.querySelector(`dd`)?.textContent}`
    )
    expect(rows).toEqual([
      `Show keyboard shortcuts: ?`,
      `Open the command palette: Ctrl+K`,
      `Open the command palette: /`,
      `Close a dialog or menu: Esc`,
      `Now: G then N`,
      `Needs you: G then A`,
      `Projects: G then P`,
      `Runs: G then R`,
      `Spend: G then S`,
      `Limits: G then L`,
      `Chat: G then C`,
      `Profile: G then ,`,
    ])
  })
})
