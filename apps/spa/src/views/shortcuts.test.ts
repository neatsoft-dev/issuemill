import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { CHAT_PATH, isHiddenPath, RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/shell/progressive.tsx"
import { SHORTCUT_GROUPS } from "@ui/shell/shortcuts.tsx"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"
import type { WaitingRow } from "@domain/engine"
import { GroupRole } from "@domain/groups"
import { LANGUAGES } from "@domain/identity"
import { groupMenuActions } from "@ui/groups/group-editor-screen.tsx"
import { importCatalog } from "../../../../i18n/stamp.ts"
import {
  ASK_LABEL_CHARS,
  ASK_WORD_CHARS,
  NOW_ASK_COMMAND,
  pageCommands,
  PROJECT_LEAD_LIMIT_COMMAND,
  PROJECT_STOP_ALL_COMMAND,
  readyActions,
  RUN_ASK_COMMAND,
  RUN_FOLLOW_COMMAND,
  RUN_ISSUE_COMMAND,
  RUN_MESSAGE_COMMAND,
  RUN_NEXT_COMMAND,
  RUN_PR_COMMAND,
  RUN_PREVIOUS_COMMAND,
  RUN_STOP_COMMAND,
  runActionCommand,
  RUNS_CLEAR_COMMAND,
  RUNS_SEARCH_COMMAND,
  spaShortcutRows,
} from "./shortcuts.ts"

function rows(onOverview = false) {
  const seen = { navigated: [] as string[], shortcuts: 0, range: 0, customise: 0 }
  const list = spaShortcutRows({
    navigate: (href) => void seen.navigated.push(href),
    openShortcuts: () => void seen.shortcuts++,
    overviewPage: onOverview
      ? { openRange: () => void seen.range++, openCustomise: () => void seen.customise++ }
      : null,
  })
  return { list, seen }
}

describe("SPA keyboard shortcuts", () => {
  it("goes to Now, Needs you, Projects, Runs, Spend, Limits, Chat and the profile with g n, g a, g p, g r, g s, g l, g c and g ,", () => {
    const { list, seen } = rows()
    const goTo = list.filter((row) => row.group === SHORTCUT_GROUPS.goTo)
    expect(goTo.map((row) => row.keys)).toEqual([
      "g n",
      "g a",
      "g p",
      "g r",
      "g s",
      "g l",
      "g c",
      "g ,",
    ])
    for (const row of goTo) row.run!()
    expect(seen.navigated).toEqual([
      RINGMASTER_PATHS.now,
      RINGMASTER_PATHS.needsYou,
      RINGMASTER_PATHS.projects,
      RINGMASTER_PATHS.runs,
      RINGMASTER_PATHS.spend,
      RINGMASTER_PATHS.limits,
      CHAT_PATH,
      SCREEN_PATHS.profile,
    ])
  })

  it("names on each g row the page it opens, so the frame shows its keys on that page's entry", () => {
    const { list, seen } = rows()
    const goTo = list.filter((row) => row.keys.startsWith("g "))
    for (const row of goTo) row.run!()
    expect(goTo.map((row) => row.href)).toEqual(seen.navigated)
    expect(list.filter((row) => !row.keys.startsWith("g ") && row.href !== undefined)).toEqual([])
  })

  it("lists the benchmark's r and c while it is open without binding them, since its buttons do", () => {
    const page = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      benchmarkPage: true,
    }).filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.run])).toEqual([["r", undefined], ["c", undefined]])
  })

  it("has no key that leads to one of Seed's hidden features, nor New note's n or Undo", () => {
    const { list, seen } = rows()
    for (const row of list) row.run?.()
    expect(seen.navigated.filter(isHiddenPath)).toEqual([])
    const keys = list.map((row) => row.keys)
    for (const gone of ["g o", "g t", "g g", "g i", "n", "mod+z"]) {
      expect(keys).not.toContain(gone)
    }
  })

  it("opens the shortcuts list with ?", () => {
    const { list, seen } = rows()
    list.find((row) => row.keys === "?")!.run!()
    expect(seen).toEqual({ navigated: [], shortcuts: 1, range: 0, customise: 0 })
  })

  it("lists the palette's keys and Escape without binding them here", () => {
    const listed = rows().list.filter((row) => !row.run).map((row) => [row.keys, row.description])
    expect(listed).toEqual([
      ["mod+k", `Shortcuts.palette`],
      ["/", `Shortcuts.palette`],
      ["esc", `Shortcuts.close`],
    ])
  })

  it("opens the range picker with d and Customise with c while the overview is open", () => {
    const { list, seen } = rows(true)
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["d", `Shortcuts.dateRange`],
      ["c", `Shortcuts.customise`],
    ])
    for (const row of page) row.run!()
    expect(seen).toMatchObject({ range: 1, customise: 1 })
  })

  it("binds neither d nor c on another page", () => {
    const keys = rows().list.map((row) => row.keys)
    expect(keys).not.toContain("d")
    expect(keys).not.toContain("c")
  })

  it("opens Add project with c while the projects page is open, and lists its row keys", () => {
    let added = 0
    const list = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      projectsPage: { addProject: () => void added++ },
    })
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["c", `Palette.addProject`],
      ["j", `Shortcuts.nextProject`],
      ["k", `Shortcuts.previousProject`],
      ["enter", `Shortcuts.openProject`],
    ])
    page[0].run!()
    expect(added).toBe(1)
    // The table's row cursor binds j, k and Enter; the list only names them.
    expect(page.slice(1).filter((row) => row.run)).toEqual([])
  })

  it("offers no c after the server refused the projects, and still lists the row keys", () => {
    const list = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      projectsPage: { addProject: null },
    })
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => row.keys)).toEqual(["j", "k", "enter"])
    expect(list.map((row) => row.keys)).not.toContain("c")
  })

  it("lists Needs you's answer keys under This page while Needs you is open, binding none of them", () => {
    const needsYou = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      needsYouPage: true,
    })
    const page = needsYou.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["1", `Shortcuts.chooseOption`],
      ["e", `Shortcuts.markDone`],
      ["n", `Shortcuts.addNote`],
      ["j", `Shortcuts.nextAsk`],
      ["k", `Shortcuts.previousAsk`],
      ["alt+arrowdown", `Shortcuts.nextAskTyping`],
      ["alt+arrowup", `Shortcuts.previousAskTyping`],
      ["mod+z", `Shortcuts.undoAnswer`],
    ])
    expect(page.filter((row) => row.run)).toEqual([])
    const elsewhere = rows().list.map((row) => row.keys)
    for (const key of ["a", "1", "e", "j", "k"]) expect(elsewhere).not.toContain(key)
  })

  it("lists a under General: named on Now, and bound to the dock's question while it holds rows", () => {
    const general = (ports: Partial<Parameters<typeof spaShortcutRows>[0]>) =>
      spaShortcutRows({ navigate: () => {}, openShortcuts: () => {}, ...ports })
        .filter((row) => row.group === SHORTCUT_GROUPS.general && row.keys === "a")
    const onNow = general({ nowPage: true })
    expect(onNow.map((row) => [row.description, row.run])).toEqual([
      [`Palette.answerNext`, undefined],
    ])
    let opened = 0
    const withDock = general({ answerNext: () => opened++ })
    expect(withDock).toHaveLength(1)
    withDock[0].run?.()
    expect(opened).toBe(1)
    expect(general({})).toEqual([])
  })

  it("lists Runs' keys under This page while Runs is open, binding none of them", () => {
    const runs = spaShortcutRows({ navigate: () => {}, openShortcuts: () => {}, runsPage: true })
    const page = runs.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["f", `Shortcuts.searchRuns`],
      ["x", `Shortcuts.clearFilters`],
      ["j", `Shortcuts.nextRun`],
      ["k", `Shortcuts.previousRun`],
      ["enter", `Shortcuts.openRun`],
    ])
    expect(page.filter((row) => row.run)).toEqual([])
    const elsewhere = rows().list.map((row) => row.keys)
    for (const key of ["f", "x", "enter"]) expect(elsewhere).not.toContain(key)
  })
})

