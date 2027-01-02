import { expect, test } from "@playwright/test"
import { AxeBuilder } from "@axe-core/playwright"
import en from "../../i18n/site/en.ts"
import ru from "../../i18n/site/ru.ts"
import es from "../../i18n/site/es.ts"
import de from "../../i18n/site/de.ts"
import ptBr from "../../i18n/site/pt-BR.ts"
import ar from "../../i18n/site/ar.ts"
import fr from "../../i18n/site/fr.ts"
import ja from "../../i18n/site/ja.ts"
import zhCn from "../../i18n/site/zh-CN.ts"

/** The home page in each language: its address, its direction and its heading from the catalog. */
const PAGES = [
  { language: `en`, path: `/`, dir: `ltr`, heading: en[`Home.h1`] },
  { language: `ru`, path: `/ru`, dir: `ltr`, heading: ru[`Home.h1`] },
  { language: `es`, path: `/es`, dir: `ltr`, heading: es[`Home.h1`] },
  { language: `de`, path: `/de`, dir: `ltr`, heading: de[`Home.h1`] },
  { language: `pt-BR`, path: `/pt-BR`, dir: `ltr`, heading: ptBr[`Home.h1`] },
  { language: `ar`, path: `/ar`, dir: `rtl`, heading: ar[`Home.h1`] },
  { language: `fr`, path: `/fr`, dir: `ltr`, heading: fr[`Home.h1`] },
  { language: `ja`, path: `/ja`, dir: `ltr`, heading: ja[`Home.h1`] },
  { language: `zh-CN`, path: `/zh-CN`, dir: `ltr`, heading: zhCn[`Home.h1`] },
] as const

test.describe(`the website in every language, without JavaScript`, () => {
  test.use({ javaScriptEnabled: false })

  for (const { language, path, dir, heading } of PAGES) {
    test(`${path} answers in ${language}, with its own canonical address and every alternate`, async ({ page }) => {
      const response = await page.goto(path)

      expect(response?.status()).toBe(200)
      await expect(page.locator(`html`)).toHaveAttribute(`lang`, language)
      await expect(page.locator(`html`)).toHaveAttribute(`dir`, dir)
      await expect(page.getByRole(`heading`, { level: 1 })).toHaveText(heading)
      const canonical = await page.locator(`link[rel=canonical]`).getAttribute(`href`)
      expect(new URL(canonical!).pathname).toBe(path)
      await expect(page.locator(`link[rel=alternate][hreflang]`)).toHaveCount(10)
      const fallback = await page.locator(`link[rel=alternate][hreflang=x-default]`)
        .getAttribute(`href`)
      expect(new URL(fallback!).pathname).toBe(`/`)
    })
  }

  test(`the footer's language picker opens the same page in another language`, async ({ page }) => {
    await page.goto(`/ar`)
    const german = page.locator(`[data-e2e=site-languages] a[hreflang=de]`)
    // The browser draws the footer only once it is on screen (`content-visibility` in styles.css).
    // A click in the same instant as the scroll misses the link, and no person is that fast.
    await german.scrollIntoViewIfNeeded()
    await expect(german).toBeInViewport()
    await german.click()

    await expect(page).toHaveURL(/\/de$/)
    await expect(page.getByRole(`heading`, { level: 1 })).toHaveText(de[`Home.h1`])
  })

  test(`the header's language menu opens the same page in another language`, async ({ page }) => {
    await page.goto(`/`)
    const menu = page.locator(`[data-e2e=site-header-languages]`)
    await menu.locator(`summary`).click()
    await menu.locator(`a[hreflang=zh-CN]`).click()

    await expect(page).toHaveURL(/\/zh-CN$/)
    await expect(page.getByRole(`heading`, { level: 1 })).toHaveText(zhCn[`Home.h1`])
  })

  for (const { language, path } of PAGES) {
    test(`${path} does not scroll sideways on a 320 px phone, and still offers every language`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 640 })
      await page.goto(path)

      expect(await page.evaluate(() => document.documentElement.scrollWidth), language).toBe(320)
      await expect(page.locator(`[data-e2e=site-languages]`)).toBeVisible()
    })
  }

  test(`/en answers 301 to /, and /xx answers 404`, async ({ request }) => {
    const english = await request.get(`/en`, { maxRedirects: 0 })
    expect(english.status()).toBe(301)
    expect(english.headers()[`location`]).toBe(`/`)

    expect((await request.get(`/xx`, { maxRedirects: 0 })).status()).toBe(404)
  })

  test(`an address with a trailing slash answers 301 to the address without it`, async ({ request }) => {
    for (
      const [path, target] of [[`/de/`, `/de`], [`/zh-CN/`, `/zh-CN`]]
    ) {
      const answer = await request.get(path, { maxRedirects: 0 })
      expect(answer.status(), path).toBe(301)
      expect(answer.headers()[`location`], path).toBe(target)
      expect((await request.get(target, { maxRedirects: 0 })).status(), target).toBe(200)
    }
  })
})

// The menu closes on Escape only once its island has woken, so these run with JavaScript.
for (const width of [390, 1440]) {
  test(`at ${width} px a keyboard user opens the header's language menu and closes it with Escape`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto(`/`)
    const menu = page.locator(`[data-e2e=site-header-languages]`)
    const trigger = menu.locator(`[data-e2e=language-menu]`)
    const item = menu.locator(`a[hreflang=de]`)
    // The woken menu's trigger is a button that says whether it is open.
    await expect(trigger).toHaveAttribute(`aria-expanded`, `false`)

    await trigger.focus()
    await page.keyboard.press(`Enter`)
    await expect(item).toBeVisible()
    // The open menu takes focus on its first language, where the keyboard user now is.
    await expect(menu.locator(`a[hreflang]`).first()).toBeFocused()
    await page.keyboard.press(`Escape`)

    await expect(item).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(trigger).toHaveAttribute(`aria-expanded`, `false`)
  })
}

// axe-core runs in the page, so this check needs JavaScript.
test(`an Arabic page, read right to left, has no accessibility violations`, async ({ page }) => {
  await page.goto(`/ar`)

  const result = await new AxeBuilder({ page }).analyze()
  expect(result.violations.map((v) => v.id)).toEqual([])
})
