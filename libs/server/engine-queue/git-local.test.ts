import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/install.ts"
import { expect } from "@std/expect"
import { dirname, join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { withLocalGit } from "./git-local.ts"
import type { GitHub } from "./github.ts"
import type { ScratchRun } from "./scratch-tree.ts"

const REPO = `acme/shop`
const IDENTITY = [
  `-c`,
  `user.name=t`,
  `-c`,
  `user.email=t@example.com`,
  `-c`,
  `commit.gpgsign=false`,
]
const WORKFLOWS = `.github/workflows`

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

/** `count` files named `<prefix><i>.ts`. */
const many = (prefix: string, count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}${i}.ts`, `${i}\n`]))

/**
 * An origin with one commit, its clone where the engine looks for `acme/shop`'s main checkout, and
 * the wrapped client over a fake original one that records its calls. Commits made after the clone
 * are missing from the checkout until it fetches them.
 */
async function rig(files: Record<string, string> = { "a.ts": `a\n` }) {
  const home = await Deno.makeTempDir()
  const origin = join(home, `origin`)
  const checkout = join(home, `shop`)
  await Deno.mkdir(origin)
  await git(origin, `init`, `-q`, `-b`, `main`)

  /** A commit on top of `from` in the origin, kept by no branch but its own. */
  let branch = 0
  const commit = async (
    from: string | null,
    write: Record<string, string>,
    rename: [string, string][] = [],
  ) => {
    if (from) await git(origin, `checkout`, `-q`, `-b`, `b${branch++}`, from)
    for (const [from, to] of rename) await git(origin, `mv`, from, to)
    for (const [path, text] of Object.entries(write)) {
      await Deno.mkdir(dirname(join(origin, path)), { recursive: true })
      await Deno.writeTextFile(join(origin, path), text)
    }
    await git(origin, `add`, `-A`)
    await git(origin, `commit`, `-q`, `--allow-empty`, `-m`, `c`)
    return await git(origin, `rev-parse`, `HEAD`)
  }
  const base = await commit(null, files)
  await git(home, `clone`, `-q`, origin, checkout)
  setInstall({ ...TEST_INSTALL, codeRoot: home })

  const state = {
    tip: base,
    gitTimesOut: false,
    diffFails: false,
    /** How every `git fetch` fails, or null to run it. */
    fetchFails: null as { signal?: string; stderr?: string } | null,
    now: 0,
    tipFails: false,
    blobFails: false,
    originalThrows: false,
  }
  const commands: string[][] = []
  const originalCalls: string[] = []
  const logged: string[] = []
  const run: ScratchRun = (argv, options) => {
    commands.push(argv)
    const failed = { success: false, code: 143, stdout: ``, stderr: `` }
    if (argv[0] === `gh`) {
      return Promise.resolve(
        state.tipFails
          ? { ...failed, code: 1, stderr: `HTTP 502\nsecond line` }
          : { success: true, code: 0, stdout: `${state.tip}\n`, stderr: `` },
      )
    }
    if (state.gitTimesOut) return Promise.resolve({ ...failed, signal: `SIGTERM` })
    if (state.diffFails && argv.includes(`diff-tree`)) {
      return Promise.resolve({ ...failed, code: 128, stderr: `fatal: unable to read tree` })
    }
    if (state.fetchFails && argv.includes(`fetch`)) {
      return Promise.resolve({ ...failed, ...state.fetchFails })
    }
    if (state.blobFails && argv.includes(`cat-file`)) {
      return Promise.resolve({ ...failed, code: 128, stderr: `fatal: bad object` })
    }
    return runCommand(argv, options)
  }
  const original = <T>(method: string, answer: T) => (): Promise<T> => {
    originalCalls.push(method)
    if (state.originalThrows) return Promise.reject(new Error(`GitHub is down`))
    return Promise.resolve(answer)
  }
  const github = withLocalGit(
    {
      overlaps: original(`overlaps`, true),
      migrationsGained: original(`migrationsGained`, [`from-github.sql`]),
      workflowsGained: original(`workflowsGained`, [`from-github.yml`]),
    } as Partial<GitHub> as GitHub,
    run,
    (line) => logged.push(line),
    () => state.now,
  )
  const cleanup = async () => {
    setInstall(TEST_INSTALL)
    await Deno.remove(home, { recursive: true })
  }
  return {
    origin,
    checkout,
    base,
    commit,
    state,
    commands,
    originalCalls,
    logged,
    github,
    cleanup,
    fetches: () => commands.filter((argv) => argv.includes(`fetch`)).length,
    /** All three answers for a branch `head` while main's tip is `tip`. */
    async ask(tip: string, head: string) {
      state.tip = tip
      return {
        overlaps: await github.overlaps(REPO, tip, head),
        migrations: await github.migrationsGained(REPO, `main`, head),
        workflows: await github.workflowsGained(REPO, `main`, head),
      }
    },
  }
}

const FALLBACK = {
  overlaps: true,
  migrations: [`from-github.sql`],
  workflows: [`from-github.yml`],
}

Deno.test(`a code file changed on both sides overlaps, a shared Markdown file does not`, async () => {
  const r = await rig({ "a.ts": `a\n`, "README.md": `r\n` })
  try {
    const main = await r.commit(r.base, { "a.ts": `main\n`, "README.md": `main\n` })
    const code = await r.commit(r.base, { "a.ts": `head\n` })
    const docs = await r.commit(r.base, { "README.md": `head\n`, "b.ts": `b\n` })
    expect(await r.github.overlaps(REPO, main, code)).toBe(true)
    expect(await r.github.overlaps(REPO, main, docs)).toBe(false)
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a main that changed nothing since the fork gains and overlaps nothing`, async () => {
  const r = await rig()
  try {
    const head = await r.commit(r.base, {
      "a.ts": `head\n`,
      "migrations/1.sql": `1\n`,
      [`${WORKFLOWS}/a.yml`]: `a\n`,
    })
    expect(await r.ask(r.base, head)).toEqual({ overlaps: false, migrations: [], workflows: [] })
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a file renamed on one side and edited on the other overlaps either way round`, async () => {
  const r = await rig({ "a.ts": `one\ntwo\nthree\n` })
  try {
    const renamed = await r.commit(r.base, {}, [[`a.ts`, `z.ts`]])
    const edited = await r.commit(r.base, { "a.ts": `one\ntwo\nfour\n` })
    expect(await r.github.overlaps(REPO, edited, renamed)).toBe(true)
    expect(await r.github.overlaps(REPO, renamed, edited)).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`more than 300 changed files are all compared`, async () => {
  const r = await rig()
  try {
    const main = await r.commit(r.base, many(`main`, 301))
    const apart = await r.commit(r.base, { "head.ts": `h\n` })
    const shared = await r.commit(r.base, { "main300.ts": `h\n` })
    expect(await r.github.overlaps(REPO, main, apart)).toBe(false)
    expect(await r.github.overlaps(REPO, main, shared)).toBe(true)
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`migrations count only when both sides added one directly in a migrations folder`, async () => {
  const r = await rig({ "db/migrations/1.sql": `1\n` })
  try {
    const added = await r.commit(r.base, {
      "db/migrations/2.sql": `2\n`,
      "db/migrations/old/3.sql": `3\n`,
      "migrations/4.sql": `4\n`,
      "db/5.sql": `5\n`,
    })
    const mine = await r.commit(r.base, { "db/migrations/6.sql": `6\n` })
    const none = await r.commit(r.base, { "b.ts": `b\n` })
    const nested = await r.commit(r.base, { "db/migrations/old/7.sql": `7\n` })
    const edited = await r.commit(r.base, { "db/migrations/1.sql": `edited\n` })
    r.state.tip = added
    const gained = (head: string) => r.github.migrationsGained(REPO, `main`, head)
    expect(await gained(mine)).toEqual([`db/migrations/2.sql`, `migrations/4.sql`])
    expect(await gained(none)).toEqual([])
    expect(await gained(nested)).toEqual([])
    expect(await gained(edited)).toEqual([])
    r.state.tip = none
    expect(await gained(mine)).toEqual([])
    r.state.tip = edited
    expect(await gained(mine)).toEqual([])
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`only the yaml files added directly in the workflows folder are gained`, async () => {
  const r = await rig({ [`${WORKFLOWS}/old.yml`]: `old\n` })
  try {
    const main = await r.commit(r.base, {
      [`${WORKFLOWS}/a.yml`]: `a\n`,
      [`${WORKFLOWS}/b.yaml`]: `b\n`,
      [`${WORKFLOWS}/sub/c.yml`]: `c\n`,
      [`${WORKFLOWS}/notes.txt`]: `n\n`,
      [`x/${WORKFLOWS}/d.yml`]: `d\n`,
    })
    const edited = await r.commit(r.base, { [`${WORKFLOWS}/old.yml`]: `edited\n` })
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    r.state.tip = main
    expect(await r.github.workflowsGained(REPO, `main`, head)).toEqual([
      `${WORKFLOWS}/a.yml`,
      `${WORKFLOWS}/b.yaml`,
    ])
    r.state.tip = edited
    expect(await r.github.workflowsGained(REPO, `main`, head)).toEqual([])
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

const MINE = `db/migrations/t_2027_01_01_000001_mine.sql`
const THEIRS = `db/migrations/t_2027_01_01_000002_theirs.sql`
const APART = `db/migrations/t_2027_01_01_000003_apart.sql`

/** A head that alters table `a`, and a `main` that gained `gained`, both off one commit. */
async function migrated(gained: Record<string, string>) {
  const r = await rig()
  const head = await r.commit(r.base, { [MINE]: `alter table a add b int;\n` })
  r.state.tip = await r.commit(r.base, gained)
  const blobReads = () => r.commands.filter((argv) => argv.includes(`cat-file`))
  return { ...r, blobReads, gained: () => r.github.migrationsGained(REPO, `main`, head) }
}

Deno.test(`local git answers none when the gained migration changes another table`, async () => {
  const r = await migrated({ [APART]: `alter table c add d int;\n` })
  try {
    expect(await r.gained()).toEqual([])
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`local git names only the gained migration that overlaps the head's`, async () => {
  const r = await migrated({
    [APART]: `alter table c add d int;\n`,
    [THEIRS]: `create table e (a_id int references a);\n`,
  })
  try {
    expect(await r.gained()).toEqual([THEIRS])
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`local git lists a counter-named migration without reading a file`, async () => {
  const r = await migrated({ "db/migrations/2.sql": `alter table c add d int;\n` })
  try {
    expect(await r.gained()).toEqual([`db/migrations/2.sql`])
    expect(r.blobReads()).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a failed local migration read falls back to GitHub`, async () => {
  const r = await migrated({ [APART]: `alter table c add d int;\n` })
  try {
    r.state.blobFails = true
    expect(await r.gained()).toEqual(FALLBACK.migrations)
    expect(r.logged[0]).toContain(`git cat-file failed: fatal: bad object`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a tip other than the expected one throws and does not fall back`, async () => {
  const r = await rig()
  try {
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    await expect(r.github.migrationsGained(REPO, `main`, head, head)).rejects.toThrow(
      `main moved during the file comparison`,
    )
    expect(r.originalCalls).toEqual([])
    expect(await r.github.migrationsGained(REPO, `main`, head, r.base)).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`commits the checkout lacks are fetched once, and main's tip comes from GitHub, not from origin/main`, async () => {
  const r = await rig()
  try {
    const main = await r.commit(r.base, {
      "a.ts": `main\n`,
      "migrations/1.sql": `1\n`,
      [`${WORKFLOWS}/a.yml`]: `a\n`,
    })
    const head = await r.commit(r.base, { "a.ts": `head\n`, "migrations/2.sql": `2\n` })
    const refs = await git(r.checkout, `for-each-ref`)
    expect(await r.ask(main, head)).toEqual({
      overlaps: true,
      migrations: [`migrations/1.sql`],
      workflows: [`${WORKFLOWS}/a.yml`],
    })
    expect(r.originalCalls).toEqual([])
    expect(r.commands.filter((argv) => argv.includes(`fetch`))).toEqual([[
      `git`,
      `-C`,
      r.checkout,
      `-c`,
      `core.hooksPath=/dev/null`,
      `--no-replace-objects`,
      `fetch`,
      `--no-write-fetch-head`,
      `--no-tags`,
      `--refmap=`,
      `--no-recurse-submodules`,
      `--no-auto-maintenance`,
      `origin`,
      main,
      head,
    ]])
    expect(await git(r.checkout, `for-each-ref`)).toBe(refs)
    expect(r.commands.filter((argv) => argv[0] === `gh`)[0]).toEqual(
      [`gh`, `api`, `repos/${REPO}/git/ref/heads/main`, `--jq`, `.object.sha`],
    )
  } finally {
    await r.cleanup()
  }
})

Deno.test(`an overlap answer is kept for the same commits, a failed one is not`, async () => {
  const r = await rig()
  try {
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    await git(r.checkout, `fetch`, `-q`, `origin`, head)
    r.state.gitTimesOut = true
    r.state.originalThrows = true
    await expect(r.github.overlaps(REPO, r.base, head)).rejects.toThrow(`GitHub is down`)
    r.state.gitTimesOut = false
    expect(await r.github.overlaps(REPO, r.base, head)).toBe(false)
    const asked = r.commands.length
    expect(await r.github.overlaps(REPO, r.base, head)).toBe(false)
    expect(r.commands.length).toBe(asked)
  } finally {
    await r.cleanup()
  }
})

for (
  const [name, arrange] of [
    [`the fetch fails`, async (r) => {
      await git(r.checkout, `remote`, `set-url`, `origin`, join(r.checkout, `absent`))
      return { head: await r.commit(r.base, { "b.ts": `b\n` }) }
    }],
    [`the host has no checkout`, async (r) => {
      await Deno.rename(r.checkout, `${r.checkout}-gone`)
      return { head: r.base }
    }],
    [`the clone is shallow, though it holds the merge base`, async (r) => {
      const tip = await r.commit(r.base, { "b.ts": `b\n` })
      const head = await r.commit(tip, { "c.ts": `c\n` })
      await Deno.rename(r.checkout, `${r.checkout}-full`)
      await git(r.origin, `clone`, `-q`, `--depth`, `2`, `file://${r.origin}`, r.checkout)
      expect(await git(r.checkout, `merge-base`, tip, head)).toBe(tip)
      return { tip, head }
    }],
    [`the file comparison fails`, async (r) => {
      r.state.diffFails = true
      return {
        tip: await r.commit(r.base, { "b.ts": `b\n` }),
        head: await r.commit(r.base, { "c.ts": `c\n` }),
      }
    }],
    [`the histories are unrelated`, async (r) => {
      await git(r.origin, `checkout`, `-q`, `--orphan`, `alone`)
      return { head: await r.commit(null, { "c.ts": `c\n` }) }
    }],
    [`git times out`, (r) => {
      r.state.gitTimesOut = true
      return Promise.resolve({ head: r.base })
    }],
  ] as [string, (r: Awaited<ReturnType<typeof rig>>) => Promise<{ tip?: string; head: string }>][]
) {
  Deno.test(`the original client answers when ${name}, logged once`, async () => {
    const r = await rig()
    try {
      const { tip = r.base, head } = await arrange(r)
      expect(await r.ask(tip, head)).toEqual(FALLBACK)
      expect(r.originalCalls).toEqual([`overlaps`, `migrationsGained`, `workflowsGained`])
      expect(r.logged.length).toBe(1)
      expect(r.logged[0]).toContain(`${REPO}: merge checks ask GitHub`)
      expect(r.logged[0]).not.toContain(`\n`)
    } finally {
      await r.cleanup()
    }
  })
}

Deno.test(`a failed tip read falls back and logs only the first line of stderr`, async () => {
  const r = await rig()
  try {
    r.state.tipFails = true
    expect(await r.github.migrationsGained(REPO, `main`, r.base)).toEqual(FALLBACK.migrations)
    expect(await r.github.workflowsGained(REPO, `main`, r.base)).toEqual(FALLBACK.workflows)
    expect(r.logged.length).toBe(1)
    expect(r.logged[0]).toContain(`HTTP 502`)
    expect(r.logged[0]).not.toContain(`second line`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`the fallback line drops control characters and has a length limit`, async () => {
  const r = await rig()
  try {
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    r.state.fetchFails = { stderr: `remote:\x1b[31mno\rentry\x07${`x`.repeat(5_000)}` }
    expect(await r.github.overlaps(REPO, r.base, head)).toBe(true)
    expect(r.logged.length).toBe(1)
    expect(r.logged[0]).toContain(`git fetch failed: remote: [31mno entry xxx`)
    expect(r.logged[0]).not.toMatch(/\p{Cc}/u)
    expect(r.logged[0].length).toBe(500)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a fetch that timed out is not tried again in that repository for five minutes`, async () => {
  const r = await rig()
  try {
    const other = `acme/other`
    await git(r.origin, `clone`, `-q`, r.origin, join(dirname(r.checkout), `other`))
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    const later = await r.commit(r.base, { "c.ts": `c\n` })
    r.state.fetchFails = { signal: `SIGTERM` }
    expect(await r.ask(r.base, head)).toEqual(FALLBACK)
    expect(r.fetches()).toBe(1)
    expect(r.logged).toEqual([
      `${REPO}: merge checks ask GitHub, local git cannot answer: git fetch failed: timed out`,
    ])

    r.state.fetchFails = null
    r.state.now = 5 * 60_000 - 1
    expect(await r.github.overlaps(REPO, r.base, later)).toBe(true)
    expect(r.fetches()).toBe(1)
    // Commits the checkout has need no fetch, and another repository has its own remote.
    expect(await r.github.overlaps(REPO, r.base, r.base)).toBe(false)
    expect(await r.github.overlaps(other, r.base, later)).toBe(false)
    expect(r.fetches()).toBe(2)

    r.state.now = 5 * 60_000
    expect(await r.github.migrationsGained(REPO, `main`, later)).toEqual([])
    expect(r.fetches()).toBe(3)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`a fetch that fails without a timeout is tried again by the next check`, async () => {
  const r = await rig()
  try {
    const head = await r.commit(r.base, { "b.ts": `b\n` })
    r.state.fetchFails = { stderr: `fatal: no route` }
    expect(await r.ask(r.base, head)).toEqual(FALLBACK)
    expect(r.fetches()).toBe(3)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`the original client's error stands after a fallback`, async () => {
  const r = await rig()
  try {
    r.state.gitTimesOut = true
    r.state.originalThrows = true
    await expect(r.github.overlaps(REPO, r.base, r.base)).rejects.toThrow(`GitHub is down`)
    await expect(r.github.migrationsGained(REPO, `main`, r.base)).rejects.toThrow(`GitHub is down`)
    await expect(r.github.workflowsGained(REPO, `main`, r.base)).rejects.toThrow(`GitHub is down`)
    expect(r.logged[0]).toContain(`git rev-parse failed: timed out`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`malformed input throws before any command and without a fallback`, async () => {
  const r = await rig()
  try {
    const { github, base } = r
    for (const repo of [`acme`, `acme/..`, `acme/shop/x`]) {
      await expect(github.overlaps(repo, base, base)).rejects.toThrow(`is no owner/repo#n`)
      await expect(github.migrationsGained(repo, `main`, base)).rejects.toThrow(`owner/repo#n`)
      await expect(github.workflowsGained(repo, `main`, base)).rejects.toThrow(`owner/repo#n`)
    }
    for (const sha of [`main`, base.slice(1), `${base}^`]) {
      await expect(github.overlaps(REPO, sha, base)).rejects.toThrow(`expected commit shas`)
      await expect(github.overlaps(REPO, base, sha)).rejects.toThrow(`expected commit shas`)
      await expect(github.migrationsGained(REPO, `main`, sha)).rejects.toThrow(`no commit sha`)
      await expect(github.workflowsGained(REPO, `main`, sha)).rejects.toThrow(`no commit sha`)
    }
    for (const branch of [`-x`, `a..b`, `a#b`, `a?b`]) {
      await expect(github.migrationsGained(REPO, branch, base)).rejects.toThrow(`no branch name`)
      await expect(github.workflowsGained(REPO, branch, base)).rejects.toThrow(`no branch name`)
    }
    expect(r.commands).toEqual([])
    expect(r.originalCalls).toEqual([])
  } finally {
    await r.cleanup()
  }
})
