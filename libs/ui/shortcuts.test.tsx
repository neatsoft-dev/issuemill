/**
 * The "Keyboard shortcuts" dialog in a browser DOM (happy-dom): it lists exactly the rows of the
 * app's registry that work now, and its footer switch turns the single keys off.
 */
import { expect } from "@std/expect"
import { afterAll, afterEach, beforeAll, describe, it } from "@std/testing/bdd"
import { spy } from "@std/testing/mock"
import { Window } from "happy-dom"
import { render } from "preact"
import { act } from "preact/test-utils"
import { SHORTCUT_GROUPS, type ShortcutRow, ShortcutsList } from "./shortcuts.tsx"
import { shortcutsMenuItems } from "./frame.tsx"

const window = new Window({ url: "http://app.localhost/" })
const own = {
  document: globalThis.document,
  getComputedStyle: globalThis.getComputedStyle,
  HTMLElement: globalThis.HTMLElement,
}

beforeAll(() => {
  // A dialog locks the page's scroll after reading its style (`getComputedStyle`).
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
  document.body.innerHTML = ""
  root = null
})

const run = () => {}
const ROWS: ShortcutRow[] = [
  { keys: "?", description: `Shortcuts.show`, group: SHORTCUT_GROUPS.general, run },
  { keys: "mod+k", description: `Shortcuts.palette`, group: SHORTCUT_GROUPS.general },
  { keys: "/", description: `Shortcuts.palette`, group: SHORTCUT_GROUPS.general },
  { keys: "esc", description: `Shortcuts.close`, group: SHORTCUT_GROUPS.general },
  { keys: "g n", description: `Frame.now`, group: SHORTCUT_GROUPS.goTo, run },
  { keys: "mod+enter", description: `Shortcuts.dateRange`, group: SHORTCUT_GROUPS.page },
]

/** The dialog open over `rows`; returns the switch's reports. */
async function mount(singleKeys: boolean, rows = ROWS, open = true): Promise<boolean[]> {
  const toggled: boolean[] = []
  if (!root) {
    root = document.createElement("div")
    document.body.append(root)
  }
  await act(() =>
    render(
      <ShortcutsList
        rows={rows}
        open={open}
        onOpen={() => {}}
        onClose={() => {}}
        singleKeys={singleKeys}
        onSingleKeys={(on) => void toggled.push(on)}
      />,
      root!,
    )
  )
  return toggled
}

/** Each listed row as "description: keys as read", in order. */
function listed(): string[] {
  return [...document.querySelectorAll("dialog dl > div")].map((row) =>
    `${row.querySelector("dt")?.textContent}: ${row.querySelector("dd")?.textContent}`
  )
}

describe("the Keyboard shortcuts dialog", () => {
  it("lists exactly the registry's rows, under their headings", async () => {
    await mount(true)
    expect(listed()).toEqual([
      "Show keyboard shortcuts: ?",
      "Open the command palette: Ctrl+K",
      "Open the command palette: /",
      "Close a dialog or menu: Esc",
      "Now: G then N",
      "Change date range: Ctrl+Enter",
    ])
    const headings = [...document.querySelectorAll("dialog h3")].map((h) => h.textContent)
    expect(headings).toEqual(["General", "Go to", "This page"])
    expect(document.querySelector("dialog h2")?.textContent).toBe("Keyboard shortcuts")
  })

  it("leaves out the single keys while they are off, keeps Ctrl K, Escape and Ctrl Enter, and points to the palette", async () => {
    await mount(false)
    expect(listed()).toEqual([
      "Open the command palette: Ctrl+K",
      "Close a dialog or menu: Esc",
      "Change date range: Ctrl+Enter",
    ])
    expect(document.querySelector("[data-e2e=shortcuts-footer]")?.textContent).toContain(
      "Single-key shortcuts are off on this device. The command palette (Ctrl+K) still opens every action.",
    )
  })

  it("says shortcuts skip fields, and its switch reports off", async () => {
    const toggled = await mount(true)
    const footer = document.querySelector("[data-e2e=shortcuts-footer]")!
    expect(footer.textContent).toContain("Shortcuts don't work while you type in a field.")
    const toggle = footer.querySelector<HTMLButtonElement>("[role=switch]")!
    expect(toggle.getAttribute("aria-checked")).toBe("true")
    expect(document.getElementById(toggle.getAttribute("aria-labelledby")!)?.textContent)
      .toBe("Single-key shortcuts")
    await act(() => toggle.click())
    expect(toggled).toEqual([false])
  })
})

