import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import type { BranchPull, ClaimActivity, Texted } from "./github.ts"
import { hourlyLibraryUpgrades } from "./library-upgrade.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"

/**
 * Library upgrade bump PRs (`library-upgrade.ts`), on real git in a temporary home with a bare
 * `origin`. GitHub, JSR and `deno` are faked. Needs `--allow-read --allow-write
 * --allow-run=git,timeout` (`infra/scripts/test.ts`).
 */

const LIB = `acme/preact-components`
const UI = `@acme/preact-ui`
const CN = `@acme/preact-cn`
const APP = `acme/shop`
const BRANCH = `chore/library-bump-7`
const HOUR = 60 * 60 * 1000
const IDENTITY = [`user.name=Test`, `user.email=test@example.com`, `commit.gpgsign=false`]
  .flatMap((setting) => [`-c`, setting])

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

const ok = (): RunCommandResult => ({ success: true, code: 0, stdout: ``, stderr: `` })

const recipe = (jsr: string[], apps: string[]) =>
  JSON.stringify({ bump: [`deno`], checks: [], tag: `v{version}`, jsr, apps })

const manifest = (version: string) =>
  JSON.stringify({ imports: { [UI]: `jsr:${UI}@${version}`, [CN]: `jsr:${CN}@${version}` } })

const text = (number: number, title: string, body = ``, labels: string[] = []): Texted => ({
  number,
  title,
  body,
  author: `acme`,
  mergedAt: null,
  closedAt: null,
  mergeCommit: null,
  labels,
})

/** A main checkout of `shop` pinning `LIB` at `initialPin`, with faked GitHub, JSR and `deno`. */
async function rig(
  initialPin: string,
  newest: string,
  apps: string[] = [APP],
  repos: string[] = [LIB, APP],
) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  await Deno.writeTextFile(join(main, `deno.json`), manifest(initialPin))
  await Deno.writeTextFile(join(main, `deno.lock`), `lock:${initialPin}\n`)
  await git(main, `add`, `.`)
  await git(main, `commit`, `-q`, `-m`, `init`)
  await git(main, `push`, `-q`, `origin`, `main`)

  const stop = new AbortController()
  const state = {
    now: Date.parse(`2027-01-01T00:00:00Z`),
    newest,
    apps,
    changelog: ``,
    logs: [] as string[],
    runs: [] as string[],
    pulls: [] as BranchPull[],
    open: [] as Texted[],
    closed: [] as Texted[],
    created: [] as { base: string; head: string; title: string; body: string }[],
    filed: [] as { title: string; labels: readonly string[] }[],
    renamed: [] as { ref: string; title: string }[],
    comments: [] as ClaimActivity[`comments`],
    closing: [] as ClaimActivity[`closing`],
    onInstall: () => {},
  }

  const run: ScratchRun = async (argv, options) => {
    const inner = argv[0] === `timeout` ? argv.slice(3) : argv
    if (inner[0] === `deno`) {
      state.runs.push(inner.join(` `))
      if (!inner.includes(`--frozen`) && options.cwd) {
        const denoJson = await Deno.readTextFile(join(options.cwd, `deno.json`))
        const ver = /@(\d+\.\d+\.\d+)/.exec(denoJson)?.[1] ?? state.newest
        await Deno.writeTextFile(join(options.cwd, `deno.lock`), `lock:${ver}\n`)
        state.onInstall()
      }
      return ok()
    }
    return await runCommand([inner[0], ...IDENTITY, ...inner.slice(1)], options)
  }

  const step = hourlyLibraryUpgrades({
    now: () => state.now,
    paused: () => Promise.resolve(null),
    repos: () => Promise.resolve(repos),
    log: (line) => state.logs.push(line),
    signal: stop.signal,
    fetch: (url) => {
      const name = url.slice(`https://jsr.io/`.length, -`/meta.json`.length)
      if (name === UI || name === CN) {
        return Promise.resolve(
          Response.json({ latest: state.newest, versions: { [state.newest]: {} } }),
        )
      }
      return Promise.resolve(new Response(null, { status: 404 }))
    },
    scratch: {
      home,
      files: runtimeScratchFiles,
      run,
      withoutCi: () => Promise.resolve(false),
    },
    github: {
      mainFile: (repo, path) => {
        if (repo === LIB && path === `.ringmaster/release.json`) {
          return Promise.resolve(recipe([UI, CN], state.apps))
        }
        if (repo === LIB && path === `CHANGELOG.md`) {
          return Promise.resolve(state.changelog || null)
        }
        if (repo === APP && path === `deno.json`) {
          return Promise.resolve(manifest(initialPin))
        }
        return Promise.resolve(null)
      },
      allOpenIssueTexts: () => Promise.resolve(state.open),
      closedIssueTexts: () => Promise.resolve(state.closed),
      issueClosure: () => Promise.resolve({ state: `open`, reason: null, labels: [] }),
      createIssue: (_repo, title, body, labels) => {
        state.filed.push({ title, labels })
        state.open = [...state.open, text(7, title, body, [...labels])]
        return Promise.resolve(`${APP}#7`)
      },
      renameIssue: (ref, title) => {
        state.renamed.push({ ref, title })
        const num = Number(ref.split(`#`)[1])
        state.open = state.open.map((one) => one.number === num ? { ...one, title } : one)
        return Promise.resolve()
      },
      claimActivity: () =>
        Promise.resolve({ pulls: [], closing: state.closing, comments: state.comments }),
      pullsOnBranch: () => Promise.resolve(state.pulls),
      createPull: (_repo, base, head, title, body) => {
        state.created.push({ base, head, title, body })
        state.pulls = [...state.pulls, { number: 42, state: `open`, headRefOid: `a`.repeat(40) }]
        return Promise.resolve(`${APP}#42`)
      },
    },
  })

  const pass = async () => {
    step.start()
    await step.idle()
  }

  return {
    home,
    main,
    bare,
    state,
    pass,
    cleanup: () => Deno.remove(home, { recursive: true }),
    branchManifest: () => git(bare, `show`, `${BRANCH}:deno.json`),
    branchLock: () => git(bare, `show`, `${BRANCH}:deno.lock`),
    branchCount: () => git(bare, `rev-list`, `--count`, `main..${BRANCH}`),
    hasBranch: async () => (await git(bare, `branch`, `--list`, BRANCH)) !== ``,
  }
}

