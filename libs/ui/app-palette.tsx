import type { JSX } from "preact"
import {
  CommandPalette,
  type CommandPaletteLabels,
  type CommandPaletteOption,
} from "@spy4x/preact-ui/command-palette"
import { isSingleKey } from "@spy4x/preact-ui/hotkeys"
import type { Translator } from "@spy4x/platform/universal/i18n"
import {
  APP_PATHS,
  CHAT_PATH,
  PROJECT_NEW_PATH,
  RINGMASTER_PATHS,
  SCREEN_PATHS,
} from "./shell/progressive.tsx"
import type { PageCommand } from "./shell/search-palette.tsx"
import { useAppText } from "./shell/i18n.ts"
import { englishText } from "./shell/message.ts"

/** The keys that open the palette from every page: Ctrl K (⌘K on a Mac), and `/`. */
export const PALETTE_HOTKEYS: readonly string[] = ["mod+k", "/"]

/** The keys that open the palette now: `/` only while the single-key shortcuts are on. */
export function paletteHotkeys(slashKey: boolean): readonly string[] {
  return slashKey ? PALETTE_HOTKEYS : PALETTE_HOTKEYS.filter((keys) => keys !== "/")
}

/** The `g` sequence that opens the profile, the settings of the account menu. */
export const PROFILE_KEYS = "g ,"

/** What a picked command asks the app to do. */
export type PaletteChoice =
  /** Go to a page of the app. */
  | { kind: "page"; href: string }
  /** Open the "Keyboard shortcuts" dialog. */
  | { kind: "shortcuts" }
  /** Sign out. */
  | { kind: "sign-out" }
  /** Run one of the open page's own commands, by its id. */
  | { kind: "command"; id: string }

/** A row of the palette, carrying what picking it does. */
interface PaletteOption extends CommandPaletteOption {
  choice: PaletteChoice
}

/** Props of {@link AppPalette}. */
export interface AppPaletteProps {
  /** Called with what the person picked, after the palette has closed. */
  onSelect: (choice: PaletteChoice) => void
  /** The open page's own commands, listed first. */
  pageCommands?: readonly PageCommand[]
  /** Whether "Connect an app" is listed: only the operator's apps can be approved. */
  connectApp?: boolean
  /**
   * Whether `/` opens the palette too, and the rows name their single keys. Defaults to `true`;
   * `false` while the person turned the single-key shortcuts off on this device. Ctrl K (⌘K) always
   * opens it.
   */
  singleKeys?: boolean
}

/** The palette's fixed words. */
function labels(t: Translator<string>): CommandPaletteLabels {
  return {
    search: t.t(`Palette.search`),
    placeholder: t.t(`Palette.placeholder`),
    close: t.t(`Palette.close`),
    empty: t.t(`Palette.empty`),
    loading: t.t(`Search.loading`),
    error: t.t(`Search.error`),
    stateChanged: (label, state) => t.t(`Search.stateChanged`, { label, state }),
    commandsHint: t.t(`Search.commandsHint`),
    withText: (label, text) => t.t(`Search.withText`, { label, text }),
    back: t.t(`Search.back`),
    recent: t.t(`Search.recent`),
    bestMatch: t.t(`Search.bestMatch`),
    results: (count) => t.t(`Search.results`, { count }),
    keysMove: t.t(`Search.keysMove`),
    keysOpen: t.t(`Search.keysOpen`),
    keysAlternative: t.t(`Search.keysAlternative`),
  }
}