/** The `app` catalog in Russian, as the SPA reads it for a person who chose Russian. */
const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })

describe("the open page's commands in the palette", () => {
  it("label the overview's commands in the person's language and keep their English as English words", () => {
    expect(pageCommands(RU, { overview: true, benchmark: false, noteEditor: null }, [])).toEqual([
      {
        id: "overview-range",
        label: RU.t(`Shortcuts.dateRange`),
        aliases: undefined,
        englishWords: ["Change date range"],
        kbd: undefined,
      },
      {
        id: "overview-customise",
        label: RU.t(`Shortcuts.customise`),
        aliases: undefined,
        englishWords: ["Customise overview"],
        kbd: undefined,
      },
    ])
    expect(RU.t(`Shortcuts.dateRange`)).not.toBe("Change date range")
  })

  it("offer nothing of a note on another page", () => {
    expect(pageCommands(RU, { overview: false, benchmark: false, noteEditor: null }, []))
      .toBeUndefined()
  })

  it("offer a writer of a note every note command, Delete last, found by English and Russian words", () => {
    const commands = pageCommands(RU, { overview: false, benchmark: false, noteEditor: all }, [])
    expect(commands?.map((c) => c.id)).toEqual([
      "note-attach",
      "note-duplicate",
      "note-move",
      "note-copy-link",
      "note-delete",
    ])
    const del = commands?.find((c) => c.id === "note-delete")
    expect(del?.label).toBe(RU.t(`AppShell.deleteNote`))
    expect(del?.englishWords).toEqual(["Delete this note"])
    expect(del?.aliases).toEqual(["remove note", "trash", "удалить заметку"])
    expect(commands?.find((c) => c.id === "note-duplicate")?.aliases).toContain("дублировать")
    expect(commands?.find((c) => c.id === "note-copy-link")?.aliases).toContain("ссылка")
  })

  it("offer a reader of a note only Copy link", () => {
    expect(
      pageCommands(RU, { overview: false, benchmark: false, noteEditor: { copyLink: noop } }, [])
        ?.map((c) => c.id),
    ).toEqual(["note-copy-link"])
  })

  it("leave Move out when the person has no other group to move the note to", () => {
    const { move: _, ...noMove } = all
    expect(
      pageCommands(RU, { overview: false, benchmark: false, noteEditor: noMove }, [])
        ?.map((c) => c.id),
    ).not.toContain("note-move")
  })
})

