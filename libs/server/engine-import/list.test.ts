/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { listTranscripts } from "./list.ts"
import { memoryFiles } from "./testing/memory-files.ts"

Deno.test("main sessions and their subagents are found, and nothing else", async () => {
  const files = memoryFiles()
  for (
    const path of [
      `/r/proj/s1.jsonl`,
      `/r/proj/notes.txt`,
      `/r/proj/s1/subagents/agent-a1.jsonl`,
      `/r/proj/s1/subagents/agent-a1.meta.json`,
      `/r/proj/s1/subagents/other.jsonl`,
      `/r/proj/s1/subagents/agent-.jsonl`,
      `/r/proj/s1/subagents/nested/agent-x.jsonl`,
      `/r/proj/s1/tool-results/agent-a2.jsonl`,
      `/r/loose.jsonl`,
    ]
  ) files.put(path, ``, 1)
  expect(await listTranscripts(files, `/r`)).toEqual([
    {
      path: `/r/proj/s1/subagents/agent-a1.jsonl`,
      project: `proj`,
      sessionId: `s1:a1`,
      transcriptSession: `s1`,
      metaPath: `/r/proj/s1/subagents/agent-a1.meta.json`,
    },
    {
      path: `/r/proj/s1.jsonl`,
      project: `proj`,
      sessionId: `s1`,
      transcriptSession: `s1`,
    },
  ])
})

Deno.test("transcripts come in name order, whatever order the folder lists them in", async () => {
  const files = memoryFiles()
  for (const path of [`/r/b/s2.jsonl`, `/r/a/Z.jsonl`, `/r/b/s1.jsonl`, `/r/a/a.jsonl`]) {
    files.put(path, ``, 1)
  }
  const found = await listTranscripts(files, `/r`)
  expect(found.map((transcript) => transcript.path)).toEqual([
    `/r/a/Z.jsonl`,
    `/r/a/a.jsonl`,
    `/r/b/s1.jsonl`,
    `/r/b/s2.jsonl`,
  ])
})
