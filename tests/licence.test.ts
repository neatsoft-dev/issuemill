/// <reference lib="deno.ns" />
/**
 * Holds the licence files in place. Ringmaster is AGPL-3.0, and it is built on Seed, whose MIT
 * notice must stay with the code taken from it. Losing either file, or editing the AGPL text, would
 * publish the code under terms nobody chose.
 */

import { expect } from "@std/expect"
import { encodeHex } from "@std/encoding/hex"

const root = new URL(`../`, import.meta.url)
const read = (path: string) => Deno.readTextFile(new URL(path, root))

/** SHA-256 of GitHub's AGPL-3.0 licence template, which its licence API detects as `AGPL-3.0`. */
const AGPL_SHA256 = `8d56b405468aad11f87ab5763f901e276e08d9646ff5c8481b1762b6b789e9ed`

Deno.test(`LICENSE is the unchanged GNU AGPL-3.0 text`, async () => {
  const bytes = await Deno.readFile(new URL(`LICENSE`, root))
  const sha = encodeHex(await crypto.subtle.digest(`SHA-256`, bytes))
  expect(sha).toBe(AGPL_SHA256)
})

Deno.test(`Seed's MIT notice stays in LICENSES/MIT-seed.txt`, async () => {
  const text = await read(`LICENSES/MIT-seed.txt`)
  expect(text).toMatch(/^MIT License\n/)
  expect(text).toMatch(/^Copyright \(c\) \d{4} .+$/m)
  expect(text).toContain(
    `The above copyright notice and this permission notice shall be included in all\n` +
      `copies or substantial portions of the Software.`,
  )
})

Deno.test(`the README links both licences and the security policy`, async () => {
  const readme = await read(`README.md`)
  expect(readme).toContain(`(LICENSE)`)
  expect(readme).toContain(`(LICENSES/MIT-seed.txt)`)
  expect(readme).toContain(`(SECURITY.md)`)
})