describe("the tag and group pages' commands in the search palette", () => {
  const closed = { overview: false, benchmark: false, noteEditor: null }

  it("offer Delete on a tag page that offers it, found by English and Russian words", () => {
    const commands = pageCommands(RU, { ...closed, tagEditor: { delete: noop } }, [])
    expect(commands?.map((c) => c.id)).toEqual(["tag-delete"])
    expect(commands?.[0].label).toBe(RU.t(`AppShell.deleteTag`))
    expect(commands?.[0].englishWords).toEqual(["Delete this tag"])
    expect(commands?.[0].aliases).toContain("удалить метку")
  })

  it("offer a tag page that offers nothing an empty This page", () => {
    expect(pageCommands(RU, { ...closed, tagEditor: {} }, [])).toEqual([])
  })

  it("offer the group page's commands in its menu's order, only those it offers", () => {
    const owner = { transfer: noop, export: noop, exportSpreadsheets: noop, delete: noop }
    expect(pageCommands(RU, { ...closed, groupEditor: owner }, [])?.map((c) => c.id))
      .toEqual(["group-transfer", "group-export", "group-export-spreadsheets", "group-delete"])
    const facts = {
      role: GroupRole.OWNER,
      members: null,
      hasTransfer: false,
      hasExport: true,
      isLastGroup: false,
      hasSubscription: false,
      offline: false,
      exporting: false,
    }
    expect(readyActions(groupMenuActions(facts))).toEqual([
      "export",
      "exportSpreadsheets",
      "delete",
    ])
    expect(readyActions(groupMenuActions({ ...facts, offline: true }))).toEqual(["delete"])
    expect(readyActions(groupMenuActions({
      ...facts,
      hasTransfer: true,
      hasSubscription: true,
      members: [{
        userId: 2,
        name: "Vera Viewer",
        email: null,
        role: GroupRole.VIEWER,
        joinedAt: "2026-01-02T00:00:00.000Z",
        isYou: false,
      }],
    }))).toEqual(["transfer", "export", "exportSpreadsheets"])
    expect(pageCommands(RU, { ...closed, groupEditor: { leave: noop } }, [])?.map((c) => c.id))
      .toEqual(["group-leave"])
    const leave = pageCommands(RU, { ...closed, groupEditor: { leave: noop } }, [])?.[0]
    expect(leave?.englishWords).toEqual(["Leave this group"])
    expect(leave?.aliases).toEqual([
      "quit group",
      "exit group",
      "покинуть группу",
      "уйти из группы",
    ])
  })

  it("find the spreadsheet export by the words a person looks for, and run it", () => {
    const ran: string[] = []
    const groupEditor = {
      export: () => ran.push("json"),
      exportSpreadsheets: () => ran.push("csv"),
    }
    const sheets = pageCommands(RU, { ...closed, groupEditor }, [])?.[1]
    expect(sheets?.id).toBe("group-export-spreadsheets")
    expect(sheets?.englishWords).toEqual(["Export group as spreadsheets"])
    expect(sheets?.aliases).toEqual([
      "csv",
      "excel",
      "zip",
      "spreadsheet",
      "accountant",
      "таблицы",
    ])
    runActionCommand("group-export-spreadsheets", { noteEditor: null, groupEditor })
    expect(ran).toEqual(["csv"])
  })
})

