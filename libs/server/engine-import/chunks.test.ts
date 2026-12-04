/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { type Chunk, readChunks } from "./chunks.ts"
import type { TranscriptFiles } from "./files.ts"
import { memoryFiles } from "./testing/memory-files.ts"

const PATH = `/p/s.jsonl`

/** Every chunk; more than 20 reads fails, so a read that never ends shows as a failure. */
async function all(files: TranscriptFiles, start: number, size: number, chunkBytes: number) {
  let reads = 0
  const bounded: TranscriptFiles = {
    ...files,
    readFrom(path, offset, length) {
      if (++reads > 20) throw new Error(`read the file more than 20 times`)
      return files.readFrom(path, offset, length)
    },
  }
  const chunks: Chunk[] = []
  for await (const chunk of readChunks(bounded, PATH, start, size, chunkBytes)) chunks.push(chunk)
  return chunks
}

Deno.test("complete lines come in chunks that end at a newline, each with the offset after it", async () => {
  const files = memoryFiles()
  files.put(PATH, `aaa\nbbb\nccc\n`, 1)
  expect(await all(files, 0, 12, 9)).toEqual([
    { lines: [`aaa`, `bbb`], offset: 8 },
    { lines: [`ccc`], offset: 12 },
  ])
  expect(await all(files, 4, 12, 100)).toEqual([{ lines: [`bbb`, `ccc`], offset: 12 }])
})

Deno.test("a line longer than a chunk doubles the read until it is whole", async () => {
  const files = memoryFiles()
  const long = `x`.repeat(50)
  files.put(PATH, `${long}\ny\n`, 1)
  expect(await all(files, 0, 53, 8)).toEqual([{ lines: [long, `y`], offset: 53 }])
  expect(files.reads.map(([, offset, length]) => [offset, length])).toEqual([
    [0, 8],
    [0, 16],
    [0, 32],
    [0, 53],
  ])
})

Deno.test("an unfinished last line waits for the next pass", async () => {
  const files = memoryFiles()
  files.put(PATH, `aaa\nbb`, 1)
  expect(await all(files, 0, 6, 4)).toEqual([{ lines: [`aaa`], offset: 4 }])
  expect(await all(files, 4, 6, 4)).toEqual([])
})

Deno.test("a file that vanished or was emptied after its stat stops the read", async () => {
  const files = memoryFiles()
  expect(await all(files, 0, 10, 4)).toEqual([])
  files.put(PATH, ``, 1)
  expect(await all(files, 0, 10, 4)).toEqual([])
  expect(files.reads).toHaveLength(2)
})

Deno.test("a file that shrank to a short read with no newline stops instead of reading forever", async () => {
  const files = memoryFiles()
  // The stat said 100 bytes; the file now holds 5, none a newline.
  files.put(PATH, `abcde`, 1)
  expect(await all(files, 0, 100, 4)).toEqual([])
  expect(files.reads.map(([, offset, length]) => [offset, length])).toEqual([[0, 4], [0, 8]])
})
