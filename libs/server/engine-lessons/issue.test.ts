/// <reference lib="deno.ns" />
import "@server/engine-settings/testing.ts"
import { expect } from "@std/expect"
import type { RunCommandResult } from "@spy4x/platform/server/run-command"
import { gitleaksScan } from "@server/engine-pushes/+lib.ts"
import { ISSUE_MAX_BYTES, type IssueCliDeps, type IssueCliOutcome, main } from "./issue.ts"

const ORIGIN =
  `<!-- issue-origin {"v":1,"provider":"anthropic","model":"opus","effort":"high","actor":"issuemill","trigger":"daily","why":"The daily retrospective found a problem."} -->`
const BODY = `<!-- agent -->\n\n## In short\n\nThe tick waits.\n`
const URL = `https://github.com/acme/issuemill/issues/7`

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
  const deps: IssueCliDeps = {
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
  return { deps, posts, scanned }
}

const ACTIONS = [[`create`, `--title`, `t`], [`comment`, `7`], [`close`, `7`]]

const errorOf = ({ body }: IssueCliOutcome) => body.success ? `` : body.error

Deno.test(`create, comment and close write to the owner's issuemill repository`, async () => {
  for (const args of ACTIONS) {
    const { deps, posts } = world()
    expect((await main([...args, `-R`, `acme/issuemill`], deps)).code).toBe(0)
    expect(posts.length).toBe(1)
    expect(posts[0]).toContain(`--repo=acme/issuemill`)
  }
})

Deno.test(`create, comment and close refuse every other repository before the scan and gh`, async () => {
  const others = [
    `acme/Issuemill`, // another letter case
    `ACME/issuemill`,
    `other/issuemill`,
    `acme/ringmaster`, // a tooling repository, and this one's old name
    `acme/dotfiles`,
    `acme/shop`,
  ]
  for (const repo of others) {
    for (const args of ACTIONS) {
      const { deps, posts, scanned } = world()
      const outcome = await main([...args, `-R`, repo], deps)
      expect({ repo, args, code: outcome.code }).toEqual({ repo, args, code: 2 })
      expect(errorOf(outcome)).toContain(`engine:issue writes only to acme/issuemill`)
      expect([posts, scanned]).toEqual([[], []])
    }
  }
})

const ALLOWED = [
  `p1-tooling`,
  `p2-high`,
  `bug`,
  `enhancement`,
  `documentation`,
  `refactoring`,
  `ci`,
  `testing`,
  `security`,
  `effort-low`,
  `effort-medium`,
  `effort-high`,
  `origin-review`,
]

Deno.test(`create takes every label of the list, and none, always adding origin-review once`, async () => {
  for (const given of [[], ALLOWED]) {
    const { deps, posts } = world()
    const flags = given.flatMap((label) => [`--label`, label])
    const args = [`create`, `-R`, `acme/issuemill`, `--title`, `t`, ...flags]
    expect((await main(args, deps)).code).toBe(0)
    const expected = [...new Set([...given, `origin-review`])]
    expect(posts[0].filter((arg) => arg.startsWith(`--label`)))
      .toEqual(expected.map((label) => `--label=${label}`))
  }
})

Deno.test(`one label outside the list refuses the whole create before gh and lists the allowed ones`, async () => {
  for (
    const label of [`p1-critical`, `P1-Critical`, `Bug`, `p4-low`, `in-progress`, `bug,ci`, ``]
  ) {
    const { deps, posts, scanned } = world()
    const args = [`create`, `-R`, `acme/issuemill`, `--title`, `t`]
    const outcome = await main([...args, `--label`, `bug`, `--label`, label], deps)
    expect({ label, code: outcome.code }).toEqual({ label, code: 2 })
    for (const allowed of ALLOWED) expect(errorOf(outcome)).toContain(`"${allowed}"`)
    expect([posts, scanned]).toEqual([[], []])
  }
})

Deno.test(`close sends the scanned evidence as one comment`, async () => {
  const { deps, posts, scanned } = world()
  expect((await main([`close`, `7`, `-R`, `acme/issuemill`], deps)).code).toBe(0)
  expect(scanned).toEqual([BODY])
  expect(posts).toEqual([
    [`gh`, `issue`, `close`, `7`, `--repo=acme/issuemill`, `--comment=${BODY}`],
  ])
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
    expect((await main([`close`, `7`, `-R`, `acme/issuemill`], deps)).code).toBe(
      body === BODY ? 1 : 2,
    )
    expect(posts).toEqual([])
  }
})

