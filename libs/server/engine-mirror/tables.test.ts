/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { ENGINE_TABLES, OLD_ENGINE_TABLES, TRANSCRIPT_TABLES } from "./tables.ts"

Deno.test("the mirror leaves the six transcript tables to the import and keeps PR stats and meta", () => {
  const mirrored = ENGINE_TABLES.map((spec) => spec.source)
  expect(TRANSCRIPT_TABLES.map((spec) => spec.source).filter((name) => mirrored.includes(name)))
    .toEqual([])
  expect(TRANSCRIPT_TABLES.map((spec) => spec.source).sort()).toEqual(
    [`api_calls`, `messages`, `session_prs`, `sessions`, `tool_calls`, `transcript_files`],
  )
  expect(mirrored).toContain(`pr_stats`)
  expect(mirrored).toContain(`meta`)
  expect(OLD_ENGINE_TABLES.length).toBe(22)
})
