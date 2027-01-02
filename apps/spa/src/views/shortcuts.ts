import { CHAT_PATH, RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { GO_TO_KEYS } from "@ui/shell/frame.tsx"
import { PROFILE_KEYS } from "@ui/app-palette.tsx"
import { generalRows, SHORTCUT_GROUPS, type ShortcutRow } from "@ui/shell/shortcuts.tsx"
import type { PageCommand } from "@ui/shell/search-palette.tsx"
import type { GroupAction } from "@ui/groups/group-editor-screen.tsx"
import { englishText } from "@ui/shell/message.ts"
import type { Translator } from "@spy4x/platform/universal/i18n"
import { clip, waitingKey, type WaitingRow } from "@domain/engine"
import { UNDO_KEYS } from "./use-undo-toast.ts"

/** What the SPA's shortcuts act on. */
export interface SpaShortcutPorts {
  navigate: (href: string) => void
  openShortcuts: () => void
  /** The overview's own keys while it is open; `null` or left out on every other page. */
  overviewPage?: { openRange(): void; openCustomise(): void } | null
  /**
   * Whether the benchmark page is open; left out, it is not. Its Run and Copy buttons bind `r` and
   * `c` themselves (`BenchmarkScreen`), so these rows are listed only.
   */
  benchmarkPage?: boolean
  /**
   * The projects page's key while it is open; `null` or left out on every other page.
   * `addProject` is `null` while the server refuses the projects, so `c` is neither bound nor listed.
   */
  projectsPage?: { addProject: (() => void) | null } | null
  /** Whether Now is open, whose answer keys moved to the Needs you page. */
  nowPage?: boolean
  /** Whether the Needs you page is open, whose answer keys its screen binds and this list only names. */
  needsYouPage?: boolean
  /**
   * What `a` (Answer next) does on any page: navigates to `/needs-you` when unanswered items exist.
   */
  answerNext?: (() => void) | null
  /** Whether Runs is open, whose keys its screen binds and this list only names. */
  runsPage?: boolean
  /** Whether Spend is open, whose month keys its period picker binds and this list only names. */
  spendPage?: boolean
  /** Whether a project's page is open, whose `l` its screen binds and this list only names. */
  projectPage?: boolean
  /**
   * The open run's page, whose `m`, `p`, `i`, `.` and `s` its screen binds and this list only
   * names. `false` or left out on every other page.
   */
  runPage?: boolean
}

/**
 * The Needs you page's answer keys, listed only: `NeedsYouScreen` binds `j`, `k`, Alt with an
 * arrow (`MOVE_KEYS`, which also work while typing a note) and `DecisionCard`'s `1` to `9`, `e`
 * and `n` (`1` stands for all nine) and the undo keys. Answer next (`a`) is a General key.
 */
const NEEDS_YOU_ROWS = [
  { keys: "1", description: `Shortcuts.chooseOption` },
  { keys: "e", description: `Shortcuts.markDone` },
  { keys: "n", description: `Shortcuts.addNote` },
  { keys: "j", description: `Shortcuts.nextAsk` },
  { keys: "k", description: `Shortcuts.previousAsk` },
  { keys: "alt+arrowdown", description: `Shortcuts.nextAskTyping` },
  { keys: "alt+arrowup", description: `Shortcuts.previousAskTyping` },
  { keys: UNDO_KEYS, description: `Shortcuts.undoAnswer` },
] as const

/**
 * Runs' keys, listed only: its screen binds `f` and `x`, and its table's row cursor `j`, `k` and
 * Enter.
 */
const RUNS_ROWS = [
  { keys: "f", description: `Shortcuts.searchRuns` },
  { keys: "x", description: `Shortcuts.clearFilters` },
  { keys: "j", description: `Shortcuts.nextRun` },
  { keys: "k", description: `Shortcuts.previousRun` },
  { keys: "enter", description: `Shortcuts.openRun` },
] as const

/** Projects' row keys, listed only: its table's row cursor binds `j`, `k` and Enter. */
const PROJECTS_ROWS = [
  { keys: "j", description: `Shortcuts.nextProject` },
  { keys: "k", description: `Shortcuts.previousProject` },
  { keys: "enter", description: `Shortcuts.openProject` },
] as const

/** A project's page's key, listed only: its screen binds `l`, which focuses the lead limit. */
const PROJECT_ROWS = [
  { keys: "l", description: `Shortcuts.leadLimit` },
] as const

/**
 * A run's page's keys after `m` (on its message action), listed only:
 * its screen binds `p` (on its Open pull request action), `i`, `.`, `s` (on its Stop run action),
 * and `[` and `]` for the previous and next run.
 */
const RUN_ROWS = [
  { keys: "p", description: `Shortcuts.openPullRequest` },
  { keys: "i", description: `Shortcuts.openIssue` },
  { keys: ".", description: `Shortcuts.followTimeline` },
  { keys: "s", description: `Palette.stopRun` },
  { keys: "[", description: `Shortcuts.previousRun` },
  { keys: "]", description: `Shortcuts.nextRun` },
] as const

/** Spend's month keys, listed only: its period picker binds `[`, `]` and `t`. */
const SPEND_ROWS = [
  { keys: "[", description: `Shortcuts.previousMonth` },
  { keys: "]", description: `Shortcuts.nextMonth` },
  { keys: "t", description: `Shortcuts.thisMonth` },
] as const

/**
 * The SPA's keyboard shortcuts, the one list the "Keyboard shortcuts" dialog shows and the frame
 * binds, each described by a key of the `app` catalog: `?` and Escape, the palette's keys, which
 * the palette binds itself and this list only names, and a `g` sequence for each page of the rail
 * and for the profile. The projects page adds `c` for "Add project" while it is open and the server does not refuse it, and lists
 * its row keys ({@link PROJECTS_ROWS}). Seed's hidden pages keep their own keys while they are
 * open: the overview's `d` and `c`, and the benchmark's `r` and `c`. Now lists its answer keys
 * ({@link NOW_ROWS}), Spend its month keys ({@link SPEND_ROWS}), a project's page its lead
 * limit key ({@link PROJECT_ROWS}), and a run's page its keys ({@link RUN_ROWS}).
 */
export function spaShortcutRows(ports: SpaShortcutPorts): ShortcutRow[] {
  const { general, goTo, page } = SHORTCUT_GROUPS
  const go = (keys: string, description: string, href: string): ShortcutRow => ({
    keys,
    description,
    group: goTo,
    run: () => ports.navigate(href),
    href,
  })
  const [show, close] = generalRows(ports.openShortcuts)
  return [
    show,
    { keys: "mod+k", description: `Shortcuts.palette`, group: general },
    { keys: "/", description: `Shortcuts.palette`, group: general },
    // Now's Answer next binds `a` on Now; on any other page it opens the Needs you page.
    ...(ports.nowPage
      ? [{ keys: "a", description: `Palette.answerNext`, group: general }]
      : ports.answerNext
      ? [{ keys: "a", description: `Palette.answerNext`, group: general, run: ports.answerNext }]
      : []),
    close,
    go(GO_TO_KEYS.now, `Frame.now`, RINGMASTER_PATHS.now),
    go(GO_TO_KEYS.needsYou, `Frame.needsYou`, RINGMASTER_PATHS.needsYou),
    go(GO_TO_KEYS.projects, `Frame.projects`, RINGMASTER_PATHS.projects),
    go(GO_TO_KEYS.runs, `Frame.runs`, RINGMASTER_PATHS.runs),
    go(GO_TO_KEYS.spend, `Frame.spend`, RINGMASTER_PATHS.spend),
    go(GO_TO_KEYS.limits, `Frame.limits`, RINGMASTER_PATHS.limits),
    go(GO_TO_KEYS.chat, `Frame.chat`, CHAT_PATH),
    go(PROFILE_KEYS, `Shortcuts.profile`, SCREEN_PATHS.profile),
    ...(ports.projectsPage?.addProject
      ? [{
        keys: "c",
        description: `Palette.addProject`,
        group: page,
        run: ports.projectsPage.addProject,
      }]
      : []),
    ...(ports.projectsPage ? PROJECTS_ROWS.map((row) => ({ ...row, group: page })) : []),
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
        { keys: "r", description: `Shortcuts.runBenchmark`, group: page },
        { keys: "c", description: `Shortcuts.copyResults`, group: page },
      ]
      : []),
    ...(ports.needsYouPage ? NEEDS_YOU_ROWS.map((row) => ({ ...row, group: page })) : []),
    ...(ports.runsPage ? RUNS_ROWS.map((row) => ({ ...row, group: page })) : []),
    ...(ports.spendPage ? SPEND_ROWS.map((row) => ({ ...row, group: page })) : []),
    ...(ports.projectPage ? PROJECT_ROWS.map((row) => ({ ...row, group: page })) : []),
    ...(ports.runPage
      ? [
        {
          keys: "m",
          description: `RunMessage.action`,
        },
        ...RUN_ROWS,
      ].map((row) => ({ ...row, group: page }))
      : []),
  ]
}