Deno.test(`listed app routine release files p3-medium issue and opens WIP bump PR`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    await r.pass()
    expect(r.state.filed).toEqual([
      {
        title: `Library upgrade: preact-components 19.3.0`,
        labels: [`enhancement`, `p3-medium`, `origin-agent`],
      },
    ])
    expect(r.state.created.length).toBe(1)
    expect(r.state.created[0]).toMatchObject({
      base: `main`,
      head: BRANCH,
      title: `[WIP] chore(deps): bump preact-components to 19.3.0`,
    })
    expect(r.state.created[0].body.startsWith(`<!-- agent -->\nCloses #7\n`)).toBe(true)
    expect(JSON.parse(await r.branchManifest())).toEqual(JSON.parse(manifest(`19.3.0`)))
    expect(await r.branchLock()).toBe(`lock:19.3.0`)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`listed app major release files p1-tooling issue and opens WIP bump PR`, async () => {
  const r = await rig(`18.2.0`, `19.3.0`)
  try {
    await r.pass()
    expect(r.state.filed[0].labels).toEqual([`enhancement`, `p1-tooling`, `origin-agent`])
    expect(r.state.created.length).toBe(1)
    expect(JSON.parse(await r.branchManifest())).toEqual(JSON.parse(manifest(`19.3.0`)))
  } finally {
    await r.cleanup()
  }
})

