import { expect } from "@std/expect"
import { exactSpec, planLines, planPasses, SMOKE_SPECS, TIERS } from "./e2e-local-plan.ts"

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

const anySpec = (path: string): boolean => /\.(e2e|mpa)\.ts$/.test(path)
const specFilters = (specs: string[]): string[] => specs.map(x).sort()
/** The spec filters of every pass, sorted, repeats kept. */
const planned = (args: string[]): string[] =>
  planPasses(args, undefined, anySpec).flatMap((pass) =>
    pass.server === `empty` ? [] : pass.args.filter((arg) => arg.startsWith(`/`))
  ).sort()

Deno.test("--tier=issuemill runs exactly its 21 specs, engine-copies on the built SPA", () => {
  const [dev, built, ...rest] = planPasses([`--tier=issuemill`], undefined, anySpec)
  const others = TIERS.issuemill.filter((name) => name !== `engine-copies.e2e.ts`)
  expect(TIERS.issuemill.length).toBe(21)
  expect(rest).toEqual([])
  expect(dev).toEqual({ server: `dev`, specs: `other`, args: others.map(x) })
  expect(built).toEqual({ server: `built`, specs: `offline`, args: [x(`engine-copies.e2e.ts`)] })
})

Deno.test("--tier with several or repeated tiers runs each of their specs once", () => {
  const both = specFilters([...TIERS.issuemill, ...TIERS.core])
  expect(planned([`--tier=issuemill,core`])).toEqual(both)
  expect(planned([`--tier=core,issuemill,core`, `--tier=issuemill`])).toEqual(both)
})

Deno.test("without --tier, --shard is passed on to every pass", () => {
  for (const shard of [[`--shard=2/2`], [`--shard`, `2/2`]]) {
    expect(planPasses(shard, undefined, isSpecFile)).toEqual([
      { server: `dev`, specs: `other`, args: shard },
      { server: `built`, specs: `offline`, args: shard },
    ])
  }
})

Deno.test("--tier with E2E_SPA makes one pass on that server with the tier's specs", () => {
  expect(planPasses([`--tier=issuemill`], `built`, anySpec)).toEqual([
    { server: `built`, specs: `all`, args: TIERS.issuemill.map(x) },
  ])
})

Deno.test("the shards of every tier hold each chosen spec exactly once", () => {
  const picks = [...Object.keys(TIERS), Object.keys(TIERS).join(`,`)]
  for (const pick of picks) {
    const chosen = specFilters(pick.split(`,`).flatMap((tier) => TIERS[tier]))
    for (const n of [1, 2, 3, 7, chosen.length, chosen.length + 5]) {
      const union = Array.from(
        { length: n },
        (_, i) => planned([`--tier=${pick}`, `--shard=${i + 1}/${n}`]),
      ).flat().sort()
      expect({ pick, n, union }).toEqual({ pick, n, union: chosen })
    }
  }
})

Deno.test("--shard as two arguments picks the same specs, and Playwright does not get it", () => {
  const joined = planPasses([`--tier=core`, `--shard=1/2`], undefined, anySpec)
  expect(planPasses([`--shard`, `1/2`, `--tier=core`], undefined, anySpec)).toEqual(joined)
  expect(joined.flatMap((pass) => pass.args).filter((arg) => !arg.startsWith(`/`))).toEqual([])
})

Deno.test("the other arguments of a --tier call go to every pass", () => {
  const passes = planPasses(
    [`--retries=1`, `--tier=issuemill`, `-g`, `x`, `--shard=1/1`],
    undefined,
    anySpec,
  )
  expect(passes.map((pass) => pass.args.slice(-3))).toEqual([
    [`--retries=1`, `-g`, `x`],
    [`--retries=1`, `-g`, `x`],
  ])
})

Deno.test("a shard with specs of one kind makes that pass only", () => {
  const kinds = (args: string[]) =>
    planPasses(args, undefined, anySpec).map((pass) => [pass.specs, pass.args.length])
  // engine-copies, the tier's one offline spec, is the sixth.
  expect(kinds([`--tier=issuemill`, `--shard=6/21`])).toEqual([[`offline`, 1]])
  expect(kinds([`--tier=issuemill`, `--shard=1/21`])).toEqual([[`other`, 1]])
})

Deno.test("a shard with no spec is planned as one empty line, however large the shard count", () => {
  for (const shard of [`22/22`, `${10 ** 12}/${10 ** 12}`]) {
    const passes = planPasses([`--tier=issuemill`, `--shard=${shard}`, `-g`, `x`], `built`, anySpec)
    expect(planLines(passes)).toEqual([`empty ${shard}`])
  }
})

Deno.test("an unknown, empty or bare --tier is an error that names the known tiers", () => {
  const known = `the tiers are ${Object.keys(TIERS).join(`, `)}`
  for (const [arg, name] of [`nope`, `constructor`, `__proto__`].map((t) => [`--tier=${t}`, t])) {
    expect(() => planPasses([arg], undefined, anySpec)).toThrow(`unknown tier "${name}"; ${known}`)
  }
  for (const arg of [`--tier=`, `--tier`, `--tier=core,`]) {
    expect(() => planPasses([arg], undefined, anySpec)).toThrow(known)
  }
})

Deno.test("a malformed or out-of-range shard with --tier is an error", () => {
  for (const shard of [`0/2`, `3/2`, `1/0`, `x`, `1/2/3`, ``]) {
    expect(() => planPasses([`--tier=core`, `--shard=${shard}`], undefined, anySpec))
      .toThrow(`--shard is "${shard}"`)
  }
  expect(() => planPasses([`--tier=core`, `--shard`], undefined, anySpec)).toThrow(`--shard is ""`)
})

Deno.test("--tier refuses a named spec, --smoke and a website spec", () => {
  for (const arg of [`e2e/notes.e2e.ts:3`, `notes.e2e.ts`, `--smoke`, `e2e/mpa/site.mpa.ts`]) {
    expect(() => planPasses([`--tier=core`, arg], undefined, anySpec))
      .toThrow(`--tier takes no spec and no --smoke`)
  }
})
