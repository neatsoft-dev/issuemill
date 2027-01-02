import type { ComponentChildren, JSX, RefObject } from "preact"
import { useRef } from "preact/hooks"
import {
  IconAdjustmentsHorizontal,
  IconChatBubble,
  IconDollar,
  IconFlag,
  IconFolder,
  IconPlayCircle,
  IconSearch,
  IconZap,
} from "@spy4x/preact-icons"
import {
  AppShell,
  type AppShellConnection,
  type AppShellItem,
} from "@spy4x/preact-system/app-shell"
import { RailEntry, type RailItem } from "@spy4x/preact-system/rail"
import { IconIssuemill } from "../brand-icon.tsx"
import { BrandMark } from "@spy4x/preact-ui/brand-mark"
import { Button } from "@spy4x/preact-ui/button"
import { Link } from "@spy4x/preact-ui/link"
import { LanguageButton } from "@spy4x/preact-ui/language-picker"
import type { AccountMenuLanguage } from "@spy4x/preact-system/account-menu"
import { PRODUCT_NAME } from "./brand.ts"
import { GroupPicker, type GroupPickerData, GroupSheet } from "../groups/group-picker.tsx"
import {
  CHAT_PATH,
  type Navigate,
  RINGMASTER_PATHS,
  SCREEN_PATHS,
  ScreenForm,
} from "./progressive.tsx"
import { ShortcutsList, type ShortcutsProps } from "./shortcuts.tsx"
import { openSearch, searchHotkeys } from "./search-palette.tsx"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { useAppText } from "./i18n.ts"

/**
 * The `g` sequence that opens each page of the rail. The shortcuts dialog and the palette name them;
 * the rail cannot, since `aria-keyshortcuts` and the rail's tooltip take one key press only.
 */
export const GO_TO_KEYS = {
  now: "g n",
  needsYou: "g a",
  projects: "g p",
  runs: "g r",
  spend: "g s",
  limits: "g l",
  chat: "g c",
} as const

/**
 * Issuemill's seven pages, in the order the rail shows them: Now, Needs you, Projects, Runs,
 * Spend, Limits and Chat. The phone tab bar takes the first four and keeps its last slot for the
 * Account sheet, which lists Spend, Limits and Chat (the library's `AppShell` sends every item past
 * four there). Labels come from `t`, the app's translator. `needsYou` is the Do first count
 * (Needs you's badge) and `nowAlarms` is sign-ins plus held groups (Now's badge); `0` draws none.
 */
export function navItems(
  t: Translator<string>,
  needsYou = 0,
  nowAlarms = 0,
): AppShellItem[] {
  return [
    {
      key: "now",
      label: t.t("Frame.now"),
      href: RINGMASTER_PATHS.now,
      Icon: IconZap,
      counter: nowAlarms,
    },
    {
      key: "needsYou",
      label: t.t("Frame.needsYou"),
      href: RINGMASTER_PATHS.needsYou,
      Icon: IconFlag,
      counter: needsYou,
    },
    {
      key: "projects",
      label: t.t("Frame.projects"),
      href: RINGMASTER_PATHS.projects,
      Icon: IconFolder,
    },
    {
      key: "runs",
      label: t.t("Frame.runs"),
      href: RINGMASTER_PATHS.runs,
      Icon: IconPlayCircle,
    },
    {
      key: "spend",
      label: t.t("Frame.spend"),
      href: RINGMASTER_PATHS.spend,
      Icon: IconDollar,
    },
    {
      key: "limits",
      label: t.t("Frame.limits"),
      href: RINGMASTER_PATHS.limits,
      Icon: IconAdjustmentsHorizontal,
    },
    {
      key: "chat",
      label: t.t("Frame.chat"),
      href: CHAT_PATH,
      Icon: IconChatBubble,
    },
  ]
}

/** Where the live connection to the API stands; the shell shows it while it is not live. */
export type ConnectionStatus = AppShellConnection

/** Who is signed in, as the account menu shows it. */
export interface FrameUser {
  firstName: string
  lastName: string
  /** The address the account signs in with; left out or `null` while unknown or for a username. */
  email?: string | null
  /** Their profile picture's address, shown in the account entry; left out for initials. */
  avatarUrl?: string
}

/** A theme the person can choose; `"system"` follows the device. */
export type ThemeChoice = "system" | "light" | "dark"

/**
 * The slice of the app's theme store the account menu reads and writes, described by shape so this
 * package imports no store: `createThemeStore()` from `@spy4x/preact-signals/theme` satisfies it.
 */
export interface FrameTheme {
  readonly preference: { readonly value: ThemeChoice }
  set(preference: ThemeChoice): void
}

/**
 * The user's full name, else the e-mail address, else `fallback` ("User" in the person's
 * language): how the account entry names them.
 */
export function displayName(user: FrameUser, fallback = "User"): string {
  return `${user.firstName} ${user.lastName}`.trim() || user.email || fallback
}