const noop = () => {}
const all = { attach: noop, duplicate: noop, move: noop, copyLink: noop, delete: noop }

describe("readyActions", () => {
  it("keeps the menu items the person can pick now and leaves out the disabled ones", () => {
    expect(readyActions({ transfer: null, export: "offline", delete: "lastGroup" }))
      .toEqual(["transfer"])
    expect(readyActions({ leave: null })).toEqual(["leave"])
    expect(readyActions({ delete: "deleting" })).toEqual([])
    expect(readyActions({})).toEqual([])
  })
})

describe("runActionCommand", () => {
  it("runs the open page's action its command names, once", () => {
    const ran: string[] = []
    const actions = {
      duplicate: () => void ran.push("duplicate"),
      delete: () => void ran.push("delete"),
    }
    runActionCommand("note-delete", { noteEditor: actions })
    runActionCommand("note-duplicate", { noteEditor: actions })
    runActionCommand("tag-delete", {
      noteEditor: null,
      tagEditor: { delete: () => ran.push("tag") },
    })
    runActionCommand("group-leave", {
      noteEditor: null,
      groupEditor: { leave: () => void ran.push("leave"), delete: () => void ran.push("group") },
    })
    expect(ran).toEqual(["delete", "duplicate", "tag", "leave"])
  })

  it("does nothing for a command the page does not offer now, or off its page", () => {
    const ran: string[] = []
    runActionCommand("note-delete", { noteEditor: { copyLink: () => void ran.push("copy") } })
    runActionCommand("note-copy-link", { noteEditor: null })
    runActionCommand("overview-range", { noteEditor: { copyLink: () => void ran.push("copy") } })
    runActionCommand("tag-delete", { noteEditor: null, tagEditor: {} })
    runActionCommand("group-delete", {
      noteEditor: null,
      groupEditor: { leave: () => ran.push("x") },
    })
    runActionCommand("group-delete", {
      noteEditor: null,
      tagEditor: { delete: () => ran.push("y") },
    })
    expect(ran).toEqual([])
  })
})

/** A "Needs you" row of `kind`, unanswered unless `answered`. */
function waiting(n: number, kind: string, title = `Ask ${n}?`, answered = false): WaitingRow {
  return {
    project: `ringmaster`,
    kind,
    title,
    url: null,
    issue: `acme/ringmaster#${n}`,
    runId: null,
    reason: ``,
    options: [],
    context: ``,
    since: `2026-11-12T10:00:00.000Z`,
    ask: kind !== `blocked`,
    askId: kind === `blocked` ? null : `01900000-0000-7000-8000-00000000000${n}`,
    answer: answered
      ? { id: `id`, kind: `done`, option: null, note: null, at: `2026-11-12T10:00:00.000Z` }
      : null,
    pushedAt: null,
  }
}