Deno.test(`second release renames open issue and pushes updated pins to same PR`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    await r.pass()
    const firstCommit = await git(r.bare, `rev-parse`, BRANCH)
    r.state.newest = `19.4.0`
    r.state.now += HOUR
    await r.pass()
    expect(r.state.renamed).toEqual([
      { ref: `${APP}#7`, title: `Library upgrade: preact-components 19.4.0` },
    ])
    expect(r.state.created.length).toBe(1)
    expect(JSON.parse(await r.branchManifest())).toEqual(JSON.parse(manifest(`19.4.0`)))
    expect(await r.branchLock()).toBe(`lock:19.4.0`)
    expect(await git(r.bare, `rev-parse`, BRANCH)).not.toBe(firstCommit)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`repeated pass at same version is a no-op with no second commit or PR`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    await r.pass()
    const commit = await git(r.bare, `rev-parse`, BRANCH)
    const runs = r.state.runs.length
    r.state.now += HOUR
    await r.pass()
    expect(await git(r.bare, `rev-parse`, BRANCH)).toBe(commit)
    expect(r.state.created.length).toBe(1)
    expect(r.state.runs.length).toBe(runs)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`unlisted app never opens a bump branch or PR even on a major release`, async () => {
  const r = await rig(`18.2.0`, `19.3.0`, [])
  try {
    await r.pass()
    expect(r.state.filed.length).toBe(1)
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`in-progress issue does not push to bump branch even on a major release`, async () => {
  const r = await rig(`18.2.0`, `19.3.0`)
  try {
    r.state.open = [text(7, `Library upgrade: preact-components 19.0.0`, ``, [`in-progress`])]
    await r.pass()
    expect(r.state.renamed).toEqual([
      { ref: `${APP}#7`, title: `Library upgrade: preact-components 19.3.0` },
    ])
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
  } finally {
    await r.cleanup()
  }
})

Deno.test(`another open PR by owner closing the issue stops bump push and PR creation`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    r.state.closing = [
      {
        ref: `${APP}#99`,
        head: `fix/manual-upgrade`,
        author: `acme`,
        open: true,
        createdAt: `2026-11-01T00:00:00Z`,
        updatedAt: `2026-11-01T00:00:00Z`,
      },
    ]
    await r.pass()
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
    expect(r.state.logs.some((line) => line.includes(`an open PR closes it`))).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`fresh claim comment stops bump push and PR creation`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    r.state.comments = [
      {
        author: `acme`,
        body: `Working on it in another session.`,
        at: new Date(r.state.now - 10 * 60_000).toISOString(),
      },
    ]
    await r.pass()
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
    expect(r.state.logs.some((line) => line.includes(`another session claimed it`))).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`closed or merged bump PR stops push and PR creation`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    r.state.pulls = [{ number: 12, state: `closed`, headRefOid: `b`.repeat(40) }]
    await r.pass()
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
    expect(r.state.logs.some((line) => line.includes(`closed or merged`))).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`taken check after deno install aborts push without opening a PR`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    r.state.onInstall = () => {
      r.state.open = r.state.open.map((one) => ({ ...one, labels: [`in-progress`] }))
    }
    await r.pass()
    expect(await r.hasBranch()).toBe(false)
    expect(r.state.created).toEqual([])
    expect(r.state.logs.some((line) => line.includes(`nothing pushed`))).toBe(true)
  } finally {
    await r.cleanup()
  }
})

Deno.test(`bump branch with zero commits ahead of main does not call createPull`, async () => {
  const r = await rig(`19.2.0`, `19.3.0`)
  try {
    r.state.open = [text(7, `Library upgrade: preact-components 19.3.0`)]
    // Pre-create branch pointing at main with pins already at 19.3.0 (so no commit is made).
    await git(r.main, `checkout`, `-q`, `-b`, BRANCH)
    await Deno.writeTextFile(join(r.main, `deno.json`), manifest(`19.3.0`))
    await Deno.writeTextFile(join(r.main, `deno.lock`), `lock:19.3.0\n`)
    await git(r.main, `add`, `.`)
    await git(r.main, `commit`, `-q`, `-m`, `already on 19.3.0`)
    await git(r.main, `push`, `-q`, `origin`, `HEAD:main`)
    await git(r.main, `push`, `-q`, `origin`, `HEAD:${BRANCH}`)
    await r.pass()
    expect(await r.branchCount()).toBe(`0`)
    expect(r.state.created).toEqual([])
    expect(r.state.logs.some((line) => line.includes(`no commit ahead of main`))).toBe(true)
  } finally {
    await r.cleanup()
  }
})