/**
 * The search's entry, drawn by the library as the rail's other cells and the sheet's other rows. It
 * names the palette's keys, so the rail's tooltip reads "Search (Ctrl+K)" and a screen reader hears
 * them; the palette binds them itself. `/` is named only while the single keys are on.
 */
function searchEntry(slashKey: boolean, label: string): RailItem {
  return { key: "search", label, Icon: IconSearch, keyshortcuts: searchHotkeys(slashKey) }
}

/** The "Search" entries of {@link useSearchEntries}, and the ref of the palette's container. */
export interface SearchEntries {
  /** The container the palette is drawn in, once, inside the shell's page column. */
  root: RefObject<HTMLDivElement>
  /** The rail's cell. */
  rail: JSX.Element
  /** The phone Account sheet's row. */
  sheet: JSX.Element
}

/**
 * The "Search" entries a signed-in shell draws in its rail and in the phone's Account sheet, both
 * opening the palette drawn inside `root` ({@link openSearch}). Choosing it in the sheet closes the
 * sheet, which gives focus back to "Account", and then opens the palette; closing the palette
 * gives focus back to "Account" again.
 */
export function useSearchEntries(slashKey: boolean, label: string): SearchEntries {
  const root = useRef<HTMLDivElement>(null)
  const sheetRow = useRef<HTMLDivElement>(null)
  const item = searchEntry(slashKey, label)
  const open = () => openSearch(root.current)
  const openFromSheet = () => {
    const sheet = sheetRow.current?.closest("dialog")
    if (!sheet?.open) return open()
    // The entry closes the sheet after this; the palette opens once it has, so the sheet's own
    // close handler, which focuses "Account", runs first and the palette's field keeps focus.
    sheet.addEventListener("close", open, { once: true })
  }
  return {
    root,
    rail: (
      <div data-e2e="shell-search-rail">
        <RailEntry item={item} place="rail" navigate={open} />
      </div>
    ),
    sheet: (
      <div ref={sheetRow} data-e2e="shell-search-sheet">
        <RailEntry item={item} place="sheet" navigate={openFromSheet} />
      </div>
    ),
  }
}

/** An app's keyboard shortcuts, as the frame draws them; see {@link ShortcutsList}. */
export interface FrameShortcuts extends ShortcutsProps {
  /**
   * Whether the account menu lists "Keyboard shortcuts". The app passes whether the device has a
   * fine pointer (`(any-pointer: fine)`): a phone without a keyboard has no use for the list.
   */
  inMenu: boolean
}

/**
 * The account menu's "Keyboard shortcuts" entry, when the frame has shortcuts to list; `label` is
 * the entry's name in the person's language.
 */
export function shortcutsMenuItems(
  shortcuts: FrameShortcuts | undefined,
  label: string,
) {
  return shortcuts?.inMenu
    ? [{
      label,
      onClick: shortcuts.onOpen,
      dataE2E: "account-shortcuts",
      // Shown, and announced as `aria-keyshortcuts`, only while `?` works.
      keyshortcuts: shortcuts.singleKeys ? ["?"] : undefined,
    }]
    : []
}

/**
 * The signed-in frame: the library's `AppShell`, which draws every piece of chrome the same way in
 * every app, fed with Issuemill's data. The rail is the only chrome.
 *
 * - The top of the 72 px rail is the group switcher ({@link GroupPicker}) when `groupPicker` is
 *   given: the group Limits and Projects show.
 * - The middle of the 72 px rail is Issuemill's seven pages ({@link navItems}), Now with the count
 *   of alarms and Needs you with the count of Do first items.
 * - The bottom is the connection while it is not live, then the account menu: the person's name and
 *   portrait, which open the profile, then Keyboard shortcuts on a device with a fine pointer, then
 *   Sign out. The theme is chosen on the profile only.
 *
 * On a phone the tab bar holds the first four pages, and its last slot is "Account": the avatar,
 * opening a sheet with Spend, Limits and Chat, the groups ({@link GroupSheet}) and the account's choices.
 *
 * Seed's notes, tags, groups, notifications and billing keep their pages, reached by address, but
 * the frame links to none of them.
 *
 * `shortcuts` draws the "Keyboard shortcuts" dialog; the app binds the keys ({@link ShortcutsList}).
 * `palette` is drawn once, at the end of the page's column, with no trigger of its own: it binds
 * its keys itself (`AppPalette`).
 *
 * Every page sits in one centred column of 48 rem; `wide` gives a data table 64 rem, and a form
 * never needs it. `banner` shows at the top of that column, above the page's own header, such as
 * the request to verify the e-mail address. Screens set no width of their own. Signed-out screens
 * use {@link PublicFrame} instead.
 *
 * The navigation entries are real links; with `navigate`, a plain click on one goes through the
 * app's router instead of loading the page, and a Ctrl- or middle-click still opens a new tab.
 */