const EN = createTranslator({ language: `en`, catalogs: [{ source: app }] })

describe("Now's commands in the palette", () => {
  const rows = [
    waiting(1, `decision`, `Ship today?`),
    waiting(2, `question`, `Which port?`),
    waiting(3, `blocked`, `CI is red`),
    waiting(4, `outside`, `Answered already`, true),
    waiting(5, `decision`, `Answered decision`, true),
  ]

  it("offer Answer next, Answer for decisions and questions and Mark done for the rest", () => {
    const commands = pageCommands(EN, {
      overview: false,
      benchmark: false,
      noteEditor: null,
      now: rows,
    }, [])!
    expect(commands.map((command) => [command.id, command.label])).toEqual([
      ["now-next", "Answer next"],
      [`${NOW_ASK_COMMAND}${rows[0].askId}`, "Answer: \u2068Ship today?\u2069"],
      [`${NOW_ASK_COMMAND}${rows[1].askId}`, "Answer: \u2068Which port?\u2069"],
      [
        `${NOW_ASK_COMMAND}blocked:acme/ringmaster#3:${rows[2].since}`,
        "Mark done: \u2068CI is red\u2069",
      ],
    ])
  })

  it("are found by reply and decide, or by done, close and resolve, and by the English label", () => {
    const ru = pageCommands(
      RU,
      { overview: false, benchmark: false, noteEditor: null, now: rows },
      [],
    )!
    expect(ru[1].aliases).toEqual(["Answer: Ship today?", "reply", "decide"])
    expect(ru[3].aliases).toEqual(["Mark done: CI is red", "done", "close", "resolve"])
    expect(ru[1].label).toBe(RU.t(`Palette.answerAsk`, { question: `\u2068Ship today?\u2069` }))
  })

  it("cut a long title in the label but keep all of it in the English alias", () => {
    const long = `${"word ".repeat(ASK_LABEL_CHARS / 5)}tail`
    const [, command] = pageCommands(EN, {
      overview: false,
      benchmark: false,
      noteEditor: null,
      now: [waiting(1, `question`, long)],
    }, [])!
    expect(command.label).toBe(`Answer: \u2068${long.slice(0, ASK_LABEL_CHARS - 1)}…\u2069`)
    expect(command.aliases![0]).toBe(`Answer: ${long}`)
  })

  it("cut a word longer than a line in the label, so the palette never breaks it mid-word", () => {
    const word = `x`.repeat(ASK_WORD_CHARS + 1)
    const [, command] = pageCommands(EN, {
      overview: false,
      benchmark: false,
      noteEditor: null,
      now: [waiting(1, `question`, `Run ${word} now`)],
    }, [])!
    expect(command.label).toBe(`Answer: ⁨Run ${`x`.repeat(ASK_WORD_CHARS - 1)}… now⁩`)
    expect(command.aliases![0]).toBe(`Answer: Run ${word} now`)
  })

  it("isolate the title in the label, so a stray isolate mark in it cannot end that early", () => {
    const [, command] = pageCommands(EN, {
      overview: false,
      benchmark: false,
      noteEditor: null,
      now: [waiting(1, `question`, `Fix ⁩it⁦`)],
    }, [])!
    expect(command.label).toBe(`Answer: ⁨Fix it⁩`)
  })

  it("offer nothing when no row waits unanswered, and nothing for Now on another page", () => {
    expect(
      pageCommands(EN, { overview: false, benchmark: false, noteEditor: null, now: [rows[3]] }, []),
    ).toEqual([])
    expect(pageCommands(EN, { overview: false, benchmark: false, noteEditor: null, now: null }, []))
      .toBeUndefined()
    expect(
      pageCommands(EN, { overview: true, benchmark: false, noteEditor: null, now: rows }, [])!.map((
        c,
      ) => c.id),
    )
      .toEqual(["overview-range", "overview-customise"])
  })
})

