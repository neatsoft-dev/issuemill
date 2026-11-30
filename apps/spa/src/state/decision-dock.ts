import { signal } from "@preact/signals"
import { browserStorage } from "@spy4x/platform/browser/storage"
import type { KeyValueStore } from "@spy4x/platform/universal/key-value-store"

/** Where this device keeps whether the decision dock is expanded. */
export const DOCK_OPEN_KEY = `ringmaster:decision-dock`

/**
 * Whether the decision dock is expanded on this device, kept in `storage` (`browserStorage()` in
 * the app, which never throws). Until the owner chooses here, it is expanded on a wide screen and
 * collapsed on a phone (`phone`); nothing is sent to the server.
 */
export function createDockSetting(storage: KeyValueStore, phone: () => boolean) {
  const stored = storage.getItem(DOCK_OPEN_KEY)
  const open = signal(stored === null ? !phone() : stored === `open`)
  return {
    open,
    set(value: boolean): void {
      open.value = value
      storage.setItem(DOCK_OPEN_KEY, value ? `open` : `closed`)
    },
  }
}

/** Below `md` (48rem), where the rail turns into the tab bar and the dock into a sheet. */
const isPhone = (): boolean => globalThis.matchMedia?.(`(max-width: 47.99rem)`).matches ?? false

/** This device's dock setting. */
export const dockSetting = createDockSetting(browserStorage(), isPhone)
