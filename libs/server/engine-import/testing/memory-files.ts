/**
 * An in-memory {@link TranscriptFiles} for tests: files by absolute path, folders implied by them.
 *
 * @module
 */
import type { DirEntry, TranscriptFiles } from "../files.ts"

/** One file: its bytes and modification time. */
interface MemoryFile {
  bytes: Uint8Array
  mtimeMs: number
}

/** The fake, with ways to change files between passes and to count reads. */
export interface MemoryFiles extends TranscriptFiles {
  /** Writes `text` as the whole file at `path`, with mtime `mtimeMs`. */
  put(path: string, text: string, mtimeMs: number): void
  /** Appends `text` to the file at `path` and sets its mtime. */
  append(path: string, text: string, mtimeMs: number): void
  /** Removes a file. */
  remove(path: string): void
  /** The `readFrom` calls so far, as `[path, offset, length]`. */
  reads: [string, number, number][]
}

const encoder = new TextEncoder()

/** An empty in-memory file tree. */
export function memoryFiles(): MemoryFiles {
  const files = new Map<string, MemoryFile>()
  const reads: [string, number, number][] = []
  return {
    reads,
    put(path, text, mtimeMs) {
      files.set(path, { bytes: encoder.encode(text), mtimeMs })
    },
    append(path, text, mtimeMs) {
      const old = files.get(path)?.bytes ?? new Uint8Array()
      const added = encoder.encode(text)
      const bytes = new Uint8Array(old.length + added.length)
      bytes.set(old)
      bytes.set(added, old.length)
      files.set(path, { bytes, mtimeMs })
    },
    remove(path) {
      files.delete(path)
    },
    readDir(path) {
      const prefix = `${path}/`
      const entries = new Map<string, DirEntry>()
      for (const file of files.keys()) {
        if (!file.startsWith(prefix)) continue
        const [name, ...rest] = file.slice(prefix.length).split(`/`)
        entries.set(name, { name, isFile: rest.length === 0, isDirectory: rest.length > 0 })
      }
      // In the order the files were put, as a disk gives no order either.
      return Promise.resolve([...entries.values()])
    },
    stat(path) {
      const file = files.get(path)
      return Promise.resolve(file ? { size: file.bytes.length, mtimeMs: file.mtimeMs } : null)
    },
    readFrom(path, offset, length) {
      reads.push([path, offset, length])
      const file = files.get(path)
      return Promise.resolve(file ? file.bytes.slice(offset, offset + length) : null)
    },
  }
}
