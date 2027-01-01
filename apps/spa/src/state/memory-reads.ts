import { createMemoryReadCache } from "@spy4x/realtime/testing"
import { createLocalReads, type LocalReads } from "../modules.ts"

/**
 * The read copies of a device in memory, whose clock a test sets. A test that checks which copies
 * were saved passes its own `entries` and looks into it.
 */
export function memoryReads(
  now: () => number = () => 0,
  entries?: Map<string, { value: unknown; savedAt: number }>,
): LocalReads {
  const cache = createMemoryReadCache(now, entries)
  return createLocalReads(() => cache)
}

/**
 * A signed-in device in memory for one store's tests: the copies it keeps by key, `save` to keep
 * one before the store opens (taken at `savedAt`, epoch ms, 0 by default), the port the store
 * reads through, and `signOut`, which deletes every copy and leaves no device to read from, as
 * `modules.ts` does on a sign-out.
 */
export function memoryDevice() {
  const copies = new Map<string, { value: unknown; savedAt: number }>()
  const cache = createMemoryReadCache(() => 0, copies)
  let signedIn = true
  return {
    copies,
    device: createLocalReads(() => signedIn ? cache : undefined),
    save: (key: string, value: unknown, savedAt = 0) => void copies.set(key, { value, savedAt }),
    signOut: async () => {
      signedIn = false
      await cache.clear()
    },
  }
}