/** The overview's commands in the palette, while the overview is open; labels are `app` keys. */
const OVERVIEW_COMMANDS = [
  { id: "overview-range", label: `Shortcuts.dateRange` },
  { id: "overview-customise", label: `Shortcuts.customise` },
] as const

/** The benchmark page's commands in the palette, while it is open. */
const BENCHMARK_COMMANDS = [
  { id: "benchmark-run", label: `Shortcuts.runBenchmark` },
  { id: "benchmark-copy", label: `Shortcuts.copyResults` },
] as const

/** What the open note page lets the palette do; see {@link NotePageActions}. */
export type NoteAction = "attach" | "duplicate" | "move" | "copyLink" | "delete"

/**
 * The open note page's commands that the palette may run: only those the page offers now are
 * present (a reader gets `copyLink` alone). `delete` opens the page's confirmation, never deletes.
 */
export type NotePageActions = Partial<Record<NoteAction, () => void>>

/**
 * The open tag page's commands: `delete` while its menu's "Delete tag" can be picked. It opens the
 * page's confirmation, never deletes.
 */
export type TagPageActions = Partial<Record<"delete", () => void>>

/**
 * The open group page's commands, as its "More actions" menu offers them to the person now. Both
 * exports download at once, as the menu's do; Transfer, Leave and Delete only open their dialogs.
 */
