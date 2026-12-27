import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { IMPORTED_TABLES, TRANSCRIPT_TABLES } from "@server/engine-import/tables.ts"
import { ENGINE_TABLES, OLD_ENGINE_TABLES } from "./tables.ts"

Deno.test("the mirror leaves the six transcript tables and PR stats to the import and keeps meta", () => {
  const mirrored = ENGINE_TABLES.map((spec) => spec.source)
  expect(IMPORTED_TABLES.map((spec) => spec.source).filter((name) => mirrored.includes(name)))
    .toEqual([])
  expect(TRANSCRIPT_TABLES.map((spec) => spec.source).sort()).toEqual(
    [`api_calls`, `messages`, `session_prs`, `sessions`, `tool_calls`, `transcript_files`],
  )
  expect(IMPORTED_TABLES.map((spec) => spec.source)).toContain(`pr_stats`)
  expect(mirrored).toContain(`meta`)
  expect(mirrored).toContain(`project_priorities`)
  expect(mirrored.length).toBe(18)
  expect(OLD_ENGINE_TABLES.length).toBe(25)
})
