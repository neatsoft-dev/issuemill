import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import type { KeyValueStore } from "@spy4x/platform/universal/key-value-store"
import { createDockSetting, DOCK_OPEN_KEY } from "./decision-dock.ts"

/** A device's storage in memory. */
function memory(): KeyValueStore & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  } as KeyValueStore & { values: Map<string, string> }
}

describe(`the decision dock's setting`, () => {
  it(`starts expanded on a wide screen and collapsed on a phone on a first visit`, () => {
    expect(createDockSetting(memory(), () => false).open.value).toBe(true)
    expect(createDockSetting(memory(), () => true).open.value).toBe(false)
  })

  it(`keeps the owner's choice on this device, over the screen's default`, () => {
    const storage = memory()
    createDockSetting(storage, () => false).set(false)
    expect(storage.values.get(DOCK_OPEN_KEY)).toBe(`closed`)
    expect(createDockSetting(storage, () => false).open.value).toBe(false)
    createDockSetting(storage, () => true).set(true)
    expect(createDockSetting(storage, () => true).open.value).toBe(true)
  })
})