export type GroupPageActions = Partial<Record<GroupAction, () => void>>

/**
 * The actions of a page's menu (`groupMenuActions`, `tagMenuActions`) that the palette offers: those
 * the menu shows and lets the person pick now, mapped to `null`. A hidden or disabled item is left
 * out, since the palette cannot show the menu's reason line.
 */
export function readyActions<A extends string>(menu: Partial<Record<A, string | null>>): A[] {
  return (Object.keys(menu) as A[]).filter((action) => menu[action] === null)
}

/** One action command of a page: its id, the action it runs, its label key and extra words. */
interface ActionCommand<A extends string> {
  id: string
  action: A
  label: string
  aliases: readonly string[]
}

/**
 * The note page's commands in the palette, in the order listed, each shown only while the page
 * offers its action. Besides its English label, each is found by the words in `aliases`.
 */
const NOTE_COMMANDS: readonly ActionCommand<NoteAction>[] = [
  { id: "note-attach", action: "attach", label: `AppShell.attachFiles`, aliases: [] },
  {
    id: "note-duplicate",
    action: "duplicate",
    label: `AppShell.duplicateNote`,
    aliases: [`copy note`, `clone`, `дублировать`, `копия заметки`],
  },
  {
    id: "note-move",
    action: "move",
    label: `AppShell.moveNote`,
    aliases: [`move to group`, `перенести заметку`, `переместить`],
  },
  {
    id: "note-copy-link",
    action: "copyLink",
    label: `AppShell.copyNoteLink`,
    aliases: [`share link`, `url`, `ссылка`],
  },
  {
    id: "note-delete",
    action: "delete",
    label: `AppShell.deleteNote`,
    aliases: [`remove note`, `trash`, `удалить заметку`],
  },
]

