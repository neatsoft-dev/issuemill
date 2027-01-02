import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import { parseRecipe, RECIPE_MAX } from "./recipe.ts"

const REPO = `spy4x/ts-libs`
const VALID = {
  bump: [`deno`, `task`, `bump`, `{version}`],
  checks: [[`deno`, `task`, `check`]],
  tag: `v{version}`,
  jsr: [`@spy4x/platform`],
}
const parse = (value: unknown) => parseRecipe(JSON.stringify(value), REPO)

Deno.test(`a valid recipe parses to itself`, () => {
  expect(parse(VALID)).toEqual(VALID)
  const recipe = { ...VALID, readiness: [`ci`, `{commit}`] }
  expect(parse(recipe)).toEqual(recipe)
  expect(parse({ ...VALID, checks: [], tag: `platform/{version}-x` })).toMatchObject({ checks: [] })
})

Deno.test(`a missing recipe names the repository`, () => {
  expect(parseRecipe(null, REPO)).toBe(`no release recipe in ${REPO}`)
})

Deno.test(`a recipe that is not JSON says so`, () => {
  for (const text of [``, `{`, `bump: x`]) {
    expect(parseRecipe(text, REPO)).toBe(`the release recipe in ${REPO} is not JSON`)
  }
})

Deno.test(`a recipe longer than the cap is refused before it is parsed`, () => {
  const text = JSON.stringify({ ...VALID, tag: `v{version}${`x`.repeat(RECIPE_MAX)}` })
  expect(parseRecipe(text, REPO)).toBe(
    `the release recipe in ${REPO} is longer than ${RECIPE_MAX} characters`,
  )
})

Deno.test(`a recipe the schema refuses is invalid with a summary`, () => {
  const invalid = [
    { ...VALID, extra: true },
    { ...VALID, tag: `v1.0.0` },
    { ...VALID, tag: `-{version}` },
    { ...VALID, bump: [] },
    { ...VALID, bump: `deno task bump` },
    { ...VALID, bump: [``] },
    { ...VALID, checks: [[]] },
    { ...VALID, readiness: [] },
    { ...VALID, readiness: [``] },
    { ...VALID, readiness: `ci` },
    { ...VALID, readiness: null },
    { ...VALID, jsr: [] },
    { ...VALID, jsr: [`platform`] },
    { bump: VALID.bump, checks: VALID.checks, tag: VALID.tag },
    [VALID],
    null,
  ]
  for (const value of invalid) {
    const reason = parse(value)
    expect(typeof reason).toBe(`string`)
    expect(reason).toMatch(new RegExp(`^the release recipe in ${REPO} is invalid: .+`))
    expect((reason as string).length).toBeLessThanOrEqual(
      `the release recipe in ${REPO} is invalid: `.length + 300,
    )
  }
})

Deno.test(`a batch of a positive number of hours and relative ignore paths parses`, () => {
  for (const ignore of [[], [`infra`, `pages`, `deno.lock`, `a b/*:x`, `-x`, `dir/`, `.github`]]) {
    const recipe = { ...VALID, batch: { everyHours: 0.5, ignore } }
    expect(parse(recipe)).toEqual(recipe)
  }
  expect(parse({ ...VALID, batch: { everyHours: 168, ignore: [] } })).toMatchObject({
    tag: VALID.tag,
  })
})

Deno.test(`a bad batch is refused with a reason that names the bad key`, () => {
  const hours = [0, -1, 169, `3`, null]
  const paths = [``, `/abs`, `.`, `..`, `a/../b`, `./a`, `a\nb`, `a\u0000`, 1]
  const bad: [unknown, string][] = [
    ...hours.map((everyHours): [unknown, string] => [{ everyHours, ignore: [] }, `everyHours`]),
    ...paths.map((path): [unknown, string] => [{ everyHours: 3, ignore: [path] }, `ignore`]),
    [{ everyHours: 3 }, `ignore`],
    [{ ignore: [] }, `everyHours`],
    [{ everyHours: 3, ignore: `infra` }, `ignore`],
    [{ everyHours: 3, ignore: [], extra: 1 }, `extra`],
    [null, `batch`],
  ]
  for (const [batch, key] of bad) {
    const reason = parse({ ...VALID, batch })
    expect(reason).toMatch(new RegExp(`is invalid: .*batch.*${key === `batch` ? `` : key}`))
  }
})

Deno.test(`optional apps lists valid owner/repo slugs and refuses bad ones`, () => {
  for (const apps of [[], [`spy4x/seed`, `acme/my-app.1_2`]]) {
    const recipe = { ...VALID, apps }
    expect(parse(recipe)).toEqual(recipe)
  }
  const invalid: unknown[] = [
    `spy4x/seed`,
    null,
    [123],
    [``],
    [`seed`],
    [`a/b/c`],
    [`-acme/seed`],
    [`acme/-seed`],
    [`./seed`],
    [`../seed`],
    [`acme/.`],
    [`acme/..`],
    [`acme/seed\n`],
    [`acme/seed `],
    [`a`.repeat(101) + `/seed`],
    [`acme/` + `a`.repeat(101)],
  ]
  for (const apps of invalid) {
    const reason = parse({ ...VALID, apps })
    expect(typeof reason).toBe(`string`)
    expect(reason).toMatch(/^the release recipe in .+ is invalid: .*apps/)
  }
})
