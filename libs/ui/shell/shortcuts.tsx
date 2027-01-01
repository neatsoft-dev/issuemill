import type { JSX } from "preact"
import { useCallback, useEffect, useLayoutEffect, useRef } from "preact/hooks"
import { activeShortcuts, isSingleKey } from "@spy4x/preact-ui/hotkeys"
import { Rich } from "@spy4x/preact-ui/i18n"
import { Kbd } from "@spy4x/preact-ui/kbd"
import { ShortcutsDialog } from "@spy4x/preact-ui/shortcuts-dialog"
import { ToggleField } from "@spy4x/preact-ui/toggle-field"
import { useAppText } from "./i18n.ts"

/**
 * One row of an app's keyboard shortcuts: what the "Keyboard shortcuts" dialog lists and, with
 * `run`, what the keys do. A row without `run` is listed only, because something else binds its
 * keys: `Modal` closes on Escape, the search palette binds Ctrl K and `/`, the New note dialog
 * binds Enter. The app binds the rest with `useShortcuts` (`libs/platform/shortcuts.ts`).
 */
export interface ShortcutRow {
  /** One combination (`"?"`, `"mod+k"`) or a sequence of presses (`"g n"`), as `Kbd` takes it. */
  keys: string
  /**
   * What it does, as the dialog lists it: a key of the `app` or `admin` catalog, which the dialog
   * translates. Text that is no key is listed as it is.
   */
  description: string
  /** The heading it is listed under: one of {@link SHORTCUT_GROUPS}, a key the dialog translates. */
  group: string
  /** What the keys do. Left out, the row is listed only. */
  run?: () => void
  /**
   * The page the keys open, such as `"/notes"` for `g n`. `AppFrame` shows the keys on the
   * navigation entry with this address while they work ({@link entryKeys}).
   */
  href?: string
}

/**
 * The keys of each page a row opens ({@link ShortcutRow.href}), by its address, counting only the
 * rows that work now: none of the single keys while they are off (preact-ui's `activeShortcuts`).
 */
export function entryKeys(
  rows: readonly ShortcutRow[],
  singleKeys: boolean,
): ReadonlyMap<string, readonly string[]> {
  const keys = new Map<string, string[]>()
  for (const row of activeShortcuts(rows, singleKeys)) {
    if (row.href !== undefined) keys.set(row.href, [...keys.get(row.href) ?? [], row.keys])
  }
  return keys
}

/**
 * The headings of the shortcuts dialog, in the order the rows of an app use them, as keys of the
 * `app` catalog, which the admin app loads too.
 */
export const SHORTCUT_GROUPS = {
  general: `Shortcuts.general`,
  goTo: `Shortcuts.goTo`,
  newNote: `Shortcuts.newNote`,
  page: `Shortcuts.page`,
  commands: `Shortcuts.commands`,
} as const

/**
 * One command of the app's search palette, as the shortcuts dialog lists it: the palette's own
 * option (`PaletteOption`, `AdminPaletteOption`), so the dialog and the palette share one list.
 */
export interface PaletteCommandRow {
  /** What the palette lists, in the person's language. */
  label: string
  /** The palette's second line, such as where it acts. The dialog does not repeat it. */
  detail?: string
  /** The other words that find it. */
  aliases?: readonly string[]
  /** The keys of the shortcut that does the same, a sequence such as `g n` included. */
  shortcut?: string
}

/**
 * The dialog's "Palette commands" rows: each command once, named by its label, with the other
 * words that find it as a second line and its keys when it has any. While the single keys are
 * off, a command whose keys are a single key stays listed, because the palette still runs it, but
 * without those keys, which do nothing then.
 */