export function AppFrame(
  {
    user,
    connection,
    currentPath,
    navigate,
    onSignOut,
    groupPicker,
    banner,
    needsYou = 0,
    nowAlarms = 0,
    palette,
    shortcuts,
    language,
    wide = false,
    children,
  }: {
    user: FrameUser
    connection?: ConnectionStatus
    /** The address of the page shown: its entry is marked, and a page inside a section marks it. */
    currentPath?: string
    navigate?: Navigate
    onSignOut: () => void
    /** The person's groups and the selected one, for the switcher. Left out, the rail has none. */
    groupPicker?: GroupPickerData
    banner?: ComponentChildren
    /** How many Do first items wait for the owner: Needs you's badge. `0` draws none. */
    needsYou?: number
    /** How many alarms (sign-ins + held groups) wait on Now: Now's badge. `0` draws none. */
    nowAlarms?: number
    /** The command palette, drawn once. Left out, the frame has none. */
    palette?: ComponentChildren
    /** The app's keyboard shortcuts and their dialog. Left out, the frame binds none. */
    shortcuts?: FrameShortcuts
    /** The interface language and its switch: the account menu's "Language" entry. */
    language?: AccountMenuLanguage
    /** Gives the page the wider column (64 rem), for a data table that needs it. */
    wide?: boolean
    children: ComponentChildren
  },
): JSX.Element {
  const t = useAppText()
  const name = displayName(user, t.t("Frame.user"))
  // A person known only by the address would read it twice.
  const email = user.email && user.email !== name ? user.email : undefined
  return (
    <AppShell
      // Keep phone tabs below the scrollable page, clear of steppers and account actions.
      class={currentPath === RINGMASTER_PATHS.priorities || currentPath === RINGMASTER_PATHS.limits
        ? "max-md:h-dvh max-md:[&>main]:overflow-y-auto max-md:[&>main]:scroll-py-2"
        : undefined}
      items={navItems(t, needsYou, nowAlarms)}
      currentPath={currentPath}
      navigate={navigate}
      labels={{ counter: (count) => t.t("Frame.needsYouCount", { count }) }}
      switcher={groupPicker &&
        ((place) =>
          place === "sheet"
            ? <GroupSheet {...groupPicker} navigate={navigate} />
            : <GroupPicker {...groupPicker} navigate={navigate} />)}
      account={{
        user: { name, email, avatarUrl: user.avatarUrl },
        headerHref: SCREEN_PATHS.profile,
        items: shortcutsMenuItems(shortcuts, t.t("Frame.shortcuts")),
        signOut: { label: t.t("Frame.signOut"), onClick: onSignOut },
        language,
      }}
      connection={connection}
      banner={banner}
      width={wide ? "wide" : "default"}
    >
      {children}
      {palette}
      {shortcuts && <ShortcutsList {...shortcuts} />}
    </AppShell>
  )
}

/**
 * The product's mark and name above the signed-out pages. It leads to `/`, which the sign-in gate
 * answers.
 */
function Brand({ navigate }: { navigate?: Navigate }): JSX.Element {
  return (
    <Link
      href={SCREEN_PATHS.home}
      navigate={navigate}
      class="flex shrink-0 items-center gap-2 rounded-md"
    >
      <BrandMark Icon={IconIssuemill} name={PRODUCT_NAME} />
    </Link>
  )
}

/** "Sign out" as a form whose submit the app takes through `onSignOut`. */
function SignOutForm({ onSignOut }: { onSignOut: () => void }): JSX.Element {
  return (
    <ScreenForm onSubmit={onSignOut}>
      <Button type="submit" variant="ghost" data-e2e="signout">
        {useAppText().t("Frame.signOut")}
      </Button>
    </ScreenForm>
  )
}

/**
 * The frame for sign-in, sign-up, the second factor and the other signed-out pages: the brand above
 * a narrow, centred column, aligned with it. A user who passed the password step but not the second
 * factor also gets Sign out. With `language`, the header offers the language too, by its own name, so
 * a visitor who landed in a language they cannot read finds theirs before signing in.
 */
export function PublicFrame(
  { canSignOut, onSignOut, navigate, language, children }: {
    canSignOut: boolean
    onSignOut: () => void
    navigate?: Navigate
    /** The interface language and its switch. Left out, the header offers none. */
    language?: AccountMenuLanguage
    children: ComponentChildren
  },
): JSX.Element {
  return (
    <div class="flex min-h-dvh flex-col">
      <header class="mx-auto flex w-full max-w-md items-center justify-between gap-4 px-4 pt-8 pb-6 sm:pt-16">
        <Brand navigate={navigate} />
        <div class="flex items-center gap-2">
          {language && <LanguageButton {...language} buttonDataE2E="public-language" />}
          {canSignOut && <SignOutForm onSignOut={onSignOut} />}
        </div>
      </header>
      <main class="mx-auto w-full max-w-md px-4 pb-12">{children}</main>
    </div>
  )
}
