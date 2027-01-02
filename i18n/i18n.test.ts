/**
 * Holds every catalog to its English source (#216): broken translations (empty, malformed
 * placeholders, tags or plurals) and unused English keys fail on pull requests and `main`. Pending
 * translations (`missing`, `stale`, `extra`, `orphan`) are reported by `deno task i18n:pending`
 * and enforced before a release tag publishes (`TRANSLATING.md`).
 */
import { expect } from "@std/expect"
import { checkCatalogs, findUnusedKeys } from "@spy4x/platform/universal/i18n"
import { LANGUAGES } from "@domain/identity"
import { sourceFiles } from "../tests/source-files.ts"
import { blockingProblems } from "./pending.ts"
import { importCatalog, NAMESPACES, readCatalogs } from "./stamp.ts"

const root = new URL(`../`, import.meta.url)

/** Every non-test source file of the apps and the libraries, where a key is named. */
async function sourceTexts(): Promise<string[]> {
  const texts: string[] = []
  for (const folder of [`apps`, `libs`]) {
    for (const path of await sourceFiles(root, folder)) {
      if (!/\.test\.tsx?$/.test(path)) texts.push(await Deno.readTextFile(path))
    }
  }
  // An empty walk would find every key unused, and a wrong root would pass nothing: require both.
  if (texts.length < 100) throw new Error(`The walk of apps and libs found ${texts.length} files.`)
  return texts
}

for (const namespace of NAMESPACES) {
  const dir = new URL(`${namespace}/`, import.meta.url)

  Deno.test(`i18n ${namespace}: every translation has valid placeholders, tags, plurals and text`, async () => {
    const { source, languages } = await readCatalogs(dir)
    const locks: Record<string, string> = {}
    for (const language of Object.keys(languages)) {
      locks[language] = await Deno.readTextFile(new URL(`${language}.lock`, dir)).catch(() => ``)
    }
    const problems = blockingProblems(await checkCatalogs({ source, languages, locks }))
    expect(problems.map((problem) => problem.message)).toEqual([])
  })

  Deno.test(`i18n ${namespace}: ships exactly the languages the apps offer`, async () => {
    const { languages } = await readCatalogs(dir)
    expect([`en`, ...Object.keys(languages)].sort()).toEqual([...LANGUAGES].sort())
  })
}

// A Russian date ends with «г.» ("13 ноября 2026 г."), so a full stop after it shows "г..". The
// mails drop the second stop in code (`oneStop`, libs/server/mail); the screens cannot, so their
// Russian never puts one after a date.
Deno.test(`i18n ru: no screen puts a full stop right after a date`, async () => {
  const doubled: string[] = []
  for (const namespace of NAMESPACES.filter((name) => name !== `mail`)) {
    const { languages } = await readCatalogs(new URL(`${namespace}/`, import.meta.url))
    const catalog = languages.ru
    if (!catalog) throw new Error(`i18n/${namespace} has no ru catalog.`)
    for (const [key, message] of Object.entries(catalog)) {
      const text = typeof message === `string` ? message : Object.values(message).join(`\n`)
      if (/\{(date|day|updated)\}(<\/\w+>)?\./.test(text)) doubled.push(`${namespace}: ${key}`)
    }
  }
  expect(doubled).toEqual([])
})

// German keyboards print Ctrl as "Strg" (TRANSLATING.md), so a German shortcut hint says that.
Deno.test(`i18n de: every Ctrl key is written Strg`, async () => {
  const english: string[] = []
  for (const namespace of NAMESPACES) {
    const { languages } = await readCatalogs(new URL(`${namespace}/`, import.meta.url))
    const catalog = languages.de
    if (!catalog) throw new Error(`i18n/${namespace} has no de catalog.`)
    for (const [key, message] of Object.entries(catalog)) {
      const text = typeof message === `string` ? message : Object.values(message).join(`\n`)
      if (/\bCtrl\b/.test(text)) english.push(`${namespace}: ${key}`)
    }
  }
  expect(english).toEqual([])
})

// French puts a non-breaking space before `: ; ! ?` (TRANSLATING.md), so the mark never wraps onto
// a line of its own.
Deno.test(`i18n fr: every space before : ; ! ? is a non-breaking one`, async () => {
  const breaking: string[] = []
  for (const namespace of NAMESPACES) {
    const { languages } = await readCatalogs(new URL(`${namespace}/`, import.meta.url))
    const catalog = languages.fr
    if (!catalog) throw new Error(`i18n/${namespace} has no fr catalog.`)
    for (const [key, message] of Object.entries(catalog)) {
      const text = typeof message === `string` ? message : Object.values(message).join(`\n`)
      if (/ [:;!?]/.test(text)) breaking.push(`${namespace}: ${key}`)
    }
  }
  expect(breaking).toEqual([])
})

/** A namespace's catalog for every shipped language, English included. */
async function allCatalogs(
  namespace: (typeof NAMESPACES)[number],
): Promise<Record<string, Awaited<ReturnType<typeof readCatalogs>>["source"]>> {
  const dir = new URL(`${namespace}/`, import.meta.url)
  const { source, languages } = await readCatalogs(dir)
  return { en: source, ...languages }
}

// The operator and the person it is about read the same billing state.
Deno.test(`i18n: the admin says a trial in the product's own word`, async () => {
  const app = await allCatalogs(`app`)
  const admin = await allCatalogs(`admin`)
  const differing: string[] = []
  for (const language of LANGUAGES) {
    const word = app[language]?.[`GroupBillingPanel.statusTrial`]
    if (!word) {
      if (language === `en`) {
        throw new Error(`i18n/app/${language}.ts has no GroupBillingPanel.statusTrial.`)
      }
      continue
    }
    for (const key of [`AdminGroup.statusTrialing`, `AdminBilling.trial`]) {
      const value = admin[language]?.[key]
      if (value === undefined && language !== `en`) continue
      if (value !== word) {
        differing.push(`${language}: set ${key} to "${word}" in i18n/admin/${language}.ts`)
      }
    }
  }
  expect(differing).toEqual([])
})

