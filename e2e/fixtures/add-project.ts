import type { Page } from "@playwright/test"
import { expect } from "./stack.ts"
import { gotoApp } from "./app.ts"

/** Adds the project `name` on `account` through the form, as a person does. */
export async function addProject(page: Page, name: string, account: string): Promise<void> {
  await gotoApp(page, `/projects/new`, page.locator("[data-e2e=project-add-name]"))
  await page.locator("[data-e2e=project-add-name]").fill(name)
  // Picked, as other specs may have signed in more accounts, which leaves none picked.
  const choice = page.locator(`[data-e2e=project-add-account-${account}]`)
  await choice.check()
  await expect(page.locator("[data-e2e=project-add-offline]")).toBeHidden()
  await expect(choice).toBeChecked()
  await submitProject(page, name)
}

/** Submits the filled form and checks that the requested project opens. */
export async function submitProject(page: Page, name: string): Promise<void> {
  // The account list can arrive over HTTP before the command socket opens.
  await expect(page.locator("[data-e2e=shell-ws-status]")).toHaveText("Online")
  await page.locator("[data-e2e=project-add-submit]").click()
  // A lost reply can trigger a second read. Report only the outcome, never form contents.
  const outcome = await page.waitForFunction(
    function projectNavigationOrRefusal(path) {
      if (location.pathname !== "/projects/new") {
        return location.pathname === path ? "opened" : "wrong destination"
      }
      if (document.querySelector("[data-e2e=project-add-name][aria-invalid=true]")) {
        return "repository refused"
      }
      if (document.querySelector("#project-add-account-error [data-e2e=project-add-error]")) {
        return "account refused"
      }
      if (document.querySelector("[data-e2e=project-add-error-link]")) return "reply lost"
      if (document.querySelector("[data-e2e=project-add-error]")) {
        return document.querySelector("[data-e2e=project-add-offline]") ? "offline" : "add failed"
      }
    },
    `/projects/${name}`,
    { timeout: 30_000 },
  )
  expect(await outcome.jsonValue(), "Add project outcome").toBe("opened")
  await expect(page).toHaveURL(`/projects/${name}`)
}
