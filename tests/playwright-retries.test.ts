/**
 * Holds that CI never retries a browser test, except the hourly `manual` pipeline's `browser`
 * and `e2e-full` steps, which pass `--retries=1` so the engine updater records every recovered
 * test on its repair issue and blocks deploy if any retry log is missing or incomplete
 * (docs/woodpecker-ci-setup.md). Each Playwright configuration is loaded the way CI loads it,
 * with `CI` set. Also holds that the configuration e2e-local.sh writes records no trace in CI.
 */

import { expect } from "@std/expect"
import { fromFileUrl } from "@std/path"
import { parse } from "@std/yaml"
import { playwrightBaseConfig } from "@jsr/spy4x__preact-system/playwright"
import { trackedFiles } from "./tracked-files.ts"

const ROOT = fromFileUrl(new URL("../", import.meta.url))

/** Loads every configuration with `CI` set. A new one is added here; the second test holds that. */
async function loadConfigs(): Promise<
  Record<string, { default: { retries?: number; reporter?: unknown } }>
> {
  Deno.env.set("CI", "true")
  // e2e/spa refuses to load without the origin its run script names.
  Deno.env.set("SPA_BASE_URL", "http://app.localhost")
  return {
    "playwright.config.ts": await import("../playwright.config.ts"),
    "e2e/spa/playwright.config.ts": await import("../e2e/spa/playwright.config.ts"),
    "e2e/mpa/playwright.config.ts": await import("../e2e/mpa/playwright.config.ts"),
  }
}

Deno.test("no browser test configuration retries a failed test in CI", async () => {
  for (const [path, config] of Object.entries(await loadConfigs())) {
    expect(
      { path, retries: config.default.retries },
      `CI never retries a failed browser test (docs/woodpecker-ci-setup.md); set retries to 0 under CI in the configuration below.`,
    ).toEqual({ path, retries: 0 })
  }
})

Deno.test("every Playwright configuration puts fixtures/reporter.ts first", async () => {
  for (const [path, config] of Object.entries(await loadConfigs())) {
    const reporters = Array.isArray(config.default.reporter) ? config.default.reporter : []
    const first = Array.isArray(reporters[0]) ? reporters[0][0] : undefined
    expect({ path, first: typeof first === "string" && first.endsWith("fixtures/reporter.ts") })
      .toEqual({ path, first: true })
  }
})

/** The configuration e2e-local.sh writes, as the text of its heredoc. */
async function writtenConfig(): Promise<string> {
  const script = await Deno.readTextFile(`${ROOT}infra/scripts/e2e-local.sh`)
  const body = script.match(/<<CONFIG\n([\s\S]*?)\nCONFIG\n/)?.[1]
  expect(
    body,
    `infra/scripts/e2e-local.sh must write its Playwright configuration in a <<CONFIG heredoc; this test reads it.`,
  ).toBeDefined()
  return body!
}

/** Runs that configuration's code with `CI` as given, and returns the `trace` it sets. */
function writtenTrace(body: string, ci: string | undefined): unknown {
  const code = body.replace(/^import .*$/gm, "").replace("export default", "return")
    .replace("$LAUNCH", "")
  const load = new Function("defineConfig", "devices", "playwrightBaseConfig", "Deno", code)
  return load(
    (config: unknown) => config,
    { "Desktop Chrome": {} },
    playwrightBaseConfig,
    { env: { get: () => ci } },
  ).use.trace
}

Deno.test("the configuration e2e-local.sh writes records no trace in CI and keeps a failed test's trace locally", async () => {
  const body = await writtenConfig()
  expect(
    writtenTrace(body, "true"),
    `CI records no browser trace, which costs seconds per page load and is thrown away; set trace to "off" under CI inside the use option that infra/scripts/e2e-local.sh passes to playwrightBaseConfig.`,
  ).toBe("off")
  expect(
    writtenTrace(body, undefined),
    `A local run keeps the trace of a failed test; leave trace at "retain-on-failure" without CI in the configuration that infra/scripts/e2e-local.sh writes.`,
  ).toBe("retain-on-failure")
})

Deno.test("the configuration e2e-local.sh writes sets retries to 0", async () => {
  const body = await writtenConfig()
  expect(
    body,
    `CI never retries a failed browser test (docs/woodpecker-ci-setup.md); add retries: 0 to the configuration that infra/scripts/e2e-local.sh writes.`,
  ).toMatch(/^\s*retries:\s*0,?\s*$/m)
})

Deno.test("every Playwright configuration of the repository is checked", async () => {
  const found = (await trackedFiles(ROOT)).filter((path) =>
    /playwright\.config\.[cm]?[jt]s$/.test(path)
  )
  expect(
    found.sort(),
    `Every Playwright configuration is checked for retries (tests/playwright-retries.test.ts); list each one in loadConfigs in that file, and drop one that is gone.`,
  ).toEqual(Object.keys(await loadConfigs()).sort())
})

Deno.test("only the hourly manual browser and e2e-full steps pass --retries=1", async () => {
  const workflows = (await trackedFiles(ROOT)).filter((path) =>
    /^\.woodpecker\/.+\.ya?ml$/.test(path)
  )
  const found: { path: string; step: string; command: string }[] = []
  for (const path of workflows) {
    const parsed = parse(await Deno.readTextFile(`${ROOT}${path}`)) as {
      steps?: Record<string, { commands?: string[] }>
    }
    for (const [step, body] of Object.entries(parsed.steps ?? {})) {
      for (const command of body.commands ?? []) {
        if (command.includes(`--retries`)) found.push({ path, step, command: command.trim() })
      }
    }
  }
  const allowed = new Set([
    `.woodpecker/ci-browser.yml:browser`,
    `.woodpecker/e2e-nightly.yml:e2e-full`,
  ])
  expect(found.length).toBeGreaterThan(0)
  for (const entry of found) {
    expect(allowed.has(`${entry.path}:${entry.step}`)).toBe(true)
    const match = entry.command.match(
      /^if \[ "\$\$\{CI_PIPELINE_EVENT\}" = manual \]; then (.+); else (.+); fi$/,
    )
    expect(match, `expected manual-only conditional in ${entry.path}:${entry.step}`).not.toBeNull()
    const [, manual, other] = match!
    expect(manual.match(/--retries=\S+/g)).toEqual([`--retries=1`])
    expect(other).not.toContain(`--retries`)
    // Only an hourly run names tiers of specs, so that part is no difference in retries.
    const tiers = ` $\${AFFECTED_TIERS:+--tier=$\${AFFECTED_TIERS}}`
    expect(manual.replace(/\s+--retries=1\b/, ``).replace(tiers, ``)).toBe(other)
  }
})
