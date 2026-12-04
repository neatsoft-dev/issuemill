/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { META_LIMIT, readMeta } from "./meta.ts"
import { memoryFiles } from "./testing/memory-files.ts"

const PATH = `/r/agent-a.meta.json`

async function metaOf(text: string | undefined) {
  const files = memoryFiles()
  if (text !== undefined) files.put(PATH, text, 1)
  return await readMeta(files, PATH)
}

Deno.test("a subagent's meta gives its type, description and spawning call", async () => {
  expect(await metaOf(`{"agentType":"reviewer","description":"Review","toolUseId":"t","x":1}`))
    .toEqual({ agentType: `reviewer`, description: `Review`, toolUseId: `t`, x: 1 })
  expect(await metaOf(`{"agentType":null}`)).toEqual({ agentType: null })
})

/** A meta file of exactly `bytes` bytes. */
const sized = (bytes: number) => `{"description":"${`x`.repeat(bytes - 18)}"}`

Deno.test("a meta file of up to 64 KiB is read", async () => {
  expect(sized(META_LIMIT).length).toBe(META_LIMIT)
  expect(await metaOf(sized(META_LIMIT))).toEqual({ description: `x`.repeat(META_LIMIT - 18) })
})

Deno.test("a missing, broken, oversize or wrongly typed meta file gives no meta", async () => {
  const oversize = sized(META_LIMIT + 1)
  for (const text of [undefined, `{"agentType":`, `null`, `"text"`, `{"toolUseId":5}`, oversize]) {
    expect(await metaOf(text)).toBeUndefined()
  }
})
