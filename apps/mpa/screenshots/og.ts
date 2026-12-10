/**
 * Draws the website's Open Graph cards: `og.html` once per key of `OG_IMAGES`, at 1200×630, into
 * `static/og/<key>.png`, each page's headline over the dark Now screenshot, so `deno task
 * screenshots` runs first. The page is served from a made-up origin that maps to this app's files,
 * so it needs no server, no account and nothing from outside. ImageMagick (`magick`) shrinks each
 * file. Run it with `deno task og` from `apps/mpa`.
 */
import { chromium } from "playwright"
import { OG_IMAGE_SIZE, OG_IMAGES } from "../og-images.ts"

const MPA = new URL(`../`, import.meta.url)
const OUT = new URL(`static/og/`, MPA)
/** The words of every card as last drawn, outside `static/` so it is not served. */
const DRAWN = new URL(`screenshots/og-drawn.json`, MPA)
const ORIGIN = `http://og.invalid`
/** A card past this size is too heavy for a link preview. */
const MAX_BYTES = 150 * 1024

/** The file a request to the made-up origin asks for: fonts, shots in `static/`; the rest as is. */
function fileFor(url: string): URL {
  const path = new URL(url).pathname.slice(1)
  return new URL(/^(fonts|shots)\//.test(path) ? `static/${path}` : path, MPA)
}

async function magick(...args: string[]): Promise<void> {
  const { success, stderr } = await new Deno.Command(`magick`, { args, stderr: `piped` }).output()
  if (!success) throw new Error(`magick ${args.join(` `)}: ${new TextDecoder().decode(stderr)}`)
}

await Deno.mkdir(OUT, { recursive: true })
const scratch = await Deno.makeTempDir()
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ viewport: OG_IMAGE_SIZE, deviceScaleFactor: 1 })
  await context.route(`**/*`, async (route) => {
    const url = route.request().url()
    if (!url.startsWith(`${ORIGIN}/`)) return route.abort()
    try {
      await route.fulfill({ path: fileFor(url).pathname })
    } catch {
      await route.fulfill({ status: 404 })
    }
  })
  for (const [key, { eyebrow, headline, line }] of Object.entries(OG_IMAGES)) {
    const page = await context.newPage()
    const query = new URLSearchParams({ eyebrow, title: headline, sub: line })
    await page.goto(`${ORIGIN}/screenshots/og.html?${query}`)
    await page.evaluate(() => document.fonts.ready)
    await page.locator(`body[data-ready]`).waitFor({ state: `attached` })
    const master = `${scratch}/${key}.png`
    await page.screenshot({ path: master })
    await page.close()
    const target = new URL(`${key}.png`, OUT).pathname
    // A screenshot keeps its gradients only in full colour; 256 colours when that is too heavy.
    await magick(master, `-strip`, `-define`, `png:compression-level=9`, target)
    if ((await Deno.stat(target)).size > MAX_BYTES) {
      await magick(master, `-strip`, `-colors`, `256`, `-define`, `png:compression-level=9`, target)
    }
    const { size } = await Deno.stat(target)
    if (size > MAX_BYTES) throw new Error(`${target} is ${size} bytes, over ${MAX_BYTES}`)
    console.log(`${target} ${size} bytes`)
  }
  // The words just drawn, so `og-images.test.ts` fails when `OG_IMAGES` changes without a redraw.
  await Deno.writeTextFile(DRAWN, `${JSON.stringify(OG_IMAGES, null, 2)}\n`)
} finally {
  await browser.close()
  await Deno.remove(scratch, { recursive: true })
}