describe("the Keyboard shortcuts switch under the pointer", () => {
  /** The switch's row: the switch and the message below it. */
  const ROW = "[data-e2e=shortcuts-footer]"

  it("pins the dialog's, the list's and the switch row's height on a press, so the list never shrinks under the footer, and frees them once it closes", async () => {
    await mount(true)
    const dialog = document.querySelector<HTMLDialogElement>("dialog")!
    const list = document.querySelector("dialog > footer")!.previousElementSibling as HTMLElement
    const row = document.querySelector<HTMLElement>(ROW)!
    expect(list.querySelector("dl")).not.toBeNull()
    expect(freed(dialog, list, row)).toEqual(["", "", "", ""])
    await act(() => document.querySelector<HTMLButtonElement>("[role=switch]")!.click())
    expect(dialog.style.height).toMatch(/^\d+px$/)
    expect(list.style.minHeight).toMatch(/^\d+px$/)
    expect(list.style.flexShrink).toBe("0")
    expect(row.style.minHeight).toMatch(/^\d+px$/)
    await mount(false, ROWS, false)
    expect(freed(dialog, list, row)).toEqual(["", "", "", ""])
  })

  /** Presses the switch; returns the dialog and the list whose height the press pins. */
  async function pin(): Promise<{ dialog: HTMLDialogElement; list: HTMLElement }> {
    const dialog = document.querySelector<HTMLDialogElement>("dialog")!
    const list = document.querySelector("dialog > footer")!.previousElementSibling as HTMLElement
    await act(() => document.querySelector<HTMLButtonElement>("[role=switch]")!.click())
    expect(dialog.style.height).toMatch(/^\d+px$/)
    return { dialog, list }
  }

  /** The pinned styles of the dialog, the list and the switch's row; all empty once freed. */
  function freed(
    dialog: HTMLElement,
    list: HTMLElement,
    row = document.querySelector<HTMLElement>(ROW)!,
  ): string[] {
    return [dialog.style.height, list.style.minHeight, list.style.flexShrink, row.style.minHeight]
  }
  /** Fires `type` on the first element that matches `selector`, as the browser would. */
  const fire = (selector: string, type: string) =>
    void document.querySelector(selector)!
      .dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event)
  /** The pointer moves over the dialog's title, off the switch's row. */
  const moveOff = () => fire("dialog h2", "pointermove")
  const resize = () => void window.dispatchEvent(new window.Event("resize"))

  it("frees every pinned height once the pointer moves off the switch row", async () => {
    await mount(true)
    const { dialog, list } = await pin()
    await act(() => moveOff())
    expect(freed(dialog, list)).toEqual(["", "", "", ""])
  })

  it("keeps the pin while the pointer moves within the switch row, and when the rows shift under a still pointer", async () => {
    await mount(true)
    const { dialog, list } = await pin()
    await act(() => fire(`${ROW} [role=switch]`, "pointermove"))
    // Chromium fires pointerleave when the layout moves the row away from a pointer that stays put.
    await act(() => fire(ROW, "pointerleave"))
    expect(dialog.style.height).toMatch(/^\d+px$/)
    expect(list.style.flexShrink).toBe("0")
  })

  it("frees the pinned height on a window resize, such as a phone rotating, and again after the next press", async () => {
    await mount(true)
    const { dialog, list } = await pin()
    await act(() => resize())
    expect(freed(dialog, list)).toEqual(["", "", "", ""])
    await pin()
    await act(() => resize())
    expect(freed(dialog, list)).toEqual(["", "", "", ""])
  })

  it("changes nothing on a resize without a pin", async () => {
    await mount(true)
    const dialog = document.querySelector<HTMLDialogElement>("dialog")!
    // Something else sets a height; only a pin of the dialog's own may be cleared.
    dialog.style.height = "100px"
    await act(() => resize())
    expect(dialog.style.height).toBe("100px")
  })

  it("removes its resize and pointermove listeners once the pointer frees the pin and once it is unmounted while pinned", async () => {
    const add = spy(window, "addEventListener")
    const remove = spy(window, "removeEventListener")
    /** The resize and pointermove listeners added, or removed, in order. */
    const calls = (fn: typeof add | typeof remove) =>
      fn.calls.filter((call) => ["resize", "pointermove"].includes(call.args[0]))
        .map((call) => call.args.slice(0, 2))
    try {
      await mount(true)
      await pin()
      await act(() => moveOff())
      expect(calls(add).length).toBe(2)
      expect(calls(remove)).toEqual(calls(add))
      await pin()
      await act(() => render(null, root!))
      expect(calls(add).length).toBe(4)
      expect(calls(remove)).toEqual(calls(add))
    } finally {
      add.restore()
      remove.restore()
    }
  })

  it("scrolls the dialog by as much as the rows that come back push the switch down", async () => {
    await mount(false)
    const dialog = document.querySelector<HTMLDialogElement>("dialog")!
    const footer = document.querySelector<HTMLElement>("[data-e2e=shortcuts-footer]")!
    // happy-dom lays nothing out: the footer reports the top the test sets.
    let top = 700
    footer.getBoundingClientRect = () => ({ top } as DOMRect)
    await act(() => footer.querySelector<HTMLButtonElement>("[role=switch]")!.click())
    top = 790
    await mount(true)
    expect(dialog.scrollTop).toBe(90)
  })
})

describe("the account menu's Keyboard shortcuts entry", () => {
  const base = {
    rows: ROWS,
    open: false,
    onOpen: run,
    onClose: run,
    singleKeys: true,
    onSingleKeys: run,
  }

  it("names ? as its key while single keys are on, and no key while they are off", () => {
    expect(shortcutsMenuItems({ ...base, inMenu: true }, "Keyboard shortcuts")[0]).toMatchObject({
      label: "Keyboard shortcuts",
      onClick: run,
      keyshortcuts: ["?"],
    })
    expect(shortcutsMenuItems({ ...base, singleKeys: false, inMenu: true }, "")[0].keyshortcuts)
      .toBeUndefined()
  })

  it("is left out on a device without a fine pointer", () => {
    expect(shortcutsMenuItems({ ...base, inMenu: false }, "")).toEqual([])
    expect(shortcutsMenuItems(undefined, "")).toEqual([])
  })
})
