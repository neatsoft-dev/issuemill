/// <reference lib="deno.ns" />
/**
 * The product is called Issuemill. Its first name, Ringmaster, is someone else's trademark
 * (docs/design/website/name-and-domain.md), so no text a person reads may bring it back.
 *
 * This test reads every text file git tracks and fails on the capitalized name anywhere in it,
 * code identifiers included (`IconRingmaster`). The lowercase machine names (the repository
 * `spy4x/ringmaster`, paths, systemd units, `RINGMASTER_*` variables) are a later rename and pass;
 * the engine's live in `libs/domain/engine/machine-names.ts`.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { trackedTextFiles } from "./tracked-files.ts"

const ROOT = fromFileUrl(new URL("../", import.meta.url))

/** The old name, case-sensitive, inside a longer word too. */
const OLD_NAME = /Ringmaster/

/** Folders whose files may hold the old name. */
export const ALLOWED_FOLDERS: readonly string[] = [
  // Migrations are history, applied on every database, and never edited.
  "libs/server/db/migrations/",
]

/** Single files that may hold the old name, each by its exact path. */
export const ALLOWED_FILES: ReadonlySet<string> = new Set([
  // This test, which names what it looks for.
  "tests/no-old-name.test.ts",
])

/** `path:line: text` for every line of `text` that holds the old name. */
export function findOldName(path: string, text: string): string[] {
  return text.split("\n").flatMap((line, index) =>
    OLD_NAME.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : []
  )
}

/** Whether `path` may hold the old name. */
export function isAllowed(path: string): boolean {
  return ALLOWED_FILES.has(path) || ALLOWED_FOLDERS.some((folder) => path.startsWith(folder))
}

/** The findings in `files` (path and text), leaving out the allowed ones. */
export function offendersIn(files: Iterable<readonly [path: string, text: string]>): string[] {
  const found: string[] = []
  for (const [path, text] of files) {
    if (!isAllowed(path)) found.push(...findOldName(path, text))
  }
  return found
}

Deno.test("no tracked text file names the product Ringmaster", async () => {
  const files = await trackedTextFiles(ROOT)
  // A wrong root must not pass by reading nothing: more than 690 text files are tracked today.
  expect(files.length).toBeGreaterThan(690)
  for (const path of ALLOWED_FILES) {
    // An allowed file that no longer holds the old name leaves the list.
    const text = files.find(([file]) => file === path)?.[1] ?? ""
    expect([path, findOldName(path, text).length > 0]).toEqual([path, true])
  }
  for (const folder of ALLOWED_FOLDERS) {
    expect([folder, files.some(([path]) => path.startsWith(folder))]).toEqual([folder, true])
  }

  // On a failure: write Issuemill. A lowercase machine name (a path, a unit, the repository)
  // never matches.
  expect(offendersIn(files)).toEqual([])
})

Deno.test("the old-name guard finds the name in prose and in identifiers, not in machine names", () => {
  expect(findOldName("a.md", "one\nRingmaster's pages")).toEqual(["a.md:2: Ringmaster's pages"])
  expect(findOldName("a.ts", "import { IconRingmaster } from 'x'").length).toBe(1)
  for (const machine of ["spy4x/ringmaster", "RINGMASTER_URL", "spy4x/RingMaster-next"]) {
    expect([machine, findOldName("a.ts", machine)]).toEqual([machine, []])
  }
})

Deno.test("the old-name guard lets through only the allowed paths", () => {
  const text = "Ringmaster"
  expect(offendersIn([
    ["libs/server/db/migrations/2026_01_01_0001_x.sql", text],
    ["docs/design/website/report.md", text],
    ["libs/server/db/migrations.ts", text],
  ])).toEqual([
    "docs/design/website/report.md:1: Ringmaster",
    "libs/server/db/migrations.ts:1: Ringmaster",
  ])
})
