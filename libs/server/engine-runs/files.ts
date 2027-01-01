/**
 * The file port of the engine: a run's folder and files under the runs folder. The adapter on the
 * host is in `infra/scripts/engine-run.ts`; the tests use `testing/fake-files.ts`.
 *
 * @module
 */

/** File operations the run lifecycle needs. */
export interface RunFilesPort {
  /** Creates `path` and its parents; `path` itself gets mode 700 even when it existed. */
  makePrivateDir(path: string): Promise<void>
  /** Writes `text` to a file only its owner may read (mode 600), replacing any content. */
  writePrivate(path: string, text: string | Uint8Array): Promise<void>
  /**
   * Writes `text` to `<path>.tmp` (mode 600), then renames it to `path`, so a reader sees the
   * whole file or none. A second write to `path` replaces it the same way.
   */
  writePrivateAtomic(path: string, text: string): Promise<void>
  /**
   * At most `length` bytes of `path` from byte `offset`: empty past the end, null when the file is
   * absent. Only the bytes asked for are read.
   */
  readFrom(path: string, offset: number, length: number): Promise<Uint8Array | null>
  /** The size of file `path` in bytes, or null when it is absent. */
  size(path: string): Promise<number | null>
  /** Removes a file; a missing one is not an error. */
  remove(path: string): Promise<void>
  /** Removes a folder with all it holds; a missing one is not an error. */
  removeDir(path: string): Promise<void>
  /** The names in folder `dir`; empty when it is absent. */
  list(dir: string): Promise<string[]>
}

/** Reads at most `max` bytes with `read`; throws when there are more. */
export async function readBounded(
  read: (buffer: Uint8Array) => Promise<number | null>,
  max: number,
): Promise<Uint8Array> {
  const all = new Uint8Array(max + 1)
  let size = 0
  while (size <= max) {
    const got = await read(all.subarray(size))
    if (got === null) break
    size += got
  }
  if (size > max) throw new Error(`more than ${max} bytes`)
  return all.slice(0, size)
}
