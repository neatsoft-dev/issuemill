/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { Transcript } from "./list.ts"
import { isCopy } from "./write.ts"

const MAIN: Transcript = {
  path: `/projects/p/fork.jsonl`,
  project: `p`,
  sessionId: `fork`,
  transcriptSession: `fork`,
}
const SUBAGENT: Transcript = {
  path: `/projects/p/main/subagents/agent-a1.jsonl`,
  project: `p`,
  sessionId: `main:a1`,
  transcriptSession: `main`,
  metaPath: `/projects/p/main/subagents/agent-a1.meta.json`,
}

Deno.test("a main transcript's line from another session is a copy; its own or one without a session is not", () => {
  expect(isCopy(MAIN, `original`)).toBe(true)
  expect(isCopy(MAIN, `fork`)).toBe(false)
  expect(isCopy(MAIN, undefined)).toBe(false)
})

Deno.test("a subagent's lines are never copies, though they carry the main session's id", () => {
  expect(isCopy(SUBAGENT, `main`)).toBe(false)
})
