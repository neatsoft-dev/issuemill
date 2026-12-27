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
import {
  commandRows,
  entryKeys,
  type PaletteCommandRow,
  SHORTCUT_GROUPS,
  type ShortcutRow,
  ShortcutsList,
} from "./shortcuts.tsx"
import { shortcutsMenuItems } from "./frame.tsx"
import { paletteCommands } from "./palette-commands.ts"
import { paletteContext } from "./search-palette.tsx"
import { adminPageCommand, adminPaletteCommands } from "../admin/palette-commands.ts"
import { adminPaletteContext } from "../admin/palette.tsx"
import { ADMIN_ENGLISH, ENGLISH } from "./i18n-testing.ts"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"
import admin from "@i18n/admin/en.ts"
import adminRu from "@i18n/admin/ru.ts"

const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })
const ADMIN_RU = createTranslator({
  language: `ru`,
  catalogs: [{ source: app, translation: appRu }, { source: admin, translation: adminRu }],
})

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
async function mount(
  singleKeys: boolean,
  rows = ROWS,
  open = true,
  commands?: readonly PaletteCommandRow[],
): Promise<boolean[]> {
  const toggled: boolean[] = []
  if (!root) {
    root = document.createElement("div")
    document.body.append(root)
  }
  await act(() =>
    render(
      <ShortcutsList
        rows={rows}
        commands={commands}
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

/** The rows under the "Palette commands" heading, each as its `dt` and `dd`. */
function commandList(): { dt: Element; dd: Element | null }[] {
  const heading = [...document.querySelectorAll("dialog h3")].find((h) =>
    h.textContent === "Palette commands"
  )
  const list = heading?.parentElement?.querySelector("dl")
  if (!list) throw new Error(`no Palette commands group`)
  return [...list.children].map((row) => ({
    dt: row.querySelector("dt")!,
    dd: row.querySelector("dd"),
  }))
}

/** A product's own command, such as a finance tracker's, with words in English and Russian. */
const PRODUCT_COMMAND: PaletteCommandRow = {
  label: `Record payment`,
  aliases: [`Record payment`, `pay`, `add expense`, `оплата`, `pay`],
  shortcut: `mod+shift+p`,
}

/** The SPA's palette registry, over the shortcut rows above and one that opens the notes. */
const spaCommands = () =>
  paletteCommands(
    paletteContext(ENGLISH, `en`, {
      groups: [],
      currentGroup: { id: `0190a000-0000-7000-8000-000000000001`, name: `Home`, canWrite: true },
      online: true,
      shortcuts: [
        ...ROWS,
        { keys: "g n", description: `Frame.notes`, group: SHORTCUT_GROUPS.goTo, run },
      ],
    }),
    run,
  )

describe("the Keyboard shortcuts dialog's palette commands", () => {
  it("lists every command of the palette once, with the other words that find it", async () => {
    const commands = spaCommands()
    await mount(true, ROWS, true, commands)
    const rows = commandList()
    expect(rows.map(({ dt }) => dt.firstChild?.textContent)).toEqual(
      commands.map((command) => command.label),
    )
    for (const [index, command] of commands.entries()) {
      const detail = rows[index].dt.querySelector("span.text-muted")?.textContent ?? ``
      for (const alias of command.aliases ?? []) {
        const shown = [command.label, command.detail].map((text) => text?.toLocaleLowerCase())
        if (shown.includes(alias.toLocaleLowerCase())) continue
        expect(detail).toContain(alias)
      }
    }
    const headings = [...document.querySelectorAll("dialog h3")].map((h) => h.textContent)
    expect(headings.at(-1)).toBe("Palette commands")
  })

  it("reads a command's name before its other words, in the same term", async () => {
    await mount(true, ROWS, true, [PRODUCT_COMMAND])
    const [{ dt }] = commandList()
    expect(dt.childNodes[0].nodeType).toBe(3)
    expect(dt.childNodes[0].textContent).toBe(`Record payment`)
    expect(dt.childNodes[1].textContent).toBe(`.`)
    expect(dt.childNodes[2].textContent).toBe(`pay, add expense, оплата`)
  })

  it("shows a command's keys, and none for a command without them", async () => {
    const commands = spaCommands()
    await mount(true, ROWS, true, commands)
    const rows = commandList()
    const notes = commands.findIndex((command) => command.shortcut === `g n`)
    expect(rows[notes].dd?.textContent).toBe(`G then N`)
    const signOut = commands.findIndex((command) => command.id === `action-sign-out`)
    expect(signOut).toBeGreaterThan(-1)
    expect(rows[signOut].dd?.textContent).toBe(``)
  })

  it("lists a product's own command with no code of its own", async () => {
    await mount(true, ROWS, true, [PRODUCT_COMMAND])
    const [{ dt, dd }] = commandList()
    expect(dt.textContent).toBe(`Record payment.pay, add expense, оплата`)
    expect(dd?.textContent).toBe(`Ctrl+Shift+P`)
  })

  it("keeps a single-key command listed, without its key, while single keys are off", async () => {
    const single = { label: `Open inbox`, aliases: [`mail`], shortcut: `i` }
    await mount(false, ROWS, true, [single, PRODUCT_COMMAND])
    const rows = commandList()
    expect(rows.map(({ dt }) => dt.firstChild?.textContent)).toEqual([
      `Open inbox`,
      `Record payment`,
    ])
    expect(rows[0].dd?.textContent).toBe(``)
    expect(rows[1].dd?.textContent).toBe(`Ctrl+Shift+P`)
  })

  it("lists none of a command's English words in Russian, in the product and the admin app", async () => {
    const spa = paletteCommands(
      paletteContext(RU, `ru`, {
        groups: [],
        currentGroup: { id: `0190a000-0000-7000-8000-000000000001`, name: `Home`, canWrite: true },
        online: true,
        shortcuts: ROWS,
        pageCommands: [{ id: `delete`, label: `Удалить`, englishWords: [`Delete this note`] }],
      }),
      run,
    )
    const admin = adminPaletteCommands(
      adminPaletteContext(ADMIN_RU, {
        goTo: [{ id: `users`, key: `AdminNav.users`, href: `/users`, keys: `g u` }],
        listFilter: true,
        theme: `system`,
        singleKeys: true,
        page: [adminPageCommand(ADMIN_RU, `export`, `AdminUsers.export`, () => {})],
      }),
      () => {},
    )
    // Guards against a vacuous pass: the label and the detail of New note are English words.
    expect(spa.find((command) => command.id === `action-new-note`)?.englishWords)
      .toEqual([`New note`, `In Home`])
    for (const commands of [spa, admin]) {
      await mount(true, ROWS, true, commands)
      const rows = commandList()
      for (const [index, command] of commands.entries()) {
        const words = rows[index].dt.querySelector("span.text-muted")?.textContent?.split(`, `) ??
          []
        expect(command.englishWords?.length, command.id).toBeGreaterThan(0)
        for (const word of command.englishWords ?? []) {
          expect(words, command.id).not.toContain(word)
        }
      }
    }
  })

  it("lists the admin palette's commands the same way", async () => {
    const commands = adminPaletteCommands(
      adminPaletteContext(ADMIN_ENGLISH, {
        goTo: [{ id: `users`, key: `AdminNav.users`, href: `/users`, keys: `g u` }],
        listFilter: false,
        theme: `system`,
        singleKeys: true,
      }),
      () => {},
    )
    await mount(true, ROWS, true, commands)
    const rows = commandList()
    expect(rows.map(({ dt }) => dt.firstChild?.textContent)).toEqual(
      commands.map((command) => command.label),
    )
    const users = commands.findIndex((command) => command.shortcut === `g u`)
    expect(rows[users].dt.querySelector("span.text-muted")?.textContent).toContain(`people`)
    expect(rows[users].dd?.textContent).toBe(`G then U`)
  })
})

describe("commandRows", () => {
  it("drops an alias that repeats the label, the detail or another alias, whatever its case", () => {
    const notes = {
      label: `Notes`,
      detail: `In Home`,
      aliases: [`notes`, `in home`, `List`, `list`],
    }
    expect(commandRows([notes], `H`, true))
      .toEqual([{ description: `Notes`, detail: `List`, keys: undefined, group: `H` }])
  })
})

describe("the Keyboard shortcuts switch under the pointer", () => {
  /** The switch's row: the switch and the message below it. */
  const ROW = "[data-e2e=shortcuts-footer]"

  it("pins the dialog's, the list's and the switch row's height on a press, so nothing below the list moves, and frees them once it closes", async () => {
    await mount(true)
    const dialog = document.querySelector<HTMLDialogElement>("dialog")!
    const list = document.querySelector("dialog > footer")!.previousElementSibling as HTMLElement
    const row = document.querySelector<HTMLElement>(ROW)!
    expect(list.querySelector("dl")).not.toBeNull()
    expect(freed(dialog, list, row)).toEqual(["", "", "", ""])
    await act(() => document.querySelector<HTMLButtonElement>("[role=switch]")!.click())
    expect(dialog.style.height).toMatch(/^\d+px$/)
    expect(list.style.height).toMatch(/^\d+px$/)
    expect(list.style.flex).toBe("0 0 auto")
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
    return [dialog.style.height, list.style.height, list.style.flex, row.style.minHeight]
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
    expect(list.style.flex).toBe("0 0 auto")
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

describe("entryKeys", () => {
  const goTo = SHORTCUT_GROUPS.goTo
  const rows: ShortcutRow[] = [
    { keys: "?", description: "Shortcuts.show", group: SHORTCUT_GROUPS.general, run },
    { keys: "g n", description: "Frame.notes", group: goTo, run, href: "/notes" },
    { keys: "mod+g s", description: "Frame.groups", group: goTo, run, href: "/groups" },
    { keys: "g s", description: "Frame.groups", group: goTo, run, href: "/groups" },
  ]

  it("names the keys of each page a row opens, by its address, and nothing for a row that opens none", () => {
    expect(Object.fromEntries(entryKeys(rows, true))).toEqual({
      "/notes": ["g n"],
      "/groups": ["mod+g s", "g s"],
    })
  })

  it("drops the single-key sequences while single keys are off, and keeps a combination", () => {
    expect(Object.fromEntries(entryKeys(rows, false))).toEqual({ "/groups": ["mod+g s"] })
  })
})