// A dialog that only confirms asks a question. A dialog holding a choice (change role, transfer,
// give a plan) has a plain title and is not listed.
const CONFIRM_TITLES = [
  `AdminUser.blockTitle`,
  `AdminUser.unblockTitle`,
  `AdminUser.endSessionsTitle`,
  `AdminUser.endSessionTitle`,
  `AdminUser.resetTitle`,
  `AdminUser.deleteGuestTitle`,
  `AdminUser.unlinkTelegramTitle`,
  `AdminUser.removePictureTitle`,
  `AdminPersonDigest.turnOffTitle`,
  `AdminGroup.removeTitle`,
  `AdminGroup.removeTitleUnknown`,
  `AdminGroup.revokeTitle`,
  `AdminGroup.removeFileTitle`,
  `AdminGroup.removeFileTitleUnknown`,
]

Deno.test(`i18n admin: every confirm-only dialog's title is a question`, async () => {
  const admin = await allCatalogs(`admin`)
  const marks: Record<string, string> = { ar: `؟`, ja: `？`, "zh-CN": `？` }
  const statements: string[] = []
  for (const language of LANGUAGES) {
    const mark = marks[language] ?? `?`
    for (const key of CONFIRM_TITLES) {
      const title = admin[language]?.[key]
      if (title === undefined && language !== `en`) continue
      if (typeof title !== `string` || !title.endsWith(mark)) {
        statements.push(`${language}: end ${key} with "${mark}" in i18n/admin/${language}.ts`)
      }
    }
  }
  expect(statements).toEqual([])
})

Deno.test(`i18n: invitation Revoke and Cancel have distinct labels (#2719)`, async () => {
  for (const [language, catalog] of Object.entries(await allCatalogs(`app`))) {
    const rawRevoke = catalog[`GroupInvitations.revoke`]
    const rawCancel = catalog[`GroupInvitations.cancel`]
    if ((rawRevoke === undefined || rawCancel === undefined) && language !== `en`) continue
    const revoke = String(rawRevoke).trim()
    const cancel = String(rawCancel).trim()
    expect({ language, revoke }).not.toEqual({ language, revoke: cancel })
  }
})

Deno.test(`i18n: a token row's visible Revoke never reads like Cancel, nor starts mid-sentence`, async () => {
  const { source, languages } = await readCatalogs(new URL(`app/`, import.meta.url))
  const shown = (text: string) => text.replace(/<name>.*<\/name>/, ``).trim()
  for (const [language, catalog] of [[`en`, source], ...Object.entries(languages)] as const) {
    const rawRevoke = catalog[`ApiTokens.revokeNamed`]
    const rawCancel = catalog[`ApiTokens.cancel`]
    if ((rawRevoke === undefined || rawCancel === undefined) && language !== `en`) continue
    const revoke = shown(String(rawRevoke))
    expect({ language, revoke }).not.toEqual({ language, revoke: rawCancel })
    // Japanese ties a name to its verb with a particle, which stays behind when the name is hidden.
    expect({ language, particle: revoke.startsWith(`を`) }).toEqual({ language, particle: false })
  }
})

Deno.test(`i18n: every English key is named somewhere in the code`, async () => {
  const texts = await sourceTexts()
  const unused: string[] = []
  // `errors` is keyed by the API's error codes, which a screen reads at run time.
  for (const namespace of NAMESPACES.filter((name) => name !== `errors`)) {
    const { source } = await readCatalogs(new URL(`${namespace}/`, import.meta.url))
    unused.push(...findUnusedKeys(source, texts).map((key) => `${namespace}: ${key}`))
  }
  expect(unused).toEqual([])
})

Deno.test(`i18n site: avoids the terms TRANSLATING.md rules out`, async () => {
  // ja: no あなた (Voice); zh-CN: an agent is 智能体, never 代理; fr: the apostrophe is ’, never '.
  const forbidden: Record<string, RegExp> = { ja: /あなた/, "zh-CN": /代理/, fr: /'/ }
  const { languages } = await readCatalogs(new URL(`site/`, import.meta.url))
  const found = Object.entries(forbidden).flatMap(([language, pattern]) =>
    Object.entries(languages[language]).filter(([, text]) => pattern.test(JSON.stringify(text)))
      .map(([key]) => `site/${language}.ts ${key} has ${pattern.source}`)
  )
  expect(found).toEqual([])
})

Deno.test(`i18n: a catalog that does not load, or exports no catalog, is named, with the fix`, async () => {
  const module = (code: string) => `data:application/typescript,${encodeURIComponent(code)}`
  expect(
    await importCatalog(module(`export default { "Frame.notes": "Notizen" }`), `i18n/app/de.ts`),
  )
    .toEqual({ "Frame.notes": `Notizen` })
  await expect(
    importCatalog(module(`export default { "Frame.notes": "Notizen" "x": "y" }`), `i18n/app/de.ts`),
  )
    .rejects.toThrow(
      /^i18n\/app\/de\.ts does not load \(.+\)\. Fix the file.+`deno task test` again\.$/s,
    )
  await expect(importCatalog(module(`export const notes = "Notizen"`), `i18n/app/de.ts`))
    .rejects.toThrow(
      /^i18n\/app\/de\.ts exports no catalog\. Start it with `export default \{`.+`deno task test` again\.$/,
    )
})
