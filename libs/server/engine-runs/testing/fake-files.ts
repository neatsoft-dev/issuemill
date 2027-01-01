/**
 * An in-memory {@link RunFilesPort} for the tests: files as bytes, folders with their modes.
 *
 * @module
 */
import type { RunFilesPort } from "../files.ts"

/** The fake, with its state open to the test. */
export interface FakeFiles extends RunFilesPort {
  files: Map<string, Uint8Array>
  modes: Map<string, number>
  /** Every `readFrom` call's offset and length, in order. */
  reads: { path: string; offset: number; length: number }[]
  /** Appends text to a file, as the CLI's stream does. */
  append(path: string, text: string): void
  text(path: string): string | undefined
}

/** A fresh, empty fake. */
export function fakeFiles(): FakeFiles {
  const files = new Map<string, Uint8Array>()
  const modes = new Map<string, number>()
  const reads: FakeFiles[`reads`] = []
  const encode = (text: string) => new TextEncoder().encode(text)
  return {
    files,
    modes,
    reads,
    append(path, text) {
      const old = files.get(path) ?? new Uint8Array()
      const add = encode(text)
      const both = new Uint8Array(old.length + add.length)
      both.set(old)
      both.set(add, old.length)
      files.set(path, both)
    },
    text: (path) => {
      const bytes = files.get(path)
      return bytes && new TextDecoder().decode(bytes)
    },
    makePrivateDir(path) {
      modes.set(path, 0o700)
      return Promise.resolve()
    },
    writePrivate(path, text) {
      files.set(path, typeof text === `string` ? encode(text) : text)
      modes.set(path, 0o600)
      return Promise.resolve()
    },
    writePrivateAtomic(path, text) {
      files.set(path, encode(text))
      modes.set(path, 0o600)
      return Promise.resolve()
    },
    readFrom(path, offset, length) {
      reads.push({ path, offset, length })
      const bytes = files.get(path)
      return Promise.resolve(bytes ? bytes.slice(offset, offset + length) : null)
    },
    size: (path) => Promise.resolve(files.get(path)?.length ?? null),
    remove(path) {
      files.delete(path)
      return Promise.resolve()
    },
    removeDir(path) {
      for (const name of files.keys()) if (name.startsWith(`${path}/`)) files.delete(name)
      modes.delete(path)
      return Promise.resolve()
    },
    list: (dir) =>
      Promise.resolve(
        [...files.keys()].filter((path) => path.startsWith(`${dir}/`))
          .map((path) => path.slice(dir.length + 1)).filter((name) => !name.includes(`/`)),
      ),
  }
}