describe("A project's commands in the palette", () => {
  const closed = { overview: false, benchmark: false, noteEditor: null }

  it("offer the lead limit, and Stop all runs only while the project can stop its runs", () => {
    const [limit, ...rest] = pageCommands(RU, { ...closed, project: { stopAll: false } }, [])!
    expect(limit.id).toBe(PROJECT_LEAD_LIMIT_COMMAND)
    expect(limit.label).toBe(RU.t(`Shortcuts.leadLimit`))
    expect(limit.aliases?.[0]).toBe(`Change the lead limit`)
    expect(rest).toEqual([])
    const commands = pageCommands(RU, { ...closed, project: { stopAll: true } }, [])!
    expect(commands.map((c) => c.id)).toEqual([
      PROJECT_LEAD_LIMIT_COMMAND,
      PROJECT_STOP_ALL_COMMAND,
    ])
    expect(commands[1].label).toBe(RU.t(`Palette.stopAllRuns`))
    expect(commands[1].aliases?.[0]).toBe(`Stop all runs`)
    expect(pageCommands(RU, { ...closed, project: null }, [])).toBeUndefined()
  })

  it("lists l under This page while a project's page is open, binding it nowhere", () => {
    const list = spaShortcutRows({ navigate: () => {}, openShortcuts: () => {}, projectPage: true })
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["l", `Shortcuts.leadLimit`],
    ])
    expect(page.filter((row) => row.run)).toEqual([])
    expect(rows().list.map((row) => row.keys)).not.toContain("l")
  })
})

describe("Runs' commands in the palette", () => {
  const closed = { overview: false, benchmark: false, noteEditor: null }

  it("offer only Search runs, found by its English words and by filter, while no filter is set", () => {
    const [search, ...rest] = pageCommands(RU, { ...closed, runs: { filtered: false } }, [])!
    expect(search.id).toBe(RUNS_SEARCH_COMMAND)
    expect(search.label).toBe(RU.t(`Shortcuts.searchRuns`))
    expect(search.aliases).toEqual([`Search runs`, `filter runs`, `find a run`])
    expect(rest).toEqual([])
  })

  it("add Clear filters only while a filter is set, and nothing on another page", () => {
    const commands = pageCommands(RU, { ...closed, runs: { filtered: true } }, [])!
    expect(commands.map((c) => c.id)).toEqual([RUNS_SEARCH_COMMAND, RUNS_CLEAR_COMMAND])
    expect(commands[1].aliases).toEqual([`Clear filters`, `reset filters`, `show all runs`])
    expect(pageCommands(RU, { ...closed, runs: null }, [])).toBeUndefined()
  })
  it("lists Spend's month keys under This page while Spend is open, binding none of them", () => {
    const spend = spaShortcutRows({ navigate: () => {}, openShortcuts: () => {}, spendPage: true })
    const page = spend.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["[", `Shortcuts.previousMonth`],
      ["]", `Shortcuts.nextMonth`],
      ["t", `Shortcuts.thisMonth`],
    ])
    expect(page.filter((row) => row.run)).toEqual([])
    const elsewhere = rows().list.map((row) => row.keys)
    for (const key of ["[", "]", "t"]) expect(elsewhere).not.toContain(key)
  })
})

