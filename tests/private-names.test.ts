/// <reference lib="deno.ns" />
/**
 * Keeps the owner's own things out of the code: a private project's name, his home folder, his
 * synced code folder and his GitHub login. Another person installs Issuemill from this repository,
 * so a name like that would be a setting nobody can change, or a leak of what he works on. His
 * values belong in `infra/envs/.env.prod.age` (docs/engine-runs.md, "The installation").
 */

import { expect } from "@std/expect"

/**
 * What must not appear: a private project's name, the owner's folders (his home, and his synced
 * code folder however a shell, a script or a systemd unit spells home) or his login, alone or in a
 * GitHub address.
 */
const PRIVATE =
  /pursekin|financy(?!-extraction-inventory\.md)|homelab(?![\w-]*\.md)|ai-memory|\/home\/spy4x|(?:~|\$home|\$\{home\}|%h)\/sync|github\.com\/spy4x\/|(?<![@\w/.-])spy4x(?![\w-])/gi

/**
 * Where the login may appear: the shared libraries' package scope and the public repositories
 * that hold the product's own history and Seed's, as links or `owner/repo#n` references.
 */
const PUBLIC_LOGIN =
  /(?<![\w-])spy4x\\?\/(?:seed|template|preact-components|ts-libs|platform|ringmaster|ringmaster-next|ringmaster-prototype|issuemill)(?![\w-])/gi

/** A place the check skips: a file by `path`, or only its lines that match `line`. */
export interface Allowed {
  path: RegExp
  line?: RegExp
  why: string
}

/** What the check skips, each with why it may name the owner. */
export const ALLOWED: readonly Allowed[] = [
  {
    path: /^apps\/mpa\//,
    why: `the public website, about its maker, is out of this check's scope`,
  },
  { path: /^i18n\/site\//, why: `the website's translations, out of scope with the website` },
  { path: /\.age$/, why: `the encrypted env files hold the owner's own values` },
  {
    path:
      /^docs\/(?:homelab[^/]*|archive\/[^/]+|decisions\/[^/]+|financy-extraction-inventory)\.md$/,
    why:
      `docs about the owner's own install, past decisions and Seed's origin describe them as they are`,
  },
  { path: /^libs\/server\/db\/migrations\//, why: `applied migrations are history` },
  {
    path: /^\.github\/workflows\/cla\.yml$/,
    line: /login != 'spy4x'|naming their commits `spy4x`/,
    why: `the maintainer signs no CLA for his own pull requests`,
  },
  {
    path: /^infra\/scripts\/heavy\.sh$/,
    line: /^h=\$\{HEAVY_SH:-\$HOME\/sync\//,
    why: `falls back to the owner's shared lock script; HEAVY_SH overrides it`,
  },
  {
    path: /^deno\.jsonc$/,
    line:
      /\|\| echo \$HOME\/sync\/code\/dotfiles\/tools\/pr-is-mine\.sh\) \.\/infra\/scripts\/engine-experiment\.ts"/,
    why: `engine:experiment may run the owner's pr-is-mine.sh; PR_IS_MINE_SH overrides it`,
  },
  {
    path: /^docs\/products\.md$/,
    line: /github\.com\/spy4x\/ledger\b/,
    why: `Seed's own doc, taken as Seed ships it, names the product it was written from`,
  },
  { path: /^libs\/server\/blog\/seed-posts\//, why: `published posts quote code as it was` },
  { path: /^tests\/private-names\.test\.ts$/, why: `this check names what it looks for` },
]

/** The tracked files, from git. */
async function tracked(): Promise<string[]> {
  const out = await new Deno.Command(`git`, { args: [`ls-files`, `-z`], stdout: `piped` }).output()
  if (!out.success) throw new Error(`git ls-files failed`)
  return new TextDecoder().decode(out.stdout).split(`\0`).filter(Boolean)
}

/**
 * Each `path:line: match` in `text` that names the owner outside {@link PUBLIC_LOGIN}, except on a
 * line an `allowed` entry for `path` skips.
 */
export function findings(path: string, text: string, allowed: readonly Allowed[] = []): string[] {
  const rules = allowed.filter((rule) => rule.path.test(path))
  return text.split(`\n`).flatMap((line, i) =>
    rules.some((rule) => !rule.line || rule.line.test(line))
      ? []
      : [...line.replace(PUBLIC_LOGIN, ``).matchAll(PRIVATE)].map((m) =>
        `${path}:${i + 1}: ${m[0]}`
      )
  )
}

Deno.test(`no tracked file names the owner's projects, folders or login`, async () => {
  const whole = ALLOWED.filter((rule) => !rule.line)
  const files = (await tracked()).filter((path) => !whole.some((rule) => rule.path.test(path)))
  expect(files.length).toBeGreaterThan(100)
  const found: string[] = []
  for (const path of files) {
    const bytes = await Deno.readFile(path).catch(() => null)
    if (bytes === null || bytes.includes(0)) continue
    found.push(...findings(path, new TextDecoder().decode(bytes), ALLOWED))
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

Deno.test(`the check finds the code folder however home is spelled, and a GitHub address`, () => {
  const text = [
    `cd $HOME/sync/code`,
    "`${home}/sync/code`",
    `WorkingDirectory=%h/sync/code`,
    `https://github.com/spy4x/oko/pull/1`,
  ].join(`\n`)
  expect(findings(`a.ts`, text)).toEqual([
    `a.ts:1: $HOME/sync`,
    `a.ts:2: \${home}/sync`,
    `a.ts:3: %h/sync`,
    `a.ts:4: github.com/spy4x/`,
  ])
})

Deno.test(`a line entry skips only its lines, and only in its file`, () => {
  const allowed = [{ path: /^b\.sh$/, line: /^h=/, why: `x` }]
  expect(findings(`b.sh`, `h=$HOME/sync/x\ncd $HOME/sync`, allowed)).toEqual([
    `b.sh:2: $HOME/sync`,
  ])
  expect(findings(`c.sh`, `h=$HOME/sync/x`, allowed)).toEqual([`c.sh:1: $HOME/sync`])
})
