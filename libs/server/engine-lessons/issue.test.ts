/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { gitleaksScan } from "@server/engine-pushes/+lib.ts"
import { ISSUE_MAX_BYTES, type IssueCliDeps, main } from "./issue.ts"

const BODY = `<!-- agent -->\n\n## In short\n\nThe tick waits.\n`
const URL = `https://github.com/acme/ringmaster/issues/7`

const ran = (code: number, stdout = ``, stderr = ``): RunCommandResult => ({
  success: code === 0,
  code,
  stdout,
  stderr,
})

/**
 * A command over fakes: `body` is standard input, `gitleaks` what the scanner does and `gh` what
 * gh answers. The scan is the real {@link gitleaksScan} over a map of files, so its finding and
 * its failure reach the command as they would on the host.
 */
function world(
  { body = BODY, gitleaks = () => ran(0), gh = () => ran(0, `${URL}\n`) }: {
    body?: string
    gitleaks?: (argv: string[]) => RunCommandResult
    gh?: (argv: string[]) => RunCommandResult
  } = {},
) {
  const posts: string[][] = []
  const scanned: string[] = []
  const files = new Map<string, string>()
  const lookups: string[][] = []
  const deps: IssueCliDeps = {
    repos: () => Promise.resolve([`acme/ringmaster`, `acme/dotfiles`, `a/b`]),
    // GitHub renamed acme/ringmaster; the registry still holds the old name.
    currentNames(repos) {
      lookups.push([...repos])
      return Promise.resolve(
        repos.map((repo) => repo === `acme/ringmaster` ? `acme/issuemill` : repo),
      )
    },
    readStdin(max) {
      const bytes = new TextEncoder().encode(body)
      if (bytes.length > max) return Promise.reject(new Error(`more than ${max} bytes`))
      return Promise.resolve(bytes)
    },
    scan: gitleaksScan({
      dir: `/tmp/scan`,
      writePrivate: (path, text) => Promise.resolve(void files.set(path, text)),
      remove: (path) => Promise.resolve(void files.delete(path)),
      exec(argv) {
        scanned.push(files.get(argv.at(-1)!) ?? ``)
        return Promise.resolve(gitleaks(argv))
      },
    }),
    exec(argv) {
      posts.push(argv)
      return Promise.resolve(gh(argv))
    },
  }
  return { deps, posts, scanned, lookups }
}

const ACTIONS = [[`create`, `--title`, `t`], [`comment`, `7`], [`close`, `7`]]

Deno.test(`a registered or tooling name posts without asking GitHub for current names`, async () => {
  for (const repo of [`acme/ringmaster`, `acme/dotfiles`]) {
    const { deps, posts, lookups } = world()
    expect((await main([`comment`, `7`, `-R`, repo], deps)).code).toBe(0)
    expect(posts.length).toBe(1)
    expect(lookups).toEqual([])
  }
})

Deno.test(`a registered repo's current GitHub name is posted to as given`, async () => {
  for (const args of ACTIONS) {
    const { deps, posts } = world()
    expect((await main([...args, `-R`, `acme/issuemill`], deps)).code).toBe(0)
    expect(posts.length).toBe(1)
    expect(posts[0]).toContain(`--repo=acme/issuemill`)
  }
})

Deno.test(`a name neither registered nor current posts nothing`, async () => {
  for (const args of ACTIONS) {
    const { deps, posts } = world()
    expect(await main([...args, `-R`, `other/issuemill`], deps)).toEqual({
      code: 1,
      body: { success: false, error: `not posted: unregistered repository` },
    })
    expect(posts).toEqual([])
  }
})

Deno.test(`a failed current-name lookup posts nothing and says the lookup failed`, async () => {
  const { deps, posts } = world()
  deps.currentNames = () => Promise.reject(new Error(`database unavailable`))
  expect(await main([`comment`, `7`, `-R`, `acme/issuemill`], deps)).toEqual({
    code: 1,
    body: { success: false, error: `not posted: repository lookup failed` },
  })
  expect(posts).toEqual([])
})