export function commandRows(
  commands: readonly PaletteCommandRow[],
  heading: string,
  singleKeys: boolean,
): { description: string; detail: string; keys?: string; group: string }[] {
  return commands.map((command) => {
    // The label, the palette's detail and repeats are left out; the English words that find a
    // command in every language (`englishWords`) are not aliases, so none of them is listed.
    const seen = new Set(
      [command.label, command.detail ?? ``].map((text) => text.toLocaleLowerCase()),
    )
    const aliases = (command.aliases ?? []).filter((alias) => {
      const key = alias.toLocaleLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    const keys = command.shortcut && (singleKeys || !isSingleKey(command.shortcut))
      ? command.shortcut
      : undefined
    return { description: command.label, detail: aliases.join(`, `), keys, group: heading }
  })
}

/** The rows every app starts with: `?` opens the list, and Escape closes what is open. */
export function generalRows(openShortcuts: () => void): ShortcutRow[] {
  return [
    {
      keys: "?",
      description: `Shortcuts.show`,
      group: SHORTCUT_GROUPS.general,
      run: openShortcuts,
    },
    { keys: "esc", description: `Shortcuts.close`, group: SHORTCUT_GROUPS.general },
  ]
}

/** Props of {@link ShortcutsList}. */
export interface ShortcutsProps {
  /** The app's registry: every row the dialog lists, and with `run`, what the keys do. */
  rows: readonly ShortcutRow[]
  /**
   * The commands of the app's search palette, listed after the rows under "Palette commands" with
   * the words that find them ({@link commandRows}). Left out, that group is not listed.
   */
  commands?: readonly PaletteCommandRow[]
  /** Whether the "Keyboard shortcuts" dialog is open. */
  open: boolean
  onOpen: () => void
  onClose: () => void
  /** Whether the single-key shortcuts are on, on this device. */
  singleKeys: boolean
  onSingleKeys: (on: boolean) => void
}

/**
 * The "Keyboard shortcuts" dialog: the rows that work now (preact-ui's `activeShortcuts`), the same list the
 * app binds, so it never shows a key that does nothing, then every command of the search palette
 * with the words that find it (`commands`). Its footer says when shortcuts do not
 * work and holds the switch that turns the single keys off on this device; once the switch is
 * pressed, the dialog keeps its height and scrolls so the switch stays under the pointer.
 */
export function ShortcutsList(
  { rows, commands, open, onClose, singleKeys, onSingleKeys }: ShortcutsProps,
): JSX.Element {
  const t = useAppText()
  const active = activeShortcuts(rows, singleKeys).map((row) => ({
    ...row,
    description: t.t(row.description),
    group: t.t(row.group),
  }))
  // Their labels are translated already, by the palette's registry.
  const listed = [
    ...active,
    ...commandRows(commands ?? [], t.t(SHORTCUT_GROUPS.commands), singleKeys),
  ]
  // The switch drops or restores the rows above it, so it would jump away from the pointer. A press
  // on the switch pins the dialog's height (it is centred, so its top stays too) and the list's
  // (the part above the footer, which scrolls its rows by itself, so rows that go or come back move
  // nothing below it) and the switch's row's, whose message below the switch shortens as the single
  // keys come back: shrinking, it would cut the room the dialog may scroll by. Should the switch
  // move all the same, the dialog scrolls by as much, and the switch stays where it was.
  // The pin is released once the pointer moves off the switch's row, on a window resize (a phone
  // rotating) and when the dialog closes; a press from the keyboard keeps it until a resize or the
  // close. A move, not `pointerleave`: Chromium fires that one when the rows shift under a still
  // pointer, which would release the pin the moment it is needed.
  const pinned = useRef<
    { dialog: HTMLDialogElement; list: HTMLElement; switchRow: HTMLElement; top: number } | null
  >(null)
  const release = useCallback(() => {
    if (!pinned.current) return
    const { dialog, list, switchRow } = pinned.current
    const view = dialog.ownerDocument.defaultView
    view?.removeEventListener("resize", release)
    view?.removeEventListener("pointermove", moveOff)
    dialog.style.removeProperty("height")
    switchRow.style.removeProperty("min-height")
    list.style.removeProperty("height")
    list.style.removeProperty("flex")
    pinned.current = null
  }, [])
  const moveOff = useCallback((event: PointerEvent) => {
    if (!pinned.current?.switchRow.contains(event.target as Node | null)) release()
  }, [])
  useEffect(() => release, [])
  useEffect(() => {
    if (!open) release()
  }, [open])
  useLayoutEffect(() => {
    const anchor = pinned.current
    if (!anchor) return
    const top = anchor.switchRow.getBoundingClientRect().top
    anchor.dialog.scrollTop += top - anchor.top
    anchor.top = anchor.switchRow.getBoundingClientRect().top
  }, [singleKeys])
  const keepHeight = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    const switchRow = event.currentTarget
    const dialog = switchRow.closest("dialog")
    const list = switchRow.closest("footer")?.previousElementSibling
    if (!dialog || !(list instanceof HTMLElement)) return
    dialog.style.height = `${dialog.offsetHeight}px`
    list.style.height = `${list.offsetHeight}px`
    list.style.flex = `none`
    switchRow.style.minHeight = `${switchRow.offsetHeight}px`
    pinned.current = { dialog, list, switchRow, top: switchRow.getBoundingClientRect().top }
    const view = dialog.ownerDocument.defaultView
    view?.addEventListener("resize", release)
    view?.addEventListener("pointermove", moveOff)
  }
  return (
    <ShortcutsDialog
      open={open}
      onClose={onClose}
      shortcuts={listed}
      class="sm:max-w-lg"
      footer={
        <div class="w-full" data-e2e="shortcuts-footer" onClickCapture={keepHeight}>
          <ToggleField
            id="single-key-shortcuts"
            label={t.t(`Shortcuts.switchLabel`)}
            value={singleKeys}
            onChange={onSingleKeys}
            description={singleKeys ? t.t(`Shortcuts.inFields`) : (
              <Rich
                parts={t.parts(`Shortcuts.off`)}
                tags={{ palette: () => <Kbd keys="mod+k" /> }}
              />
            )}
          />
        </div>
      }
    />
  )
}
