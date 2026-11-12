/// <reference lib="deno.ns" />
import { expect } from "@std/expect"
import { createDevRoute, type DevRouteDeps } from "./dev.ts"

/** The development route with the free plan answer and `isDev` given; nothing else is reached. */
function devRoute(freePlanAllowsNothing: boolean, isDev = true) {
  return createDevRoute({
    isDev,
    db: {} as DevRouteDeps["db"],
    sql: {} as DevRouteDeps["sql"],
    closeSockets: () => 0,
    forgetCodeBudget: () => Promise.resolve(),
    freePlanAllowsNothing,
  })
}

Deno.test("the free plan route tells the e2e specs whether the free plan allows nothing", async () => {
  for (const allowsNothing of [true, false]) {
    const response = await devRoute(allowsNothing).request("/free-plan")
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ allowsNothing })
  }
})

Deno.test("the free plan route refuses outside development", async () => {
  const response = await devRoute(true, false).request("/free-plan")
  expect(response.status).toBe(403)
})

Deno.test("the engine run route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, false).request("/engine-run", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "e2e run" }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine run route refuses a body without a usable name", async () => {
  for (const body of [{}, { name: "" }, { name: "x".repeat(101) }, { name: 7 }]) {
    const response = await devRoute(true).request("/engine-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(400)
  }
})

Deno.test("the engine run route refuses an empty or overlong activity line", async () => {
  for (const activity of ["", "x".repeat(301), 7]) {
    const response = await devRoute(true).request("/engine-run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "e2e run", activity }),
    })
    expect(response.status).toBe(400)
  }
})

Deno.test("the engine activity route refuses outside development and writes nothing", async () => {
  const response = await devRoute(true, false).request("/engine-run/activity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01a1cd00-0000-7000-8000-000000000001", activity: "Working." }),
  })
  expect(response.status).toBe(403)
})

Deno.test("the engine activity route refuses a body without a run id or a usable line", async () => {
  const id = "01a1cd00-0000-7000-8000-000000000001"
  for (
    const body of [{ activity: "x" }, { id: "run-1", activity: "x" }, { id }, { id, activity: "" }]
  ) {
    const response = await devRoute(true).request("/engine-run/activity", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    expect(response.status).toBe(400)
  }
})
