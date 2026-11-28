import { createMemoryReadCache } from "@spy4x/realtime/testing"
import { createLocalReads, type LocalReads } from "../modules.ts"

/** The read copies of a device in memory, whose clock a test sets. */
export function memoryReads(now: () => number = () => 0): LocalReads {
  const cache = createMemoryReadCache(now)
  return createLocalReads(() => cache)
}

/**
 * A signed-in device in memory for one store's tests: the copies it keeps by key, `save` to keep
 * one before the store opens, the port the store reads through, and `signOut`, which deletes every
 * copy and leaves no device to read from, as `modules.ts` does on a sign-out.
 */
export function memoryDevice() {
  const copies = new Map<string, { value: unknown; savedAt: number }>()
  const cache = createMemoryReadCache(() => 0, copies)
  let signedIn = true
  return {
    copies,
    device: createLocalReads(() => signedIn ? cache : undefined),
    save: (key: string, value: unknown) => void copies.set(key, { value, savedAt: 0 }),
    signOut: async () => {
      signedIn = false
      await cache.clear()
    },
  }
}