Deno.test(`a body that holds the passed review's marker is refused before the scan and gh`, async () => {
  const marker = `<!-- gate-passed`
  const texts = [
    `${marker} ${`a`.repeat(40)} -->`,
    `quoted: \`${marker}\``,
    // GitHub may drop a control character, which would leave a whole marker.
    `<!-- gate-\u0001passed ${`a`.repeat(40)} -->`,
  ]
  for (const text of texts) {
    for (const args of ACTIONS) {
      const { deps, posts, scanned } = world({ body: `${BODY}${text}\n` })
      const outcome = await main([...args, `-R`, `acme/issuemill`], deps)
      expect({ args, code: outcome.code }).toEqual({ args, code: 2 })
      expect(outcome.body).toEqual({
        success: false,
        error: expect.stringContaining(marker),
      })
      expect([posts, scanned]).toEqual([[], []])
    }
  }
  const { deps, posts } = world({ body: `${BODY}The gate-passed comment is missing.\n` })
  expect((await main([`comment`, `7`, `-R`, `acme/issuemill`], deps)).code).toBe(0)
  expect(posts.length).toBe(1)
})

Deno.test(`create posts the title and body it scanned together through gh and prints the URL`, async () => {
  const { deps, posts, scanned } = world()
  const args = [`create`, `-R`, `acme/issuemill`, `--title`, `Tick waits`]
  const outcome = await main([...args, `--label`, `bug`, `--label`, `p1-tooling`], deps)
  expect(outcome).toEqual({ code: 0, body: { success: true, output: URL } })
  const created = BODY.replace(`<!-- agent -->`, `<!-- agent -->\n${ORIGIN}`)
  expect(scanned).toEqual([`Tick waits\n${created}`])
  expect(posts).toEqual([[
    `gh`,
    `issue`,
    `create`,
    `--repo=acme/issuemill`,
    `--title=Tick waits`,
    `--label=bug`,
    `--label=p1-tooling`,
    `--label=origin-review`,
    `--body=${created}`,
  ]])
})

Deno.test(`the retro replaces repeated origins across blank lines and keeps the content`, async () => {
  const content = `\r\n## In short\r\n\r\nThe tick waits.\r\n<!-- evidence -->`
  for (const gap of [`\n`, `\n\n`, `\r\n \t\r\n`]) {
    const body = `<!-- agent -->${gap}<!-- issue-origin {} -->${gap}${ORIGIN}\r\n${content}`
    const { deps, posts } = world({ body })
    await main([`create`, `-R`, `acme/issuemill`, `--title`, `Tick waits`], deps)
    expect(posts[0].at(-1)).toBe(`--body=<!-- agent -->\n${ORIGIN}\n${content}`)
  }
})

Deno.test(`the retro counts the header against the byte limit before scanning`, async () => {
  const { deps, posts, scanned } = world({ body: BODY.padEnd(ISSUE_MAX_BYTES) })
  expect((await main([`create`, `-R`, `acme/issuemill`, `--title`, `Tick`], deps)).code).toBe(2)
  expect([posts, scanned]).toEqual([[], []])
})

Deno.test(`comment posts the scanned body on the numbered issue`, async () => {
  const { deps, posts } = world()
  const outcome = await main([`comment`, `835`, `-R`, `acme/issuemill`], deps)
  expect(outcome.code).toBe(0)
  expect(posts).toEqual([[
    `gh`,
    `issue`,
    `comment`,
    `835`,
    `--repo=acme/issuemill`,
    `--body=${BODY}`,
  ]])
})

Deno.test(`a title that looks like a flag reaches gh as the title's value, never as a flag`, async () => {
  const { deps, posts } = world()
  await main([`create`, `-R`, `acme/issuemill`, `--title`, `--body-file /etc/hostname`], deps)
  expect(posts[0]).toContain(`--title=--body-file /etc/hostname`)
  expect(posts[0].filter((arg) => arg.startsWith(`--body-file`))).toEqual([])
})

const SECRET = `AKIAABCDEFGHIJKLMNOP`

/** Refuses the scanned text as gitleaks would, only when it holds {@link SECRET}. */
function flagging(body: string) {
  const made = world({ body })
  const { scan } = made.deps
  made.deps.scan = async (text) => await scan(text) && !text.includes(SECRET)
  return made
}

Deno.test(`a secret in the title or in the body posts nothing, and the error never quotes it`, async () => {
  const withSecret = `<!-- agent -->\nkey ${SECRET}\n`
  const cases: [string[], string][] = [
    [[`create`, `--title`, `Rotate ${SECRET}`], BODY],
    [[`create`, `--title`, `t`], withSecret],
    [[`comment`, `7`], withSecret],
    [[`close`, `7`], withSecret],
  ]
  for (const [args, body] of cases) {
    const { deps, posts } = flagging(body)
    const outcome = await main([...args, `-R`, `acme/issuemill`], deps)
    expect({ args, code: outcome.code }).toEqual({ args, code: 1 })
    expect(posts).toEqual([])
    expect(errorOf(outcome)).toContain(`not posted: gitleaks found a secret in the title or body`)
    expect(errorOf(outcome)).not.toContain(`AKIA`)
  }
})

