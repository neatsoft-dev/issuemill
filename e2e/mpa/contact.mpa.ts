import { expect, test } from "@playwright/test"

// The contact page is a plain form: sending, refusing and thanking all work without a script.
// Three posts in all, under the API's five an hour per address.
test.use({ javaScriptEnabled: false })

test("a visitor without JavaScript picks a service from a link, fixes a refused address and lands on the thank-you page", async ({ page }) => {
  await page.goto("/contact?service=managed")
  await expect(page.locator("[data-e2e=contact-service]")).toHaveValue("managed")

  await page.locator("[data-e2e=contact-name]").fill("Ada Lovelace")
  // The browser's own email check lets an address without a top-level domain through; the API's
  // schema refuses it, so this reaches the server's refusal.
  await page.locator("[data-e2e=contact-email]").fill("ada@example")
  await page.locator("[data-e2e=contact-message]").fill("Please run the agents for my team.")
  await page.locator("[data-e2e=contact-submit]").click()

  const email = page.locator("[data-e2e=contact-email]")
  await expect(email).toHaveAttribute("aria-invalid", "true")
  await expect(email).toBeFocused()
  await expect(page.locator("[data-e2e=contact-message]")).toHaveValue(
    "Please run the agents for my team.",
  )
  await expect(page.locator("[data-e2e=contact-service]")).toHaveValue("managed")

  await email.fill("ada@example.com")
  await page.locator("[data-e2e=contact-submit]").click()

  await expect(page).toHaveURL(/\/contact\/sent$/)
  await expect(page.locator("[data-e2e=contact-sent]")).toBeVisible()
  await expect(page.getByText("Thank you, Ada Lovelace. I'll reply to ada@example.com myself."))
    .toBeVisible()

  // A reload no longer has the cookie: the page says only that the message went.
  await page.reload()
  await expect(page.locator("[data-e2e=contact-sent]")).toBeVisible()
  await expect(page.getByText("Thank you")).toHaveCount(0)
})

test("after a send that did not go through, focus lands on the notice above the form", async ({ page }) => {
  await page.goto("/contact")
  // The page makes the message's id itself; a broken one is refused with no field to blame, which
  // is what a failed send looks like to the visitor.
  await page.route("**/contact", (route) =>
    route.request().method() === "POST"
      ? route.continue({
        postData: route.request().postData()!.replace(/(^|&)id=[^&]*/, "$1id=not-an-id"),
      })
      : route.continue())
  await page.locator("[data-e2e=contact-name]").fill("Ada Lovelace")
  await page.locator("[data-e2e=contact-email]").fill("ada@example.com")
  await page.locator("[data-e2e=contact-message]").fill("Please run the agents for my team.")
  await page.locator("[data-e2e=contact-submit]").click()

  const notice = page.locator("[data-e2e=contact-failed]")
  await expect(notice).toBeFocused()
  const [noticeBox, nameBox] = [
    await notice.boundingBox(),
    await page.locator("[data-e2e=contact-name]").boundingBox(),
  ]
  expect(noticeBox!.y).toBeLessThan(nameBox!.y)
})

test("the contact page preselects the question for a link without a known service", async ({ page }) => {
  await page.goto("/contact?service=unknown")
  await expect(page.locator("[data-e2e=contact-service]")).toHaveValue("question")
})
