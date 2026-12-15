import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { zoneLabel } from "@spy4x/time/tz"
import { ZONE_LABEL } from "./i18n-testing.ts"

/** The text `ZONE_LABEL` strips from `text`, each match whole. */
function labels(text: string): string[] {
  return [...text.matchAll(ZONE_LABEL)].map((match) => match[0])
}

describe(`ZONE_LABEL`, () => {
  it(`matches the label the time library makes, with its no-break space before the dot`, () => {
    const label = zoneLabel(`Europe/Berlin`, new Date(`2026-01-15T00:00:00Z`))
    expect(label).toBe(`Berlin, Europe\u00a0· GMT+1`)
    expect(labels(label)).toEqual([label])
  })

  it(`matches a place with a St. prefix and a typographic apostrophe`, () => {
    expect(labels(`St. John’s, America\u00a0· GMT-3:30`)).toEqual([
      `St. John’s, America\u00a0· GMT-3:30`,
    ])
  })

  it(`matches an apostrophe inside a place name`, () => {
    expect(labels(`Dumont d’Urville, Antarctica\u00a0· GMT+10`)).toEqual([
      `Dumont d’Urville, Antarctica\u00a0· GMT+10`,
    ])
  })

  it(`leaves a sentence that ends in a period before a label`, () => {
    expect(`Saved. Berlin, Europe\u00a0· GMT+1`.replaceAll(ZONE_LABEL, ``)).toBe(`Saved.`)
    expect(`Time zone. UTC\u00a0· GMT`.replaceAll(ZONE_LABEL, ``)).toBe(`Time zone.`)
  })
})