/** The tag page's command in the palette, as {@link NOTE_COMMANDS}. */
const TAG_COMMANDS: readonly ActionCommand<"delete">[] = [
  {
    id: "tag-delete",
    action: "delete",
    label: `AppShell.deleteTag`,
    aliases: [`remove tag`, `trash`, `удалить метку`, `удалить тег`],
  },
]

/** The group page's commands in the palette, in its menu's order, as {@link NOTE_COMMANDS}. */
const GROUP_COMMANDS: readonly ActionCommand<GroupAction>[] = [
  {
    id: "group-transfer",
    action: "transfer",
    label: `AppShell.transferGroup`,
    aliases: [`hand over`, `new owner`, `передать группу`, `передать владение`],
  },
  {
    id: "group-export",
    action: "export",
    label: `AppShell.exportGroup`,
    aliases: [`download`, `backup`, `экспорт`, `скачать группу`],
  },
  {
    id: "group-export-spreadsheets",
    action: "exportSpreadsheets",
    label: `AppShell.exportGroupSpreadsheets`,
    aliases: [`csv`, `excel`, `zip`, `spreadsheet`, `accountant`, `таблицы`],
  },
  {
    id: "group-leave",
    action: "leave",
    label: `AppShell.leaveGroup`,
    aliases: [`quit group`, `exit group`, `покинуть группу`, `уйти из группы`],
  },
  {
    id: "group-delete",
    action: "delete",
    label: `AppShell.deleteGroup`,
    aliases: [`remove group`, `trash`, `удалить группу`],
  },
]

/** The pages whose palette commands each run one of the page's actions; `null` while not open. */
export interface ActionPages {
  noteEditor: NotePageActions | null
  tagEditor?: TagPageActions | null
  groupEditor?: GroupPageActions | null
}

/** Each open action page's commands that it offers now, with the action each runs. */
function offeredCommands(
  open: ActionPages,
): { id: string; label: string; aliases: readonly string[]; run: () => void }[] {
  const offered = <A extends string>(
    commands: readonly ActionCommand<A>[],
    actions: Partial<Record<A, () => void>> | null | undefined,
  ) =>
    commands.flatMap((command) => {
      const run = actions?.[command.action]
      return run ? [{ ...command, run }] : []
    })
  return [
    ...offered(NOTE_COMMANDS, open.noteEditor),
    ...offered(TAG_COMMANDS, open.tagEditor),
    ...offered(GROUP_COMMANDS, open.groupEditor),
  ]
}

/** Runs the open page's action command `id`, if that page offers it now. */
export function runActionCommand(id: string, open: ActionPages): void {
  offeredCommands(open).find((command) => command.id === id)?.run()
}

/** How many characters of an ask's title a palette label shows before "…". */
export const ASK_LABEL_CHARS = 60

/**
 * The longest word a palette label keeps whole: shorter than a line of the palette on a phone, so
 * the label wraps at spaces only. A longer word, broken mid-word in a right-to-left label, made the
 * palette's two-line cut drop the word's start instead of its end.
 */
export const ASK_WORD_CHARS = 30

/** `text` with every word longer than {@link ASK_WORD_CHARS} cut to that length, ending in "…". */
function shortWords(text: string): string {
  return text.replace(/\S+/g, (word) => clip(word, ASK_WORD_CHARS))
}

/**
 * Wraps `text` in Unicode first-strong isolate marks (U+2068 … U+2069), dropping any isolate marks
 * it already holds, so a stray one in an ask's title cannot end the isolate early.
 */
export function isolate(text: string): string {
  return `⁨${text.replace(/[⁦-⁩]/g, ``)}⁩`
}

/** The palette command id that opens the decision dock on the ask with `key`. */
export const NOW_ASK_COMMAND = `now-ask:`

/**
 * Now's commands while it is open, over its unanswered rows: Answer next while any waits, then
 * Answer for each decision or question and Mark done for each other row, every one opening the
 * decision dock on its ask. Each is found by its English label, with the whole title, and the
 * spec's other words for it.
 */
