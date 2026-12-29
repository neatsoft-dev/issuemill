import { expect } from "@std/expect"
import { exactSpec, planLines, planPasses, SMOKE_SPECS } from "./e2e-local-plan.ts"

/** The filter Playwright gets for spec `name`. */
const x = exactSpec

/**
 * Whether Playwright picks the file at `path` for the file argument `arg`, read the way
 * playwright@1.57.0 reads it (`lib/util.js`: `parseLocationArg`, `forceRegExp`).
 */
const playwrightPicks = (arg: string, path: string): boolean => {
  const file = /^(.*?):(\d+):?(\d+)?$/.exec(arg)?.[1] ?? arg
  const slashed = file.match(/^\/(.*)\/([gi]*)$/)
  const re = slashed ? new RegExp(slashed[1], slashed[2]) : new RegExp(file, `gi`)
  return re.test(path)
}

const EXISTING = [
  `e2e/notes.e2e.ts`,
  `e2e/sessions.e2e.ts`,
  `e2e/offline.e2e.ts`,
  `e2e/local-data.e2e.ts`,
]
const isSpecFile = (path: string): boolean => EXISTING.includes(path)

Deno.test("a run that names no spec runs the other specs on the dev server, then the offline specs on the built SPA", () => {
  expect(planPasses([], undefined, isSpecFile)).toEqual([
    { server: `dev`, specs: `other`, args: [] },
    { server: `built`, specs: `offline`, args: [] },
  ])
})

Deno.test("an argument that is not a spec path goes to both passes", () => {
  expect(planPasses([`-g`, `signing another`, `--workers=1`], undefined, isSpecFile)).toEqual([
    { server: `dev`, specs: `other`, args: [`-g`, `signing another`, `--workers=1`] },
    { server: `built`, specs: `offline`, args: [`-g`, `signing another`, `--workers=1`] },
  ])
})

Deno.test("a run that names only offline specs makes one pass, on the built SPA", () => {
  expect(planPasses([`e2e/offline.e2e.ts`, `e2e/local-data.e2e.ts:204`], undefined, isSpecFile))
    .toEqual([
      {
        server: `built`,
        specs: `offline`,
        args: [x(`offline.e2e.ts`), `${x(`local-data.e2e.ts`)}:204`],
      },
    ])
})

Deno.test("the specs that drop the connection of an open page run on the built SPA", () => {
  for (const name of [`groups-socket`, `realtime-resume`, `push-sign-out`]) {
    const [pass, ...rest] = planPasses([`e2e/${name}.e2e.ts`], undefined, () => true)
    expect([name, pass.server, rest]).toEqual([name, `built`, []])
  }
})

Deno.test("a run that names only other specs makes one pass, on the dev server", () => {
  expect(planPasses([`e2e/notes.e2e.ts:42`, `--headed`], undefined, isSpecFile)).toEqual([
    { server: `dev`, specs: `other`, args: [`/\\/notes\\.e2e\\.ts$/:42`, `--headed`] },
  ])
})

Deno.test("a run that names both kinds gives each pass its own specs and every other argument", () => {
  expect(
    planPasses(
      [`e2e/offline.e2e.ts`, `--repeat-each=2`, `e2e/notes.e2e.ts`, `e2e/sessions.e2e.ts:70`],
      undefined,
      isSpecFile,
    ),
  ).toEqual([
    {
      server: `dev`,
      specs: `other`,
      args: [x(`notes.e2e.ts`), `${x(`sessions.e2e.ts`)}:70`, `--repeat-each=2`],
    },
    { server: `built`, specs: `offline`, args: [x(`offline.e2e.ts`), `--repeat-each=2`] },
  ])
})

Deno.test("E2E_SPA puts every spec asked for on that one server, in the order given", () => {
  expect(planPasses([`e2e/offline.e2e.ts`, `-g`, `x`, `e2e/notes.e2e.ts`], `dev`, isSpecFile))
    .toEqual([{
      server: `dev`,
      specs: `all`,
      args: [x(`offline.e2e.ts`), `-g`, `x`, x(`notes.e2e.ts`)],
    }])
  expect(planPasses([], `built`, isSpecFile)).toEqual([{ server: `built`, specs: `all`, args: [] }])
})

Deno.test("--smoke stands for the specs of the smoke set, on the dev server, with the other arguments", () => {
  const anySpec = (path: string): boolean => path.endsWith(`.e2e.ts`)
  expect(planPasses([`--smoke`, `--repeat-each=2`], undefined, anySpec)).toEqual([
    { server: `dev`, specs: `other`, args: [...SMOKE_SPECS.map(x), `--repeat-each=2`] },
  ])
  expect(planPasses([`--smoke`, `e2e/offline.e2e.ts`], undefined, anySpec)).toEqual([
    { server: `dev`, specs: `other`, args: SMOKE_SPECS.map(x) },
    { server: `built`, specs: `offline`, args: [x(`offline.e2e.ts`)] },
  ])
})

