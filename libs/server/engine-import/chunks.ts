/**
 * Reads the complete lines a transcript gained since the last import, one chunk at a time.
 *
 * @module
 */
import type { TranscriptFiles } from "./files.ts"

/** Bytes read per chunk, and so per transaction. */
export const CHUNK_BYTES = 8 * 1024 * 1024

/** One chunk: its complete lines and the offset just after them. */
export interface Chunk {
  lines: string[]
  offset: number
}

/**
 * Yields the complete lines of `path` from byte `offset` up to `size`, in chunks of about
 * `chunkBytes` that end at a newline. A line longer than a chunk doubles the read until it is
 * whole: the read buffer grows to about twice the longest line and the whole process to about
 * 11 times it (docs/engine-import.md). An unfinished last line waits for the next import. A file
 * that returns nothing, or too little to finish a line, as one that vanished or shrank after its
 * stat, stops the read; the next import starts it over.
 */
export async function* readChunks(
  files: TranscriptFiles,
  path: string,
  start: number,
  size: number,
  chunkBytes = CHUNK_BYTES,
): AsyncGenerator<Chunk> {
  const decoder = new TextDecoder()
  let offset = start
  let length = chunkBytes
  while (offset < size) {
    const wanted = Math.min(length, size - offset)
    const bytes = await files.readFrom(path, offset, wanted)
    if (bytes === null) return
    const end = bytes.lastIndexOf(10)
    if (end < 0) {
      // The end of the file, or a short or empty read from a file that shrank or was emptied:
      // nothing longer will come.
      if (bytes.length < wanted || offset + bytes.length >= size) return
      length *= 2
      continue
    }
    offset += end + 1
    yield { lines: decoder.decode(bytes.subarray(0, end)).split(`\n`), offset }
    length = chunkBytes
  }
}