/** The pages the palette goes to, with their keys and the other words that find them. */
const PAGES = [
  {
    key: `Palette.now`,
    href: RINGMASTER_PATHS.now,
    aliases: [`home`, `live`, `dashboard`],
  },
  {
    key: `Palette.needsYou`,
    href: RINGMASTER_PATHS.needsYou,
    aliases: [`needs you`, `answer`, `decisions`, `questions`, `queue`, `ответить`, `вопросы`],
  },
  {
    key: `Palette.projects`,
    href: RINGMASTER_PATHS.projects,
    aliases: [`repos`, `repositories`],
  },
  {
    key: `Palette.runs`,
    href: RINGMASTER_PATHS.runs,
    aliases: [`sessions`, `history`],
  },
  {
    key: `Palette.spend`,
    href: RINGMASTER_PATHS.spend,
    aliases: [`cost`, `budget`, `money`, `usage`],
  },
  {
    key: `Palette.limits`,
    href: RINGMASTER_PATHS.limits,
    aliases: [`limit`, `lead limit`, `budget`, `concurrency`, `slots`],
  },
  {
    key: `Palette.priorities`,
    href: RINGMASTER_PATHS.priorities,
    aliases: [`order`, `rank`, `queue`, `приоритеты`],
  },
  {
    key: `Palette.allGroups`,
    href: RINGMASTER_PATHS.allGroups,
    aliases: [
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
  },
  {
    key: `Palette.digests`,
    href: RINGMASTER_PATHS.digests,
    aliases: [`digest`, `report`, `nightly`, `daily report`],
  },
  {
    key: `Palette.weekly`,
    href: RINGMASTER_PATHS.weekly,
    aliases: [`week`, `ideas`, `shipped`, `approve`, `skip`, `идеи`],
  },
  {
    key: `Palette.chat`,
    href: CHAT_PATH,
    aliases: [`ask`, `question`, `chat`, `чат`, `вопрос`],
  },
  {
    key: `Palette.profile`,
    href: SCREEN_PATHS.profile,
    aliases: [`settings`, `account`],
  },
] as const

/**
 * Every command the palette lists, in its order: the open page's own, the pages, then Keyboard
 * shortcuts and Sign out. Each is found by its label, its English label in any language, and the
 * spec's other words for it. Seed's hidden features (notes, tags, groups, billing and the rest) have
 * none.
 */
export function paletteOptions(
  t: Translator<string>,
  { pageCommands = [], connectApp = false, singleKeys = true }: Omit<AppPaletteProps, "onSelect">,
): PaletteOption[] {
  const english = (key: string) => [englishText(key)]
  const goTo = t.t(`Shortcuts.goTo`)
  const general = t.t(`Shortcuts.general`)
  return [
    ...pageCommands.map((command): PaletteOption => ({
      id: `command-${command.id}`,
      label: command.label,
      aliases: [...command.englishWords ?? [], ...command.aliases ?? []],
      kbd: command.kbd && (singleKeys || !isSingleKey(command.kbd)) ? command.kbd : undefined,
      group: t.t(`Shortcuts.page`),
      choice: { kind: `command`, id: command.id },
    })),
    ...PAGES.map((page): PaletteOption => ({
      id: `page-${page.href}`,
      label: t.t(page.key),
      aliases: [...english(page.key), ...page.aliases],
      group: goTo,
      choice: { kind: `page`, href: page.href },
    })),
    {
      id: `add-project`,
      label: t.t(`Palette.addProject`),
      aliases: [...english(`Palette.addProject`), `register`, `new project`, `repo`],
      group: general,
      choice: { kind: `page`, href: PROJECT_NEW_PATH },
    },
    ...(connectApp
      ? [{
        id: `connect-app`,
        label: t.t(`ApiTokens.connectApp`),
        aliases: [
          ...english(`ApiTokens.connectApp`),
          `ai assistant`,
          `mcp`,
          `oauth`,
          `client id`,
          `client secret`,
          `app credentials`,
          `connector`,
          `claude`,
          `gemini`,
          `подключить приложение`,
          `ассистент`,
        ],
        group: general,
        choice: { kind: `page`, href: APP_PATHS.new } as const,
      }]
      : []),
    {
      id: `shortcuts`,
      label: t.t(`Palette.shortcuts`),
      aliases: [...english(`Palette.shortcuts`), `keys`, `hotkeys`, `help`],
      kbd: singleKeys ? `?` : undefined,
      group: general,
      choice: { kind: `shortcuts` },
    },
    {
      id: `sign-out`,
      label: t.t(`Palette.signOut`),
      aliases: [...english(`Palette.signOut`), `log out`, `logout`],
      group: general,
      choice: { kind: `sign-out` },
    },
  ]
}

/**
 * The command palette of the signed-in shell, opened with Ctrl K (⌘K on a Mac) or `/` from every
 * page, at every width. It draws no trigger: the rail is the only chrome, and the keys and the
 * "Keyboard shortcuts" dialog say how to open it. It lists Issuemill's pages and commands
 * ({@link paletteOptions}) and filters them itself, forgiving typos and the other keyboard layout.
 */
export function AppPalette({ onSelect, ...props }: AppPaletteProps): JSX.Element {
  const t = useAppText()
  return (
    <CommandPalette<PaletteOption>
      options={paletteOptions(t, props)}
      onSelect={(option) => onSelect(option.choice)}
      hotkeys={paletteHotkeys(props.singleKeys ?? true)}
      labels={labels(t)}
      trigger={() => null}
      dataE2E="palette"
    />
  )
}