function nowCommands(t: Translator<string>, rows: readonly WaitingRow[]): PageCommand[] {
  const waiting = rows.filter((row) => row.answer === null)
  const next: PageCommand[] = waiting.length === 0 ? [] : [{
    id: `now-next`,
    label: t.t(`Palette.answerNext`),
    aliases: [englishText(`Palette.answerNext`)],
  }]
  return [
    ...next,
    ...waiting.map((row): PageCommand => {
      const answer = row.kind === `decision` || row.kind === `question`
      const key = answer ? `Palette.answerAsk` : `Palette.markDone`
      const name = answer ? `question` : `title`
      return {
        id: `${NOW_ASK_COMMAND}${waitingKey(row)}`,
        // Isolated, so an English title inside an Arabic label keeps its own direction when cut.
        label: t.t(key, { [name]: isolate(clip(shortWords(row.title), ASK_LABEL_CHARS)) }),
        aliases: [
          englishText(key, { [name]: row.title }),
          ...(answer ? [`reply`, `decide`] : [`done`, `close`, `resolve`]),
        ],
      }
    }),
  ]
}

/** The palette command id that focuses Runs' search. */
export const RUNS_SEARCH_COMMAND = `runs-search`

/** The palette command id that clears Runs' search and filters. */
export const RUNS_CLEAR_COMMAND = `runs-clear`

/** Runs' commands while it is open: Search runs, and Clear filters while any filter is set. */
function runsCommands(t: Translator<string>, filtered: boolean): PageCommand[] {
  const search: PageCommand = {
    id: RUNS_SEARCH_COMMAND,
    label: t.t(`Shortcuts.searchRuns`),
    aliases: [englishText(`Shortcuts.searchRuns`), `filter runs`, `find a run`],
  }
  return filtered
    ? [search, {
      id: RUNS_CLEAR_COMMAND,
      label: t.t(`Shortcuts.clearFilters`),
      aliases: [englishText(`Shortcuts.clearFilters`), `reset filters`, `show all runs`],
    }]
    : [search]
}

/** The palette command id that focuses a project's lead limit. */
export const PROJECT_LEAD_LIMIT_COMMAND = `project-lead-limit`

/** The palette command id that opens a project's "Stop all runs" confirmation. */
export const PROJECT_STOP_ALL_COMMAND = `project-stop-all`

/** A project's commands while its page is open: the lead limit, and Stop all runs while any runs. */
function projectCommands(t: Translator<string>, stopAll: boolean): PageCommand[] {
  const limit: PageCommand = {
    id: PROJECT_LEAD_LIMIT_COMMAND,
    label: t.t(`Shortcuts.leadLimit`),
    aliases: [englishText(`Shortcuts.leadLimit`), `max leads`, `concurrency`, `turn off the lead`],
  }
  return stopAll
    ? [limit, {
      id: PROJECT_STOP_ALL_COMMAND,
      label: t.t(`Palette.stopAllRuns`),
      aliases: [englishText(`Palette.stopAllRuns`), `cancel runs`, `kill runs`],
    }]
    : [limit]
}

/** The palette command id that opens the run's pull request. */
export const RUN_PR_COMMAND = `run-pr`

/** The palette command id that opens the run's issue on GitHub. */
export const RUN_ISSUE_COMMAND = `run-issue`

/** The palette command id that follows or pauses the run's timeline. */
export const RUN_FOLLOW_COMMAND = `run-follow`

/** The palette command id that opens the run's Stop dialog. */
export const RUN_STOP_COMMAND = `run-stop`

/** The palette command id that opens the run that started just before the open one. */
export const RUN_PREVIOUS_COMMAND = `run-previous`

/** The palette command id that opens the run that started just after the open one. */
export const RUN_NEXT_COMMAND = `run-next`

/** The palette command id that opens a new chat about the open run. */
export const RUN_ASK_COMMAND = `run-ask`

/** The palette command id that opens the message form of the open run (spy4x/ringmaster#512). */
export const RUN_MESSAGE_COMMAND = `run-message`