describe("a run's page's keys and commands", () => {
  const closed = { overview: false, benchmark: false, noteEditor: null }
  const PR = `https://github.com/spy4x/seed/pull/3`
  const ISSUE = `https://github.com/spy4x/seed/issues/2`

  it("lists m, p, i, ., s, [ and ] under This page while a run's page is open, binding none of them", () => {
    const list = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      runPage: true,
    })
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([
      ["m", `RunMessage.action`],
      ["p", `Shortcuts.openPullRequest`],
      ["i", `Shortcuts.openIssue`],
      [".", `Shortcuts.followTimeline`],
      ["s", `Palette.stopRun`],
      ["[", `Shortcuts.previousRun`],
      ["]", `Shortcuts.nextRun`],
    ])
    expect(page.filter((row) => row.run)).toEqual([])
    const elsewhere = rows().list.map((row) => row.keys)
    for (const key of ["m", "p", "i", ".", "s", "[", "]"]) expect(elsewhere).not.toContain(key)
  })

  it("offers the message command only while the run can take one, as Give instructions", () => {
    const run = { pr: null, issue: null, live: false }
    const aliases = [`message`, `steer`, `tell`, `say`, `write`, `nudge`]
    const give = pageCommands(RU, { ...closed, run: { ...run, message: true } }, [])!
    expect(give.map((c) => [c.id, c.label, c.aliases])).toEqual([
      [RUN_MESSAGE_COMMAND, RU.t(`RunMessage.action`), [`Give instructions`, ...aliases]],
    ])
    expect(pageCommands(RU, { ...closed, run: { ...run, message: false } }, [])).toEqual([])
  })

  it("offers Stop run only while the run can be stopped, found by kill, cancel and halt", () => {
    const run = { pr: null, issue: null, live: true }
    const stoppable = pageCommands(RU, { ...closed, run: { ...run, stop: true } }, [])!
    expect(stoppable.map((c) => [c.id, c.label, c.aliases])).toEqual([
      [RUN_FOLLOW_COMMAND, RU.t(`Shortcuts.followTimeline`), [
        `Follow or pause the timeline`,
        `pause`,
        `live`,
        `tail`,
      ]],
      [RUN_STOP_COMMAND, RU.t(`Palette.stopRun`), [`Stop run`, `kill`, `cancel`, `halt`]],
    ])
    const ids = pageCommands(RU, { ...closed, run: { ...run, stop: false } }, [])!.map((c) => c.id)
    expect(ids).toEqual([RUN_FOLLOW_COMMAND])
  })

  it("offers Ask about this run only to a person who may ask, found by chat, question and why", () => {
    const run = { pr: null, issue: null, live: false }
    const commands = pageCommands(RU, { ...closed, run: { ...run, ask: true } }, [])!
    expect(commands.map((c) => [c.id, c.label, c.aliases])).toEqual([
      [RUN_ASK_COMMAND, RU.t(`Chat.askRun`), [`Ask about this run`, `chat`, `question`, `why`]],
    ])
    expect(pageCommands(RU, { ...closed, run: { ...run, ask: false } }, [])).toEqual([])
  })

  it("offer the pull request, the issue and following, each found by its English words", () => {
    const commands = pageCommands(RU, { ...closed, run: { pr: PR, issue: ISSUE, live: true } }, [])!
    expect(commands.map((c) => [c.id, c.label, c.aliases])).toEqual([
      [RUN_PR_COMMAND, RU.t(`Shortcuts.openPullRequest`), [`Open the pull request`, `pr`, `merge`]],
      [RUN_ISSUE_COMMAND, RU.t(`Shortcuts.openIssue`), [
        `Open the issue on GitHub`,
        `github`,
        `ticket`,
      ]],
      [
        RUN_FOLLOW_COMMAND,
        RU.t(`Shortcuts.followTimeline`),
        [`Follow or pause the timeline`, `pause`, `live`, `tail`],
      ],
    ])
  })

  it("offer the previous and next run only while that run exists, found by their English words", () => {
    const run = { pr: null, issue: null, live: false }
    const both = pageCommands(RU, { ...closed, run: { ...run, previous: true, next: true } }, [])!
    expect(both.map((c) => [c.id, c.label, c.aliases])).toEqual([
      [RUN_PREVIOUS_COMMAND, RU.t(`Shortcuts.previousRun`), [
        `Previous run`,
        `older run`,
        `earlier run`,
      ]],
      [RUN_NEXT_COMMAND, RU.t(`Shortcuts.nextRun`), [`Next run`, `newer run`, `later run`]],
    ])
    const ids = (previous: boolean, next: boolean) =>
      pageCommands(RU, { ...closed, run: { ...run, previous, next } }, [])!.map((c) => c.id)
    expect(ids(false, true)).toEqual([RUN_NEXT_COMMAND])
    expect(ids(true, false)).toEqual([RUN_PREVIOUS_COMMAND])
    expect(ids(false, false)).toEqual([])
  })

  it("leave out each command that cannot act, and offer none on another page", () => {
    const ids = (run: { pr: string | null; issue: string | null; live: boolean }) =>
      pageCommands(RU, { ...closed, run }, [])!.map((c) => c.id)
    expect(ids({ pr: null, issue: ISSUE, live: false })).toEqual([RUN_ISSUE_COMMAND])
    expect(ids({ pr: PR, issue: null, live: false })).toEqual([RUN_PR_COMMAND])
    expect(ids({ pr: null, issue: null, live: true })).toEqual([RUN_FOLLOW_COMMAND])
    expect(pageCommands(RU, { ...closed, run: null }, [])).toBeUndefined()
  })
})

