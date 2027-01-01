/// <reference lib="deno.ns" />
import { type APIResponse, expect, test } from "@playwright/test"
import { watchCspViolations } from "../fixtures/csp.ts"

/** The stand-in Umami's origin on the main test site (`e2e/mpa/run.sh`). */
const UMAMI = Deno.env.get("MPA_UMAMI_ORIGIN")!

/**
 * Checks the headers of `response`. No answer allows an inline script: a page's islands wake from
 * a script file. Only the blog's list and post pages (`blogPage`) allow `https:` images.
 */
function expectSecurityHeaders(response: APIResponse, { blogPage = false, analytics = true } = {}) {
  const headers = response.headers()
  const tracker = analytics ? ` ${UMAMI}` : ""
  expect(headers["content-security-policy"]).toBe(
    `default-src 'self'; script-src 'self'${tracker}; style-src 'self'; ` +
      `img-src 'self' data:${blogPage ? " https:" : ""}; ` +
      `connect-src 'self'${tracker}; object-src 'none'; base-uri 'self'; ` +
      `form-action 'self'; ` +
      "frame-ancestors 'none'",
  )
  expect(headers["x-content-type-options"]).toBe("nosniff")
  expect(headers["referrer-policy"]).toBe("no-referrer")
  expect(headers["x-frame-options"]).toBe("DENY")
  expect(headers["strict-transport-security"]).toBe("max-age=15552000; includeSubDomains")
}

test("the website sends the security headers with a page, its stylesheet and an unknown address", async ({ request }) => {
  const page = await request.get("/")
  expect(page.status()).toBe(200)
  expectSecurityHeaders(page)

  const stylesheet = (await page.text()).match(/<link rel="stylesheet" href="([^"]+)"/)![1]
  const css = await request.get(stylesheet.replaceAll("&amp;", "&"))
  expect(css.status()).toBe(200)
  expect(css.headers()["content-type"]).toContain("text/css")
  expectSecurityHeaders(css)

  const unknown = await request.get("/no-such-page")
  expect(unknown.status()).toBe(404)
  expectSecurityHeaders(unknown)
  // The error page keeps the site's frame, so the visitor can go on from it.
  expect(await unknown.text()).toContain("Page not found")
  expect(await unknown.text()).toContain(`data-e2e="site-contact"`)

  // A post's page, here one that is not live, may show the post's https: images.
  for (const path of ["/blog/no-such-post", "/de/blog/no-such-post"]) {
    const post = await request.get(path)
    expect(post.status()).toBe(404)
    expectSecurityHeaders(post, { blogPage: true })
  }
  // The list draws each post's cover, so it allows https: images too.
  expectSecurityHeaders(await request.get("/blog"), { blogPage: true })
  expectSecurityHeaders(await request.get("/blogs/a-post"))
})

test("without analytics the website allows scripts and connections only to itself", async ({ request }) => {
  const page = await request.get(`${Deno.env.get("NO_ANALYTICS_MPA_BASE_URL")!}/`)
  expect(page.status()).toBe(200)
  expectSecurityHeaders(page, { analytics: false })
})

test("the website lets other origins embed its images and no other answer (#1724)", async ({ request }) => {
  const image = await request.get("/shots/now-desktop-light-720.webp")
  expect(image.status()).toBe(200)
  expect(image.headers()["content-type"]).toBe("image/webp")
  expect(image.headers()["cross-origin-resource-policy"]).toBe("cross-origin")

  const page = await request.get("/")
  expect(page.headers()["cross-origin-resource-policy"]).toBe("same-origin")
})

test("a visitor opens the website without a refusal under the content security policy", async ({ context, page }) => {
  const violations = await watchCspViolations(context)

  // The stylesheet is asked for and applied: a refused one is never requested.
  const stylesheet = page.waitForResponse((response) => response.url().includes("/assets/"))
  await page.goto("/")
  expect((await stylesheet).status()).toBe(200)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "AI agents build your software. I run them for you.",
  )
  expect(await page.evaluate(() => document.styleSheets.length)).toBeGreaterThan(0)
  await page.goto("/ar")
  await page.goto("/no-such-page")

  expect(violations).toEqual([])
})