Deno.test(`nothing is posted when gitleaks cannot run or fails, or the scan throws`, async () => {
  const worlds = [
    world({ gitleaks: () => ran(-1, ``, `not found`) }),
    world({ gitleaks: () => ran(2, ``, `bad config`) }),
    world(),
  ]
  worlds[2].deps.scan = () => Promise.reject(new Error(`no folder for ${SECRET}`))
  for (const { deps, posts } of worlds) {
    const outcome = await main([`comment`, `7`, `-R`, `acme/issuemill`], deps)
    expect(outcome.code).toBe(1)
    expect(errorOf(outcome)).toContain(`not posted: gitleaks`)
    expect(errorOf(outcome)).not.toContain(SECRET)
    expect(posts).toEqual([])
  }
})

Deno.test(`no flag can name a file, and an unknown flag or a stray word posts nothing`, async () => {
  const refused = [
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--body-file`, `/etc/hostname`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `-F`, `/etc/hostname`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--recover`, `/etc/hostname`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--template`, `/etc/hostname`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--body`, `inline`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `/etc/hostname`],
    [`comment`, `7`, `-R`, `acme/issuemill`, `--body-file`, `-`],
    [`comment`, `7`, `-R`, `acme/issuemill`, `--title`, `t`],
    [`comment`, `7`, `8`, `-R`, `acme/issuemill`],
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
    [`close`, `0`, `-R`, `acme/issuemill`],
    [`close`, `-1`, `-R`, `acme/issuemill`],
    [`close`, `1`, `-R`, `acme/issuemill`, `-R`, `acme/issuemill`],
    [`close`, `1`, `-R`, `acme/issuemill`, `--comment`, `override`],
    [`close`, `1`, `-R`, `--repo/b`],
    [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--title`, `u`],
    [`edit`, `7`, `-R`, `acme/issuemill`],
    [`create`, `--title`, `t`],
    [`create`, `-R`, `acme/issuemill`],
    [`create`, `-R`, `acme/issuemill`, `--title`, ` `],
    [`create`, `-R`, `acme/issuemill`, `--title`, `two\nlines`],
    [`create`, `-R`, `not a repo`, `--title`, `t`],
    [`create`, `-R`, `acme/issuemill`, `--title`],
    [`comment`, `-R`, `acme/issuemill`],
    [`comment`, `7`],
    [`comment`, `seven`, `-R`, `acme/issuemill`],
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
    const outcome = await main([`comment`, `7`, `-R`, `acme/issuemill`], deps)
    expect(outcome.code).toBe(2)
    expect(posts).toEqual([])
    expect(scanned).toEqual([])
  }
})

Deno.test(`a post gh refuses answers exit 1 with gh's reason`, async () => {
  const { deps } = world({ gh: () => ran(1, ``, `HTTP 404: Not Found`) })
  const outcome = await main([`comment`, `7`, `-R`, `acme/issuemill`], deps)
  expect(outcome).toEqual({ code: 1, body: { success: false, error: `HTTP 404: Not Found` } })
})

Deno.test(`create creates origin-review on a label error and drops it if still refused, keeping priority and type`, async () => {
  const calls: string[][] = []
  const { deps } = world({
    gh: (argv) => {
      calls.push(argv)
      if (argv[1] === `label`) return ran(1, ``, `forbidden`)
      if (argv.includes(`--label=origin-review`)) {
        return ran(1, ``, `could not add label: 'origin-review' not found`)
      }
      return ran(0, `${URL}\n`)
    },
  })
  const args = [
    `create`,
    `-R`,
    `acme/issuemill`,
    `--title`,
    `t`,
    `--label`,
    `p1-tooling`,
    `--label`,
    `bug`,
  ]
  expect((await main(args, deps)).code).toBe(0)
  expect(calls.map((c) => c.slice(1, 3).join(` `))).toEqual([
    `issue create`,
    `label create`,
    `issue create`,
    `issue create`,
  ])
  expect(calls[1]).toEqual([
    `gh`,
    `label`,
    `create`,
    `origin-review`,
    `-R`,
    `acme/issuemill`,
    `--color`,
    `BFD4F2`,
    `--description`,
    `Filed by a daily or weekly review`,
  ])
  expect(calls[3].filter((arg) => arg.startsWith(`--label`))).toEqual([
    `--label=p1-tooling`,
    `--label=bug`,
  ])
})

Deno.test(`create fails without retrying on a non-label error`, async () => {
  const { deps, posts } = world({ gh: () => ran(1, ``, `HTTP 500`) })
  const args = [`create`, `-R`, `acme/issuemill`, `--title`, `t`, `--label`, `p1-tooling`]
  expect(await main(args, deps)).toEqual({ code: 1, body: { success: false, error: `HTTP 500` } })
  expect(posts).toHaveLength(1)
})
