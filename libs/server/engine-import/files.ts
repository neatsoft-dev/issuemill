/**
 * The file port of the transcript import: listing, stat and ranged reads under the transcripts
 * folder. The adapter on the host is in `infra/scripts/engine-import.ts`; the tests use
 * `testing/memory-files.ts`.
 *
 * @module
 */

/** One entry of a folder. A symbolic link is neither a file nor a folder. */
export interface DirEntry {
  name: string
  isFile: boolean
  isDirectory: boolean
}

/** File access the import needs. Every path is absolute. */
export interface TranscriptFiles {
  /** The entries of a folder; empty when it is absent. */
  readDir(path: string): Promise<DirEntry[]>
  /** The size and the modification time in whole milliseconds; null when the file is absent. */
  stat(path: string): Promise<{ size: number; mtimeMs: number } | null>
  /**
   * At most `length` bytes of `path` from byte `offset`: empty past the end, null when the file is
   * absent. Only the bytes asked for are read.
   */
  readFrom(path: string, offset: number, length: number): Promise<Uint8Array | null>
}
