import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { isHiddenPath, RINGMASTER_PATHS, SCREEN_PATHS } from "@ui/progressive.tsx"
import { SHORTCUT_GROUPS } from "@ui/shortcuts.tsx"
import { createTranslator } from "@spy4x/platform/universal/i18n"
import app from "@i18n/app/en.ts"
import appRu from "@i18n/app/ru.ts"
import { pageCommands, spaShortcutRows } from "./shortcuts.ts"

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
  it("goes to Now, Projects, Runs, Spend and the profile with g n, g p, g r, g s and g ,", () => {
    const { list, seen } = rows()
    const goTo = list.filter((row) => row.group === SHORTCUT_GROUPS.goTo)
    expect(goTo.map((row) => row.keys)).toEqual(["g n", "g p", "g r", "g s", "g ,"])
    for (const row of goTo) row.run!()
    expect(seen.navigated).toEqual([
      RINGMASTER_PATHS.now,
      RINGMASTER_PATHS.projects,
      RINGMASTER_PATHS.runs,
      RINGMASTER_PATHS.spend,
      SCREEN_PATHS.profile,
    ])
  })

  it("has no key that leads to one of Seed's hidden features, nor New note's n or Undo", () => {
    const { list, seen } = rows()
    for (const row of list) row.run?.()
    expect(seen.navigated.filter(isHiddenPath)).toEqual([])
    const keys = list.map((row) => row.keys)
    for (const gone of ["g o", "g t", "g a", "g g", "g i", "n", "mod+z"]) {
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

  it("opens Add project with c while the projects page is open", () => {
    let added = 0
    const list = spaShortcutRows({
      navigate: () => {},
      openShortcuts: () => {},
      projectsPage: { addProject: () => void added++ },
    })
    const page = list.filter((row) => row.group === SHORTCUT_GROUPS.page)
    expect(page.map((row) => [row.keys, row.description])).toEqual([["c", `Palette.addProject`]])
    page[0].run!()
    expect(added).toBe(1)
  })
})

/** The `app` catalog in Russian, as the SPA reads it for a person who chose Russian. */
const RU = createTranslator({ language: `ru`, catalogs: [{ source: app, translation: appRu }] })

describe("the open page's commands in the palette", () => {
  it("label the overview's commands in the person's language and keep their English as aliases", () => {
    expect(pageCommands(RU, { overview: true, noteEditor: false })).toEqual([
      { id: "overview-range", label: RU.t(`Shortcuts.dateRange`), aliases: ["Change date range"] },
      {
        id: "overview-customise",
        label: RU.t(`Shortcuts.customise`),
        aliases: ["Customise overview"],
      },
    ])
    expect(RU.t(`Shortcuts.dateRange`)).not.toBe("Change date range")
  })

  it("offer the note page's attach command, and nothing on another page", () => {
    expect(pageCommands(RU, { overview: false, noteEditor: true })?.map((c) => c.aliases))
      .toEqual([["Attach files to this note"]])
    expect(pageCommands(RU, { overview: false, noteEditor: false })).toBeUndefined()
  })
})
