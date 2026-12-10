import { expect } from "@std/expect"
import { describe, it } from "@std/testing/bdd"
import { OG_IMAGE_SIZE, OG_IMAGES, ogImageAlt } from "./og-images.ts"

const OG = new URL(`static/og/`, import.meta.url)
/** The words `deno task og` last drew, written by `screenshots/og.ts`. */
const DRAWN = new URL(`screenshots/og-drawn.json`, import.meta.url)
/** Every PNG starts with these eight bytes, then its IHDR chunk (PNG spec, section 5.2). */
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** A PNG's width and height from its IHDR chunk, or `undefined` when the file is no PNG. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const png = SIGNATURE.every((byte, index) => bytes[index] === byte) &&
    new TextDecoder().decode(bytes.subarray(12, 16)) === `IHDR`
  return png ? { width: view.getUint32(16), height: view.getUint32(20) } : undefined
}

describe("the Open Graph cards of the website's pages", () => {
  it("ships a 1200×630 PNG for every card key", async () => {
    const keys = Object.keys(OG_IMAGES)
    // A test that finds no key proves nothing.
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) {
      const size = pngSize(await Deno.readFile(new URL(`${key}.png`, OG)))
      expect({ key, size }).toEqual({ key, size: OG_IMAGE_SIZE })
    }
  })

  it("ships no card that no page uses, such as one of Seed's", async () => {
    const files = []
    for await (const entry of Deno.readDir(OG)) files.push(entry.name)
    expect(files.sort()).toEqual(Object.keys(OG_IMAGES).map((key) => `${key}.png`).sort())
  })

  it("ships cards drawn from the words in OG_IMAGES, not from older ones", async () => {
    // A missing file reads as `undefined`, so it fails with the same hint as stale words.
    const drawn = await Deno.readTextFile(DRAWN).then(JSON.parse, () => undefined)
    expect(drawn, `The cards are stale: run \`deno task --cwd apps/mpa og\``).toEqual(OG_IMAGES)
  })

  it("describes each card in its alt text by the product, its headline and its line", () => {
    for (const [key, { headline, line }] of Object.entries(OG_IMAGES)) {
      expect(ogImageAlt(key as keyof typeof OG_IMAGES)).toBe(
        `Issuemill card: ${headline.replace(/\.$/, ``)}. ${line}.`,
      )
    }
  })

  it("never puts two periods in a row in the alt text, even after a headline that ends in one", () => {
    expect(OG_IMAGES.home.headline.endsWith(`.`)).toBe(true)
    for (const key of Object.keys(OG_IMAGES)) {
      expect(ogImageAlt(key as keyof typeof OG_IMAGES)).not.toContain(`..`)
    }
  })
})
