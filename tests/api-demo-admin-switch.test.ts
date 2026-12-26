/**
 * With the demo off, the API's entry point retires the public demo's administrator, whose password
 * is published (docs/demo.md, "Turning it off"). `retirePublicDemoAdmin` has its own test
 * (`tests/integration/demo-admins.integration.test.ts`); `index.ts` runs against the real
 * environment and database at import, so this reads its source.
 */

Deno.test("the API's entry point retires the public demo admin before it builds the app", async () => {
  const index = await Deno.readTextFile(new URL(`../apps/api/index.ts`, import.meta.url))
  const call = index.search(/^if \(!config\.demo\) await retirePublicDemoAdmin\(db\)$/m)
  if (call < 0 || call > index.indexOf(`await createApiApp({`)) {
    throw new Error(
      `apps/api/index.ts must run "if (!config.demo) await retirePublicDemoAdmin(db)" on a line of ` +
        `its own before createApiApp: with the demo off, its published password must not work`,
    )
  }
})
