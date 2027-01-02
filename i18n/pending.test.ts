import { expect } from "@std/expect"
import { type CatalogProblem, checkCatalogs, stampLocks } from "@spy4x/platform/universal/i18n"
import {
  blockingProblems,
  collectCatalogProblems,
  formatPendingReport,
  parsePendingArgs,
} from "./pending.ts"
import { NAMESPACES, selectStampLanguages } from "./stamp.ts"

const makeProblem = (
  kind: CatalogProblem["kind"],
  language = `de`,
  key = `Nav.home`,
  message = `${language} ${key} (${kind})`,
): CatalogProblem => ({ kind, language, key, message })

Deno.test(`blockingProblems tolerates pending kinds and keeps broken kinds with placeholder hint`, () => {
  const input: CatalogProblem[] = [
    makeProblem(`missing`),
    makeProblem(`stale`),
    makeProblem(`extra`),
    makeProblem(`orphan`),
    makeProblem(`empty`),
    makeProblem(`tag`),
    makeProblem(`plural`),
    makeProblem(`placeholder`, `fr`, `Greeting.hi`, `fr Greeting.hi placeholder mismatch.`),
  ]
  const result = blockingProblems(input)
  expect(result.map((problem) => problem.kind)).toEqual([`empty`, `tag`, `plural`, `placeholder`])
  expect(result[0].message).toBe(`de Nav.home (empty)`)
  expect(result[1].message).toBe(`de Nav.home (tag)`)
  expect(result[2].message).toBe(`de Nav.home (plural)`)
  expect(result[3].message).toBe(
    `fr Greeting.hi placeholder mismatch. If you changed the English placeholders, give the English message a new key instead of editing the existing one.`,
  )
})

Deno.test(`parsePendingArgs accepts no args or --strict and rejects everything else`, () => {
  expect(parsePendingArgs([])).toEqual({ strict: false })
  expect(parsePendingArgs([`--strict`])).toEqual({ strict: true })
  expect(() => parsePendingArgs([`--unknown`])).toThrow(
    `Usage: deno task i18n:pending [--strict] (unexpected argument: --unknown)`,
  )
  expect(() => parsePendingArgs([`de`])).toThrow(
    `Usage: deno task i18n:pending [--strict] (unexpected argument: de)`,
  )
  expect(() => parsePendingArgs([`--strict`, `--strict`])).toThrow(
    `Usage: deno task i18n:pending [--strict] (unexpected argument: --strict)`,
  )
})

Deno.test(`formatPendingReport handles empty output and groups entries by sorted language`, () => {
  expect(formatPendingReport([])).toBe(`No pending translations.`)
  const report = formatPendingReport([
    {
      namespace: `site`,
      problem: makeProblem(`missing`, `fr`, `Hero.title`, `missing Hero.title`),
    },
    { namespace: `app`, problem: makeProblem(`stale`, `de`, `Nav.home`, `stale Nav.home`) },
    { namespace: `admin`, problem: makeProblem(`missing`, `de`, `Users.add`, `missing Users.add`) },
  ])
  expect(report).toBe([
    `de (2):`,
    `  - app: stale Nav.home`,
    `  - admin: missing Users.add`,
    `fr (1):`,
    `  - site: missing Hero.title`,
  ].join(`\n`))
})

Deno.test(`selectStampLanguages returns all when empty, deduplicates subsets, and rejects bad args`, () => {
  const available = [`de`, `es`, `fr`]
  expect(selectStampLanguages([], available)).toEqual([`de`, `es`, `fr`])
  expect(selectStampLanguages([`fr`, `de`, `fr`], available)).toEqual([`fr`, `de`])
  expect(() => selectStampLanguages([`en`], available)).toThrow(/de, es, fr/)
  expect(() => selectStampLanguages([`--all`], available)).toThrow(/de, es, fr/)
  expect(() => selectStampLanguages([`xx`], available)).toThrow(/de, es, fr/)
})

Deno.test(`missing translation passes blockingProblems but is reported by checkCatalogs`, async () => {
  const source = { "Nav.home": `Home`, "Nav.about": `About` }
  const languages = { de: { "Nav.home": `Start` } }
  const locks = await stampLocks(source, languages)
  const problems = await checkCatalogs({ source, languages, locks })
  expect(problems.some((problem) => problem.kind === `missing`)).toBe(true)
  expect(blockingProblems(problems)).toEqual([])
})

Deno.test(`wrong placeholder fails both blockingProblems and checkCatalogs`, async () => {
  const source = { "Greeting.hi": `Hello {name}` }
  const languages = { de: { "Greeting.hi": `Hallo {user}` } }
  const locks = await stampLocks(source, languages)
  const problems = await checkCatalogs({ source, languages, locks })
  expect(problems.some((problem) => problem.kind === `placeholder`)).toBe(true)
  const blocking = blockingProblems(problems)
  expect(blocking.some((problem) => problem.kind === `placeholder`)).toBe(true)
  expect(blocking[0].message).toContain(`give the English message a new key`)
})

Deno.test(`collectCatalogProblems scans flat namespaces for missing, stale and placeholder problems`, async () => {
  const tempDir = await Deno.makeTempDir()
  try {
    for (const namespace of NAMESPACES) {
      const nsDir = `${tempDir}/${namespace}`
      await Deno.mkdir(nsDir)
      if (namespace === `app`) {
        const oldSource = { "Nav.save": `Save`, "Greeting.hi": `Hello {name}` }
        const de = { "Nav.save": `Speichern`, "Greeting.hi": `Hallo {user}` }
        const locks = await stampLocks(oldSource, { de })
        await Deno.writeTextFile(
          `${nsDir}/en.ts`,
          `export default { "Nav.save": "Save changes", "Nav.cancel": "Cancel", "Greeting.hi": "Hello {name}" }\n`,
        )
        await Deno.writeTextFile(
          `${nsDir}/de.ts`,
          `export default { "Nav.save": "Speichern", "Greeting.hi": "Hallo {user}" }\n`,
        )
        await Deno.writeTextFile(`${nsDir}/de.lock`, locks.de)
      } else {
        await Deno.writeTextFile(`${nsDir}/en.ts`, `export default { "Key.a": "A" }\n`)
        await Deno.writeTextFile(`${nsDir}/de.ts`, `export default { "Key.a": "A" }\n`)
        const locks = await stampLocks({ "Key.a": `A` }, { de: { "Key.a": `A` } })
        await Deno.writeTextFile(`${nsDir}/de.lock`, locks.de)
      }
    }
    const entries = await collectCatalogProblems(new URL(`file://${tempDir}/`))
    const appKinds = entries
      .filter((entry) => entry.namespace === `app`)
      .map((entry) => entry.problem.kind)
      .sort()
    expect(appKinds).toEqual([`missing`, `placeholder`, `stale`])
  } finally {
    await Deno.remove(tempDir, { recursive: true })
  }
})