describe("the keys the palette shows beside a page's commands", () => {
  const closed = { overview: false, benchmark: false, noteEditor: null }
  const none = () => {}
  const run = {
    pr: `https://github.com/spy4x/seed/pull/3`,
    issue: `https://github.com/spy4x/seed/issues/2`,
    live: true,
    message: true,
    ask: true,
    stop: true,
    previous: true,
    next: true,
  }
  /** Each page: what is open, the shortcut rows' ports, and each command's id and key. */
  const pages: [
    string,
    Omit<Parameters<typeof spaShortcutRows>[0], "navigate" | "openShortcuts">,
    Partial<Parameters<typeof pageCommands>[1]>,
    [string, string | undefined][],
  ][] = [
    [
      "the overview",
      { overviewPage: { openRange: none, openCustomise: none } },
      { overview: true },
      [["overview-range", "d"], ["overview-customise", "c"]],
    ],
    [
      "the benchmark",
      { benchmarkPage: true },
      { benchmark: true },
      [["benchmark-run", "r"], ["benchmark-copy", "c"]],
    ],
    [
      "Now",
      { nowPage: true },
      { now: [waiting(1, `decision`), waiting(3, `blocked`)] },
      [
        ["now-next", "a"],
        [`${NOW_ASK_COMMAND}${waiting(1, `decision`).askId}`, undefined],
        [`${NOW_ASK_COMMAND}blocked:acme/ringmaster#3:${waiting(3, `blocked`).since}`, undefined],
      ],
    ],
    [
      "Runs",
      { runsPage: true },
      { runs: { filtered: true } },
      [[RUNS_SEARCH_COMMAND, "f"], [RUNS_CLEAR_COMMAND, "x"]],
    ],
    [
      "a project",
      { projectPage: true },
      { project: { stopAll: true } },
      [[PROJECT_LEAD_LIMIT_COMMAND, "l"], [PROJECT_STOP_ALL_COMMAND, undefined]],
    ],
    [
      "a run",
      { runPage: true },
      { run },
      [
        [RUN_MESSAGE_COMMAND, "m"],
        [RUN_PR_COMMAND, "p"],
        [RUN_ISSUE_COMMAND, "i"],
        [RUN_FOLLOW_COMMAND, "."],
        [RUN_STOP_COMMAND, "s"],
        [RUN_ASK_COMMAND, undefined],
        [RUN_PREVIOUS_COMMAND, "["],
        [RUN_NEXT_COMMAND, "]"],
      ],
    ],
    [
      "a note, none of whose commands has a shortcut row",
      {},
      { noteEditor: all },
      ["attach", "duplicate", "move", "copy-link", "delete"]
        .map((name) => [`note-${name}`, undefined]),
    ],
  ]

  for (const [page, ports, open, expected] of pages) {
    // In every shipped language, so two rows that translate alike cannot swap keys unseen.
    it(`are those of the shortcut rows on ${page}, in every language`, async () => {
      const list = spaShortcutRows({ navigate: none, openShortcuts: none, ...ports })
      for (const language of LANGUAGES) {
        const t = createTranslator({
          language,
          catalogs: [{
            source: app,
            translation: await importCatalog(`./app/${language}.ts`, `app/${language}.ts`),
          }],
        })
        const commands = pageCommands(t, { ...closed, ...open }, list)!
        expect([language, commands.map((c) => [c.id, c.kbd])]).toEqual([language, expected])
      }
    })
  }

  it("include a note command's key once it has a shortcut row", () => {
    const row = { keys: `d`, description: `AppShell.duplicateNote`, group: SHORTCUT_GROUPS.page }
    const commands = pageCommands(RU, { ...closed, noteEditor: all }, [row])!
    expect(commands.filter((c) => c.kbd).map((c) => [c.id, c.kbd])).toEqual([
      ["note-duplicate", "d"],
    ])
  })
})
