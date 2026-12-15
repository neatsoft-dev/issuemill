import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { ZONE_LABEL } from "./i18n-testing.ts"

/** The text `ZONE_LABEL` strips from `text`, each match whole. */
function labels(text: string): string[] {
  return [...text.matchAll(ZONE_LABEL)].map((match) => match[0])
}

describe(`ZONE_LABEL`, () => {
  it(`matches a place with a St. prefix and a typographic apostrophe`, () => {
    expect(labels(`St. John’s, America · GMT-3:30`)).toEqual([`St. John’s, America · GMT-3:30`])
  })

  it(`matches an apostrophe inside a place name`, () => {
    expect(labels(`Dumont d’Urville, Antarctica · GMT+10`)).toEqual([
      `Dumont d’Urville, Antarctica · GMT+10`,
    ])
  })

  it(`leaves a sentence that ends in a period before a label`, () => {
    expect(`Saved. Berlin, Europe · GMT+1`.replaceAll(ZONE_LABEL, ``)).toBe(`Saved.`)
    expect(`Time zone. UTC · GMT`.replaceAll(ZONE_LABEL, ``)).toBe(`Time zone.`)
  })
})
