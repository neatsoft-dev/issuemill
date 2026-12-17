import { createServer } from "npm:vite@7.3.6"
import { chromium } from "playwright"
import { fromFileUrl } from "@std/path"

/**
 * Draws every mockup screen with a dev server of vite.config.ts and writes it to `<revision>/` as
 * a PNG. Usage: `deno run -A --node-modules-dir=auto render.ts [revision]`.
 */
const revision = Deno.args[0] ?? `r1`
const folder = fromFileUrl(new URL(`./`, import.meta.url))
const WIDTHS = { 390: 844, 1440: 900 } as const

interface Screen {
  view: string
  state: string
  name: string
  /** Every width and theme, or the phone's light page only. */
  all: boolean
}

const SCREENS: Screen[] = [
  { view: `now`, state: `main`, name: `now`, all: true },
  { view: `now`, state: `clear`, name: `now-all-clear`, all: false },
  { view: `trends`, state: `main`, name: `trends`, all: true },
  { view: `trends`, state: `empty`, name: `trends-empty`, all: false },
  { view: `day`, state: `main`, name: `day`, all: true },
  { view: `day`, state: `busy`, name: `day-busy`, all: false },
  { view: `day`, state: `empty`, name: `day-empty`, all: false },
]

const server = await createServer({ configFile: `${folder}vite.config.ts`, logLevel: `error` })
let browser
try {
  await server.listen()
  const base = server.resolvedUrls!.local[0]
  browser = await chromium.launch()
  await Deno.mkdir(`${folder}${revision}`, { recursive: true })
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  // The first load makes Vite pre-bundle dependencies, which can reload the page once.
  await page.goto(`${base}?view=now`)
  await page.waitForSelector(`#app[data-ready]`, { timeout: 120_000 })
  for (const screen of SCREENS) {
    const shots = screen.all
      ? ([390, 1440] as const).flatMap((width) =>
        ([`light`, `dark`] as const).map((theme) => ({ width, theme }))
      )
      : [{ width: 390 as const, theme: `light` as const }]
    for (const { width, theme } of shots) {
      await page.setViewportSize({ width, height: WIDTHS[width] })
      const url = `${base}?view=${screen.view}&state=${screen.state}&theme=${theme}`
      await page.goto(url)
      await page.waitForSelector(`#app[data-ready]`, { timeout: 60_000 })
      await page.evaluate(() => document.fonts.ready)
      const suffix = screen.all ? `-${width}-${theme}` : `-390`
      // The viewport takes the page's height, so the fixed tab bar sits at the page's foot.
      const height = await page.evaluate(() => document.documentElement.scrollHeight)
      await page.setViewportSize({ width, height: Math.max(height, WIDTHS[width]) })
      await page.screenshot({ path: `${folder}${revision}/${screen.name}${suffix}.png` })
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