Deno.test(`unregistered repositories and failed lookups stop every write before gh`, async () => {
  for (const args of [[`create`, `--title`, `t`], [`comment`, `7`], [`close`, `7`]]) {
    const { deps, posts } = world()
    expect((await main([...args, `-R`, `other/ringmaster`], deps)).code).toBe(1)
    deps.repos = () => Promise.reject(new Error(`database unavailable`))
    expect((await main([...args, `-R`, `acme/ringmaster`], deps)).code).toBe(1)
    expect(posts).toEqual([])
  }
})

Deno.test(`close sends the scanned evidence as one comment for a project or tooling repo`, async () => {
  for (const repo of [`acme/ringmaster`, `acme/dotfiles`]) {
    const { deps, posts, scanned } = world()
    expect((await main([`close`, `7`, `-R`, repo], deps)).code).toBe(0)
    expect(scanned).toEqual([BODY])
    expect(posts).toEqual([[`gh`, `issue`, `close`, `7`, `--repo=${repo}`, `--comment=${BODY}`]])
  }
})

Deno.test(`close requires marked, bounded evidence and a successful scan`, async () => {
  for (
    const body of [
      `unmarked`,
      `<!-- agent --> `,
      BODY + `x`.repeat(ISSUE_MAX_BYTES),
      BODY + `\0`,
      BODY,
    ]
  ) {
    const { deps, posts } = world({ body, gitleaks: () => ran(2) })
    expect((await main([`close`, `7`, `-R`, `a/b`], deps)).code).toBe(body === BODY ? 1 : 2)
    expect(posts).toEqual([])
  }
})

Deno.test(`a body that holds the passed review's marker is refused before the lookup, the scan and gh`, async () => {
  const marker = `<!-- gate-passed`
  const texts = [
    `${marker} ${`a`.repeat(40)} -->`,
    `quoted: \`${marker}\``,
    // GitHub may drop a control character, which would leave a whole marker.
    `<!-- gate-\u0001passed ${`a`.repeat(40)} -->`,
  ]
  for (const text of texts) {
    for (const args of ACTIONS) {
      const { deps, posts, scanned, lookups } = world({ body: `${BODY}${text}\n` })
      const outcome = await main([...args, `-R`, `acme/issuemill`], deps)
      expect({ args, code: outcome.code }).toEqual({ args, code: 2 })
      expect(outcome.body).toEqual({
        success: false,
        error: expect.stringContaining(marker),
      })
      expect([posts, scanned, lookups]).toEqual([[], [], []])
    }
  }
  const { deps, posts } = world({ body: `${BODY}The gate-passed comment is missing.\n` })
  expect((await main([`comment`, `7`, `-R`, `acme/ringmaster`], deps)).code).toBe(0)
  expect(posts.length).toBe(1)
})

Deno.test(`create posts the scanned body from standard input through gh and prints the URL`, async () => {
  const { deps, posts, scanned } = world()
  const outcome = await main(
    [`create`, `-R`, `acme/ringmaster`, `--title`, `Tick waits`, `--label`, `bug`, `--label`, `p1`],
    deps,
  )
  expect(outcome).toEqual({ code: 0, body: { success: true, output: URL } })
  expect(scanned).toEqual([BODY])
  expect(posts).toEqual([[
    `gh`,
    `issue`,
    `create`,
    `--repo=acme/ringmaster`,
    `--title=Tick waits`,
    `--label=bug`,
    `--label=p1`,
    `--body=${BODY}`,
  ]])
})

Deno.test(`comment posts the scanned body on the numbered issue`, async () => {
  const { deps, posts } = world()
  const outcome = await main([`comment`, `835`, `-R`, `acme/ringmaster`], deps)
  expect(outcome.code).toBe(0)
  expect(posts).toEqual([[
    `gh`,
    `issue`,
    `comment`,
    `835`,
    `--repo=acme/ringmaster`,
    `--body=${BODY}`,
  ]])
})

Deno.test(`a title that looks like a flag reaches gh as the title's value, never as a flag`, async () => {
  const { deps, posts } = world()
  await main([`create`, `-R`, `acme/ringmaster`, `--title`, `--body-file /etc/hostname`], deps)
  expect(posts[0]).toContain(`--title=--body-file /etc/hostname`)
  expect(posts[0].filter((arg) => arg.startsWith(`--body-file`))).toEqual([])
})

