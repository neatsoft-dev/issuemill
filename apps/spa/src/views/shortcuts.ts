import { RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/progressive.tsx"
import { GO_TO_KEYS } from "@ui/frame.tsx"
import { PROFILE_KEYS } from "@ui/app-palette.tsx"
import { generalRows, SHORTCUT_GROUPS, type ShortcutRow } from "@ui/shortcuts.tsx"
import type { PageCommand } from "@ui/search-palette.tsx"
import { englishText } from "@ui/message.ts"
import type { Translator } from "@spy4x/platform/universal/i18n"

/** What the SPA's shortcuts act on. */
export interface SpaShortcutPorts {
  navigate: (href: string) => void
  openShortcuts: () => void
  /** The overview's own keys while it is open; `null` or left out on every other page. */
  overviewPage?: { openRange(): void; openCustomise(): void } | null
  /** The benchmark page's keys while it is open; `null` or left out on every other page. */
  benchmarkPage?: { run(): void; copy(): void } | null
  /** The projects page's key while it is open; `null` or left out on every other page. */
  projectsPage?: { addProject(): void } | null
}

/**
 * The SPA's keyboard shortcuts, the one list the "Keyboard shortcuts" dialog shows and the frame
 * binds, each described by a key of the `app` catalog: `?` and Escape, the palette's keys, which
 * the palette binds itself and this list only names, and a `g` sequence for each page of the rail
 * and for the profile. The projects page adds `c` for "Add project" while it is open. Seed's hidden
 * pages keep their own keys while they are open: the overview's
 * `d` and `c`, and the benchmark's `r` and `c`.
 */
export function spaShortcutRows(ports: SpaShortcutPorts): ShortcutRow[] {
  const { general, goTo, page } = SHORTCUT_GROUPS
  const go = (keys: string, description: string, href: string): ShortcutRow => ({
    keys,
    description,
    group: goTo,
    run: () => ports.navigate(href),
  })
  const [show, close] = generalRows(ports.openShortcuts)
  return [
    show,
    { keys: "mod+k", description: `Shortcuts.palette`, group: general },
    { keys: "/", description: `Shortcuts.palette`, group: general },
    close,
    go(GO_TO_KEYS.now, `Frame.now`, RINGMASTER_PATHS.now),
    go(GO_TO_KEYS.projects, `Frame.projects`, RINGMASTER_PATHS.projects),
    go(GO_TO_KEYS.runs, `Frame.runs`, RINGMASTER_PATHS.runs),
    go(GO_TO_KEYS.spend, `Frame.spend`, RINGMASTER_PATHS.spend),
    go(PROFILE_KEYS, `Shortcuts.profile`, SCREEN_PATHS.profile),
    ...(ports.projectsPage
      ? [{
        keys: "c",
        description: `Palette.addProject`,
        group: page,
        run: ports.projectsPage.addProject,
      }]
      : []),
    ...(ports.overviewPage
      ? [
        {
          keys: "d",
          description: `Shortcuts.dateRange`,
          group: page,
          run: ports.overviewPage.openRange,
        },
        {
          keys: "c",
          description: `Shortcuts.customise`,
          group: page,
          run: ports.overviewPage.openCustomise,
        },
      ]
      : []),
    ...(ports.benchmarkPage
      ? [
        {
          keys: "r",
          description: `Shortcuts.runBenchmark`,
          group: page,
          run: ports.benchmarkPage.run,
        },
        {
          keys: "c",
          description: `Shortcuts.copyResults`,
          group: page,
          run: ports.benchmarkPage.copy,
        },
      ]
      : []),
  ]
}

/** The overview's commands in the palette, while the overview is open; labels are `app` keys. */
const OVERVIEW_COMMANDS = [
  { id: "overview-range", label: `Shortcuts.dateRange` },
  { id: "overview-customise", label: `Shortcuts.customise` },
] as const

/** The note page's command in the palette, while a note an editor can change is open. */
const NOTE_COMMANDS = [{ id: "note-attach", label: `AppShell.attachFiles` }] as const

/**
 * The open page's commands in the palette, if it has any: labelled in the translator's language,
 * and found by their English label too.
 */
export function pageCommands(
  t: Translator<string>,
  open: { overview: boolean; noteEditor: boolean },
): PageCommand[] | undefined {
  const commands = open.overview ? OVERVIEW_COMMANDS : open.noteEditor ? NOTE_COMMANDS : undefined
  return commands?.map((command) => ({
    id: command.id,
    label: t.t(command.label),
    aliases: [englishText(command.label)],
  }))
}
