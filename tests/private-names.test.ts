/// <reference lib="deno.ns" />
/**
 * Keeps the owner's own things out of the code: a private project's name, his home folder, his
 * synced code folder and his GitHub login. Another person installs Issuemill from this repository,
 * so a name like that would be a setting nobody can change, or a leak of what he works on. His
 * values belong in `infra/envs/.env.prod.age` (docs/engine-runs.md, "The installation").
 */

import { expect } from "@std/expect"

/** What must not appear: a private project's name, the owner's folders or his login. */
const PRIVATE =
  /pursekin|financy(?!-extraction-inventory\.md)|homelab(?![\w-]*\.md)|ai-memory|\/home\/spy4x|~\/sync|(?<![@\w/.-])spy4x(?![\w-])/gi

/**
 * Where the login may appear: the shared libraries' package scope and the public repositories
 * that hold the product's own history and Seed's, as links or `owner/repo#n` references.
 */
const PUBLIC_LOGIN =
  /(?<![\w-])spy4x\\?\/(?:seed|template|preact-components|ts-libs|platform|ringmaster|ringmaster-next|ringmaster-prototype)(?![\w-])/gi

/** Files and folders the check skips, each with why it may name the owner. */
export const ALLOWED: readonly { path: RegExp; why: string }[] = [
  {
    path: /^apps\/mpa\//,
    why: `the public website, about its maker, is out of this check's scope`,
  },
  { path: /^i18n\/site\//, why: `the website's translations, out of scope with the website` },
  { path: /^\.seed\//, why: `Seed's sync records name Seed's own paths` },
  { path: /\.age$/, why: `the encrypted env files hold the owner's own values` },
  {
    path: /^(?:LICENSE|LICENSES\/)/,
    why: `the licence and Seed's notice name the copyright holder`,
  },
  { path: /(?:^|\/)CHANGELOG[^/]*$/, why: `a changelog records history as it happened` },
  { path: /^README\.md$/, why: `the README names the copyright holder and links his repositories` },
  {
    path:
      /^docs\/(?:homelab[^/]*|archive\/[^/]+|decisions\/[^/]+|financy-extraction-inventory)\.md$/,
    why:
      `docs about the owner's own install, past decisions and Seed's origin describe them as they are`,
  },
  {
    path:
      /^libs\/server\/db\/(?:migrations\/|schema\.sql$)|^infra\/scripts\/rename-ringmaster\.sql$/,
    why:
      `applied migrations are history; the time zone in engine_local_day waits (#647, "Not done")`,
  },
  {
    path:
      /^libs\/domain\/engine\/(?:project\.ts|\+lib\.test\.ts)$|^libs\/server\/engine-mirror\/read\.ts$|^libs\/server\/engine-queue\/mirror\.ts$|^apps\/api\/routes\/dev\.ts$|^libs\/ui\/engine-run-screen\.tsx$/,
    why: `the SPA's project owner and its ~/sync/code label wait (#647, "Not done")`,
  },
  {
    path:
      /^infra\/scripts\/(?:engine-run|engine-tick|engine-push\.test|engine-dispatch\.test)\.ts$|^libs\/server\/engine-queue\/load-hold\.ts$/,
    why: `the accounts file's default path waits for the clean-install step (#647, "Not done")`,
  },
  {
    path: /^\.github\/workflows\/cla\.yml$/,
    why: `the maintainer signs no CLA for his own pull requests`,
  },
  {
    path: /^infra\/scripts\/heavy\.sh$/,
    why: `falls back to the owner's shared lock script; HEAVY_SH overrides it`,
  },
  { path: /^libs\/server\/blog\/seed-posts\//, why: `published posts quote code as it was` },
  {
    path: /^infra\/systemd\//,
    why: `the owner's units; a clean install's units are a later step (#647, "Not done")`,
  },
  {
    path: /^deno\.jsonc$/,
    why: `the accounts file's read permission waits for the clean-install step (#647, "Not done")`,
  },
  { path: /^tests\/private-names\.test\.ts$/, why: `this check names what it looks for` },
]

/** The tracked files, from git. */
async function tracked(): Promise<string[]> {
  const out = await new Deno.Command(`git`, { args: [`ls-files`, `-z`], stdout: `piped` }).output()
  if (!out.success) throw new Error(`git ls-files failed`)
  return new TextDecoder().decode(out.stdout).split(`\0`).filter(Boolean)
}

/** Each `path:line: match` in `text` that names the owner outside {@link PUBLIC_LOGIN}. */
export function findings(path: string, text: string): string[] {
  return text.split(`\n`).flatMap((line, i) =>
    [...line.replace(PUBLIC_LOGIN, ``).matchAll(PRIVATE)].map((m) => `${path}:${i + 1}: ${m[0]}`)
  )
}

Deno.test(`no tracked file names the owner's projects, folders or login`, async () => {
  const files = (await tracked()).filter((path) => !ALLOWED.some(({ path: p }) => p.test(path)))
  expect(files.length).toBeGreaterThan(100)
  const found: string[] = []
  for (const path of files) {
    const bytes = await Deno.readFile(path).catch(() => null)
    if (bytes === null || bytes.includes(0)) continue
    found.push(...findings(path, new TextDecoder().decode(bytes)))
  }
  expect(found).toEqual([])
})

Deno.test(`the check finds the home folder and the login, and passes a public repository`, () => {
  expect(findings(`a.ts`, `cd ~/sync/code && gh pr list -R spy4x/oko`)).toEqual([
    `a.ts:1: ~/sync`,
    `a.ts:1: spy4x`,
  ])
  expect(findings(`a.ts`, `import "@spy4x/platform"; see spy4x/seed#12`)).toEqual([])
})