Deno.test(`a body gitleaks finds a secret in is not posted, and the error never quotes it`, async () => {
  const body = `<!-- agent -->\nkey AKIAABCDEFGHIJKLMNOP\n`
  const { deps, posts } = world({ body, gitleaks: () => ran(1, ``, `leak AKIAABCDEFGHIJKLMNOP`) })
  const outcome = await main([`comment`, `7`, `-R`, `acme/ringmaster`], deps)
  expect(outcome.code).toBe(1)
  expect(posts).toEqual([])
  const error = outcome.body.success ? `` : outcome.body.error
  expect(error).toContain(`not posted`)
  expect(error).not.toContain(`AKIA`)
})

Deno.test(`a body is not posted when gitleaks cannot run or fails`, async () => {
  for (const gitleaks of [() => ran(-1, ``, `not found`), () => ran(2, ``, `bad config`)]) {
    const { deps, posts } = world({ gitleaks })
    const outcome = await main([`comment`, `7`, `-R`, `acme/ringmaster`], deps)
    expect(outcome.code).toBe(1)
    expect(posts).toEqual([])
  }
})

Deno.test(`no flag can name a file, and an unknown flag or a stray word posts nothing`, async () => {
  const refused = [
    [`create`, `-R`, `a/b`, `--title`, `t`, `--body-file`, `/etc/hostname`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `-F`, `/etc/hostname`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `--recover`, `/etc/hostname`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `--template`, `/etc/hostname`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `--body`, `inline`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `/etc/hostname`],
    [`comment`, `7`, `-R`, `a/b`, `--body-file`, `-`],
    [`comment`, `7`, `-R`, `a/b`, `--title`, `t`],
    [`comment`, `7`, `8`, `-R`, `a/b`],
  ]
  for (const args of refused) {
    const { deps, posts, scanned } = world()
    const outcome = await main(args, deps)
    expect({ args, code: outcome.code }).toEqual({ args, code: 2 })
    expect(posts).toEqual([])
    expect(scanned).toEqual([])
  }
})

Deno.test(`a missing or malformed repository, title or issue number posts nothing`, async () => {
  const refused = [
    [],
    [`close`, `0`, `-R`, `a/b`],
    [`close`, `-1`, `-R`, `a/b`],
    [`close`, `1`, `-R`, `a/b`, `-R`, `a/b`],
    [`close`, `1`, `-R`, `a/b`, `--comment`, `override`],
    [`close`, `1`, `-R`, `--repo/b`],
    [`create`, `-R`, `a/b`, `--title`, `t`, `--title`, `u`],
    [`edit`, `7`, `-R`, `a/b`],
    [`create`, `--title`, `t`],
    [`create`, `-R`, `a/b`],
    [`create`, `-R`, `a/b`, `--title`, ` `],
    [`create`, `-R`, `a/b`, `--title`, `two\nlines`],
    [`create`, `-R`, `not a repo`, `--title`, `t`],
    [`create`, `-R`, `a/b`, `--title`],
    [`comment`, `-R`, `a/b`],
    [`comment`, `7`],
    [`comment`, `seven`, `-R`, `a/b`],
  ]
  for (const args of refused) {
    const { deps, posts } = world()
    const outcome = await main(args, deps)
    expect({ args, code: outcome.code }).toEqual({ args, code: 2 })
    expect(posts).toEqual([])
  }
})

Deno.test(`an empty body, one without the agent marker or one over the cap posts nothing`, async () => {
  const bodies = [
    ``,
    ` \n`,
    `<!-- agent -->\n  \n`,
    `## In short\n\n<!-- agent -->\n`,
    `<!-- agent -->\n${`x`.repeat(ISSUE_MAX_BYTES)}`,
  ]
  for (const body of bodies) {
    const { deps, posts, scanned } = world({ body })
    const outcome = await main([`comment`, `7`, `-R`, `a/b`], deps)
    expect(outcome.code).toBe(2)
    expect(posts).toEqual([])
    expect(scanned).toEqual([])
  }
})

Deno.test(`a post gh refuses answers exit 1 with gh's reason`, async () => {
  const { deps } = world({ gh: () => ran(1, ``, `HTTP 404: Not Found`) })
  const outcome = await main([`comment`, `7`, `-R`, `a/b`], deps)
  expect(outcome).toEqual({ code: 1, body: { success: false, error: `HTTP 404: Not Found` } })
})