/** What a run's open page can do, for its palette commands. */
export interface RunCommandState {
  pr: string | null
  issue: string | null
  live: boolean
  /** Whether this person may message the run: an administrator, while the run goes. */
  message?: boolean
  /** Whether this person may ask about the run: an administrator. */
  ask?: boolean
  stop?: boolean
  previous?: boolean
  next?: boolean
}

/**
 * A run's commands while its page is open, each only when it can act: a message to the run while
 * it goes, for an administrator, its pull request once the
 * run ended with one, its issue, following the timeline while the run goes, Stop run while it
 * can be stopped, Ask about this run for an administrator, and the previous and next run while
 * there is one.
 */
function runCommands(t: Translator<string>, run: RunCommandState): PageCommand[] {
  const command = (id: string, key: string, aliases: string[]): PageCommand => ({
    id,
    label: t.t(key),
    aliases: [englishText(key), ...aliases],
  })
  return [
    ...(run.message
      ? [command(RUN_MESSAGE_COMMAND, `RunMessage.action`, [
        `message`,
        `steer`,
        `tell`,
        `say`,
        `write`,
        `nudge`,
      ])]
      : []),
    ...(run.pr ? [command(RUN_PR_COMMAND, `Shortcuts.openPullRequest`, [`pr`, `merge`])] : []),
    ...(run.issue ? [command(RUN_ISSUE_COMMAND, `Shortcuts.openIssue`, [`github`, `ticket`])] : []),
    ...(run.live
      ? [command(RUN_FOLLOW_COMMAND, `Shortcuts.followTimeline`, [`pause`, `live`, `tail`])]
      : []),
    ...(run.stop ? [command(RUN_STOP_COMMAND, `Palette.stopRun`, [`kill`, `cancel`, `halt`])] : []),
    ...(run.ask ? [command(RUN_ASK_COMMAND, `Chat.askRun`, [`chat`, `question`, `why`])] : []),
    ...(run.previous
      ? [command(RUN_PREVIOUS_COMMAND, `Shortcuts.previousRun`, [`older run`, `earlier run`])]
      : []),
    ...(run.next
      ? [command(RUN_NEXT_COMMAND, `Shortcuts.nextRun`, [`newer run`, `later run`])]
      : []),
  ]
}

/**
 * The open page's commands in the palette, if it has any: labelled in the translator's language,
 * found by their English label and their aliases too, and showing the keys of the shortcut row
 * with the same label. On a note, tag or group page, only the commands that page offers now. `now`
 * is Now's "Needs you" rows while Now is open, `runs` whether Runs is open and any of its filters
 * set, `project` whether a project's page is open and can stop its runs, and `run` what a run's
 * open page can do.
 */
export function pageCommands(
  t: Translator<string>,
  open: {
    overview: boolean
    benchmark: boolean
    now?: readonly WaitingRow[] | null
    runs?: { filtered: boolean } | null
    project?: { stopAll: boolean } | null
    run?: RunCommandState | null
  } & ActionPages,
  rows: readonly ShortcutRow[],
): PageCommand[] | undefined {
  const actions = offeredCommands(open)
  const own:
    | readonly { id: string; label: string; aliases?: readonly string[] }[]
    | undefined = open.overview
      ? OVERVIEW_COMMANDS
      : open.benchmark
      ? BENCHMARK_COMMANDS
      : open.noteEditor || open.tagEditor || open.groupEditor
      ? actions
      : undefined
  const commands: PageCommand[] | undefined = own
    ? own.map((command) => ({
      id: command.id,
      label: t.t(command.label),
      aliases: command.aliases,
      englishWords: [englishText(command.label)],
    }))
    : open.now
    ? nowCommands(t, open.now)
    : open.runs
    ? runsCommands(t, open.runs.filtered)
    : open.project
    ? projectCommands(t, open.project.stopAll)
    : open.run
    ? runCommands(t, open.run)
    : undefined
  const keys = new Map(rows.map((row) => [t.t(row.description), row.keys]))
  return commands?.map((command) => ({ ...command, kbd: keys.get(command.label) }))
}