Deno.test("a named spec runs that file only, not a spec whose name ends in its name", () => {
  const copy = `/repo/e2e/results/.local-1`
  const exists = (path: string): boolean =>
    [`e2e/limits.e2e.ts`, `e2e/plan-limits.e2e.ts`].includes(path)
  for (const asked of [`e2e/limits.e2e.ts`, `e2e/limits.e2e.ts:42`]) {
    const [pass] = planPasses([asked], undefined, exists)
    expect(playwrightPicks(pass.args[0], `${copy}/limits.e2e.ts`)).toBe(true)
    expect(playwrightPicks(pass.args[0], `${copy}/plan-limits.e2e.ts`)).toBe(false)
  }
})

Deno.test("a named spec does not run a path that goes on after its name", () => {
  const exists = (path: string): boolean => path === `e2e/limits.e2e.ts`
  const [pass] = planPasses([`e2e/limits.e2e.ts`], undefined, exists)
  const copy = `/repo/e2e/results/.local-1`
  expect(playwrightPicks(pass.args[0], `${copy}/limits.e2e.tsx`)).toBe(false)
  expect(playwrightPicks(pass.args[0], `${copy}/limits.e2e.ts-snapshots/x.png`)).toBe(false)
})

Deno.test("a path that names no existing spec file is passed on as it is, to both passes", () => {
  expect(planPasses([`e2e/missing.e2e.ts`], undefined, isSpecFile)).toEqual([
    { server: `dev`, specs: `other`, args: [`e2e/missing.e2e.ts`] },
    { server: `built`, specs: `offline`, args: [`e2e/missing.e2e.ts`] },
  ])
})

Deno.test("an existing file that is no spec is passed on as it is and starts no pass of its own", () => {
  const exists = (path: string): boolean => path === `e2e/fixtures/app.ts` || isSpecFile(path)
  expect(planPasses([`e2e/fixtures/app.ts`, `e2e/offline.e2e.ts`], undefined, exists)).toEqual([
    { server: `built`, specs: `offline`, args: [x(`offline.e2e.ts`), `e2e/fixtures/app.ts`] },
  ])
})

Deno.test("website specs make one site pass that gets every argument as it is", () => {
  const exists = (path: string): boolean =>
    [`e2e/mpa/site.mpa.ts`, `e2e/mpa/docs.mpa.ts`].includes(path) || isSpecFile(path)
  expect(
    planPasses([`e2e/mpa/site.mpa.ts:42`, `-g`, `home`, `e2e/mpa/docs.mpa.ts`], undefined, exists),
  )
    .toEqual([{
      server: `site`,
      specs: `all`,
      args: [`e2e/mpa/site.mpa.ts:42`, `-g`, `home`, `e2e/mpa/docs.mpa.ts`],
    }])
})

Deno.test("a website path that names no existing spec file starts no site pass", () => {
  expect(planPasses([`e2e/mpa/missing.mpa.ts`], undefined, isSpecFile)).toEqual([
    { server: `dev`, specs: `other`, args: [`e2e/mpa/missing.mpa.ts`] },
    { server: `built`, specs: `offline`, args: [`e2e/mpa/missing.mpa.ts`] },
  ])
})

Deno.test("website specs refuse app specs, --smoke and E2E_SPA in the same call", () => {
  const exists = (path: string): boolean => path === `e2e/mpa/site.mpa.ts` || isSpecFile(path)
  const separate = `website specs (.mpa.ts) and app specs (.e2e.ts) run in separate calls`
  expect(() => planPasses([`e2e/mpa/site.mpa.ts`, `e2e/notes.e2e.ts:3`], undefined, exists))
    .toThrow(separate)
  expect(() => planPasses([`--smoke`, `e2e/mpa/site.mpa.ts`], undefined, exists)).toThrow(separate)
  expect(() => planPasses([`e2e/mpa/site.mpa.ts`], `dev`, exists))
    .toThrow(`E2E_SPA and E2E_COMMAND do not apply to website specs`)
})

Deno.test("the plan is printed as one pass line followed by one line for each argument", () => {
  expect(planLines(planPasses([`-g`, `two words`], undefined, isSpecFile))).toEqual([
    `pass dev other`,
    `arg -g`,
    `arg two words`,
    `pass built offline`,
    `arg -g`,
    `arg two words`,
  ])
})
