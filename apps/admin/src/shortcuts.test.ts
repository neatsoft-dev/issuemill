import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { ADMIN_MODULES } from "./modules/registry.ts"
import { adminShortcutRows } from "./shortcuts.ts"
import { adminText } from "./i18n.ts"

function rows(path: string, modules = ADMIN_MODULES) {
  const seen = { navigated: [] as string[], filters: 0, shortcuts: 0 }
  const list = adminShortcutRows({
    modules,
    t: adminText(),
    path,
    navigate: (href) => void seen.navigated.push(href),
    openShortcuts: () => void seen.shortcuts++,
    focusListFilter: () => void seen.filters++,
  })
  return { list, seen }
}

describe("admin keyboard shortcuts", () => {
  it("has one distinct g sequence per module, named and aimed as its rail entry", () => {
    const { list, seen } = rows("/")
    const goTo = list.filter((row) => row.keys.startsWith("g "))
    expect(goTo.map((row) => row.description)).toEqual(
      ADMIN_MODULES.map((m) => adminText().t(m.nav.name)),
    )
    const keys = list.filter((row) => row.keys.startsWith("g ")).map((row) => row.keys)
    expect(new Set(keys).size).toBe(keys.length)
    for (const row of goTo) row.run!()
    expect(seen.navigated).toEqual(ADMIN_MODULES.map((m) => m.nav.href))
  })

  it("lists the g sequences of the modules shown, in the rail's order", () => {
    const shown = ADMIN_MODULES.slice(0, 2)
    const goTo = rows("/", shown).list.filter((row) => row.keys.startsWith("g "))
    expect(goTo.map((row) => row.description)).toEqual(shown.map((m) => adminText().t(m.nav.name)))
  })

  it("binds / to the list's search only on a list page", () => {
    const users = ADMIN_MODULES.find((module) => module.id === "users")!
    const onList = rows(users.nav.href)
    const slash = onList.list.find((row) => row.keys === "/")!
    slash.run!()
    expect(onList.seen.filters).toBe(1)
    expect(rows(`${users.nav.href}/some-person`).list.some((row) => row.keys === "/")).toBe(false)
    const dashboard = ADMIN_MODULES.find((module) => module.id === "dashboard")!
    expect(rows(dashboard.nav.href).list.some((row) => row.keys === "/")).toBe(false)
  })

  it("opens the list with ? and has no New note", () => {
    const { list, seen } = rows("/")
    list.find((row) => row.keys === "?")!.run!()
    expect(seen.shortcuts).toBe(1)
    expect(list.some((row) => row.keys === "n" || row.description.includes("note"))).toBe(false)
  })

  it("adds a catalog item with c on the catalog's list only", () => {
    const onList = rows("/catalog")
    onList.list.find((row) => row.keys === "c")!.run!()
    expect(onList.seen.navigated).toEqual(["/catalog/new"])
    expect(rows("/catalog/new").list.some((row) => row.keys === "c")).toBe(false)
    expect(rows("/users").list.some((row) => row.keys === "c")).toBe(false)
  })

  it("lists Ctrl S in the catalog's item editor and nowhere else", () => {
    const listed = (path: string) => rows(path).list.some((row) => row.keys === "mod+s")
    expect(listed("/catalog/new")).toBe(true)
    expect(listed("/catalog/0195f0b4-3c1e-7a00-8000-000000000001")).toBe(true)
    expect(listed("/catalog")).toBe(false)
    expect(listed("/catalog/categories/new")).toBe(false)
    expect(listed("/users/7")).toBe(false)
  })
})
