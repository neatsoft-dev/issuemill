import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { join } from "@std/path"
import { runCommand, type RunCommandResult } from "@spy4x/platform/server/run-command"
import type { BranchPull, ClaimActivity, Texted } from "./github.ts"
import { hourlyLibraryUnlinks } from "./library-unlink.ts"
import { runtimeScratchFiles, type ScratchRun } from "./scratch-tree.ts"

/**
 * The return of a linked app to published libraries (`library-unlink.ts`), on real git in a
 * temporary home with a bare `origin`. GitHub, JSR, `sh` and `deno` are faked. Needs
 * `--allow-read --allow-write --allow-run=git,timeout` (`infra/scripts/test.ts`).
 */

const APP = `acme/shop`
const BRANCH = `chore/library-bump-7`
const HOUR = 60 * 60 * 1000
const [A, B, C] = [`a`, `b`, `c`].map((digit) => digit.repeat(40))
const IDENTITY = [`user.name=Test`, `user.email=test@example.com`, `commit.gpgsign=false`]
  .flatMap((setting) => [`-c`, setting])

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

const result = (success: boolean, stderr = ``): RunCommandResult => ({
  success,
  code: success ? 0 : 1,
  stdout: ``,
  stderr,
})

const recipe = (...jsr: string[]) =>
  JSON.stringify({ bump: [`deno`], checks: [], tag: `v{version}`, jsr })

const text = (number: number, body: string, labels: string[] = []): Texted => ({
  number,
  title: `Return to published library versions`,
  body,
  author: `acme`,
  mergedAt: null,
  closedAt: null,
  mergeCommit: null,
  labels,
})

/** A main checkout of `shop` linked as `linked` says, and a faked GitHub, JSR and app task. */
async function rig(linked: string | null) {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `sync`, `code`) })
  const main = join(home, `sync`, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  await Deno.writeTextFile(join(main, `deno.jsonc`), `{}`)
  await Deno.writeTextFile(join(main, `pins.txt`), `linked\n`)
  const stop = new AbortController()
  const state = {
    now: Date.parse(`2027-01-01T00:00:00Z`),
    logs: [] as string[],
    runs: [] as string[],
    /** The commits each library's newest tag contains. */
    contained: new Set<string>(),
    /** Packages that JSR lacks at the newest version. */
    missing: new Set<string>(),
    pulls: [] as BranchPull[],
    open: [] as Texted[],
    closed: [] as Texted[],
    created: [] as { base: string; head: string; title: string; body: string }[],
    filed: [] as { title: string; labels: readonly string[] }[],
    comments: [] as ClaimActivity[`comments`],
    closing: [] as ClaimActivity[`closing`],
    refuseCreate: false,
    leaveLinked: false,
    unlink: (): RunCommandResult => result(true),
  }
  /** Puts `text` in `linked.txt` on main. */
  const link = async (text: string | null) => {
    if (text !== null) await Deno.writeTextFile(join(main, `linked.txt`), text)
    await git(main, `add`, `.`)
    await git(main, `commit`, `-q`, `-m`, `link`)
    await git(main, `push`, `-q`, `origin`, `main`)
  }
  await link(linked)
  const run: ScratchRun = async (argv, options) => {
    const inner = argv[0] === `timeout` ? argv.slice(3) : argv
    if (inner[0] === `deno` || inner[0] === `bun` || inner[0] === `sh`) {
      state.runs.push(inner.join(` `))
      if (inner[2] !== `unlink`) return result(true)
      const out = state.unlink()
      if (!out.success) return out
      if (state.leaveLinked) return out
      await Deno.remove(join(options.cwd!, `linked.txt`))
      await Deno.writeTextFile(join(options.cwd!, `pins.txt`), inner.slice(3).join(`\n`) + `\n`)
      return out
    }
    return await runCommand([inner[0], ...IDENTITY, ...inner.slice(1)], options)
  }
  const files: Record<string, string> = {
    "acme/ts-libs": recipe(`@acme/one`, `@acme/two`),
    "acme/preact-components": recipe(`@acme/ui`),
  }
  const versions: Record<string, string> = {
    "@acme/one": `1.5.0`,
    "@acme/two": `1.5.0`,
    "@acme/ui": `20.1.0`,
  }
  const step = hourlyLibraryUnlinks({
    now: () => state.now,
    paused: () => Promise.resolve(null),
    repos: () => Promise.resolve([`client-co/site`, APP]),
    log: (line) => state.logs.push(line),
    signal: stop.signal,
    fetch: (url) => {
      const name = url.slice(`https://jsr.io/`.length, -`/meta.json`.length)
      const latest = versions[name]
      const out = state.missing.has(name) ? {} : { [latest]: {} }
      return Promise.resolve(Response.json({ latest, versions: out }))
    },
    scratch: {
      run,
      files: runtimeScratchFiles,
      home,
      withoutCi: () => Promise.resolve(false),
    },
    github: {
      mainFile: async (repo, path) => {
        if (repo === `client-co/site`) throw new Error(`another owner's repository was read`)
        if (repo !== APP) return files[repo] ?? null
        return await git(bare, `show`, `main:${path}`).then((text) => `${text}\n`, () => null)
      },
      tagContains: (repo, tag, commit) =>
        Promise.resolve(
          tag === (repo === `acme/ts-libs` ? `v1.5.0` : `v20.1.0`) && state.contained.has(commit),
        ),
      allOpenIssueTexts: () => Promise.resolve(state.open),
      closedIssueTexts: () => Promise.resolve(state.closed),
      createIssue: (_repo, title, body, labels) => {
        state.filed.push({ title, labels })
        state.open = [text(7, body)]
        return Promise.resolve(`${APP}#7`)
      },
      claimActivity: () =>
        Promise.resolve({ comments: state.comments, pulls: [], closing: state.closing }),
      pullsOnBranch: () => Promise.resolve(state.pulls),
      createPull: (_repo, base, head, title, body) => {
        if (state.refuseCreate) return Promise.reject(new Error(`gh pr create failed`))
        state.created.push({ base, head, title, body })
        state.pulls = [{ number: 12, headRefOid: `0`, state: `open` }]
        return Promise.resolve(`${APP}#12`)
      },
    },
  })
  return {
    main,
    bare,
    state,
    stop,
    step,
    link,
    /** One hourly pass, to its end. */
    async pass() {
      step.start()
      await step.idle()
      state.now += HOUR
    },
    tip: () => git(bare, `rev-parse`, BRANCH).catch(() => null),
    show: (path: string) => git(bare, `show`, `${BRANCH}:${path}`).catch(() => null),
    [Symbol.asyncDispose]: () => Deno.remove(home, { recursive: true }),
  }
}

/** Expects that `r` has neither filed, pushed nor opened anything. */
async function expectNothing(r: Awaited<ReturnType<typeof rig>>) {
  expect(r.state.filed).toEqual([])
  expect(await r.tip()).toBeNull()
  expect(r.state.created).toEqual([])
}

Deno.test(`a release that contains the linked commit gives the app one issue and one pull request, and a second pass no other`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  await r.pass()
  expect(r.state.runs).toEqual([
    `sh infra/scripts/linked.sh fetch`,
    `deno task unlink ts-libs=1.5.0`,
    `deno install --frozen`,
  ])
  expect(await r.show(`linked.txt`)).toBeNull()
  expect(await r.show(`pins.txt`)).toBe(`ts-libs=1.5.0`)
  expect(r.state.filed.map(({ labels }) => labels)).toEqual([
    [`enhancement`, `p1-tooling`, `origin-agent`],
  ])
  const tip = await r.tip()
  await r.pass()
  expect(await r.tip()).toBe(tip)
  expect(r.state.filed).toHaveLength(1)
  expect(r.state.created.map(({ base, head, title }) => [base, head, title])).toEqual([
    [`main`, BRANCH, `[WIP] chore(deps): return to published libraries`],
  ])
  expect(r.state.created[0].body).toMatch(/^<!-- agent -->\nCloses #7\n/)
})

Deno.test(`nothing opens while the linked commit is missing from the newest release`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await r.pass()
  await expectNothing(r)
  expect(r.state.logs).toEqual([
    `library-unlink: ${APP}: stays linked: v1.5.0 of acme/ts-libs does not contain aaaaaaa`,
  ])
})

Deno.test(`nothing opens while a later package of the release is missing on JSR`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.missing.add(`@acme/two`)
  await r.pass()
  await expectNothing(r)
})

Deno.test(`with two linked libraries nothing opens until both are released, then both versions are set`, async () => {
  await using r = await rig(`ts-libs ${A}\npreact-components ${B}\n`)
  r.state.contained.add(A)
  await r.pass()
  await expectNothing(r)
  r.state.contained = new Set([B])
  await r.pass()
  await expectNothing(r)
  r.state.contained.add(A)
  await r.pass()
  expect(await r.show(`pins.txt`)).toBe(`ts-libs=1.5.0\npreact-components=20.1.0`)
  expect(r.state.created).toHaveLength(1)
})

Deno.test(`an app that is not linked gets nothing`, async () => {
  await using r = await rig(null)
  await r.pass()
  await expectNothing(r)
  expect(r.state.logs).toEqual([])
})

for (
  const bad of [
    `ts-libs abc`,
    `../evil ${A}`,
    `ts-libs ${A}\nts-libs ${B}`,
    `--flag ${A}`,
    `ts-libs ${A} extra`,
  ]
) {
  Deno.test(`a malformed linked.txt opens nothing: ${bad.replaceAll(`\n`, ` / `)}`, async () => {
    await using r = await rig(`${bad}\n`)
    for (const commit of [A, B]) r.state.contained.add(commit)
    await r.pass()
    await expectNothing(r)
    expect(r.state.logs[0]).toContain(`linked.txt names no library and full commit`)
  })
}

Deno.test(`merging the pull request never removes a newer link, and the next release updates it`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  await r.pass()
  const first = await r.tip()
  await r.link(`ts-libs ${C}\n`)
  await r.pass()
  expect(await r.tip()).toBe(first)
  await git(r.main, `fetch`, `-q`, `origin`, BRANCH)
  await expect(git(r.main, `merge`, `--no-commit`, `FETCH_HEAD`)).rejects.toThrow()
  expect(await git(r.main, `diff`, `--name-only`, `--diff-filter=U`)).toContain(`linked.txt`)
  await git(r.main, `merge`, `--abort`)

  r.state.contained.add(C)
  await r.pass()
  await git(r.main, `fetch`, `-q`, `origin`, BRANCH)
  await git(r.main, `merge`, `-q`, `--no-edit`, `FETCH_HEAD`)
  expect(await git(r.main, `ls-files`, `linked.txt`)).toBe(``)
  // The old head stays below the new one, so the push was not forced.
  await git(r.bare, `merge-base`, `--is-ancestor`, first!, BRANCH)
  expect(r.state.created).toHaveLength(1)
  expect(r.state.filed).toHaveLength(1)
})

Deno.test(`a branch with someone else's commit is left alone after a new link`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained = new Set([A, C])
  await r.pass()
  await git(r.main, `fetch`, `-q`, `origin`, BRANCH)
  await git(r.main, `checkout`, `-q`, `--detach`, `FETCH_HEAD`)
  await git(r.main, `commit`, `-q`, `--allow-empty`, `-m`, `fix: follow the upgrade note`)
  await git(r.main, `push`, `-q`, `origin`, `HEAD:refs/heads/${BRANCH}`)
  await git(r.main, `checkout`, `-q`, `main`)
  const theirs = await r.tip()
  await r.link(`ts-libs ${C}\n`)
  await r.pass()
  expect(await r.tip()).toBe(theirs)
  expect(r.state.logs.at(-1)).toContain(`not the engine's; left alone`)
})

Deno.test(`a branch pushed without a pull request gets one and no second commit`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.refuseCreate = true
  await r.pass()
  const tip = await r.tip()
  expect(tip).not.toBeNull()
  expect(r.state.logs.at(-1)).toContain(`gh pr create failed`)
  r.state.refuseCreate = false
  await r.pass()
  expect(await r.tip()).toBe(tip)
  expect(r.state.created).toHaveLength(1)
})

Deno.test(`a closed pull request on the branch gets no push and no second one`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.open = [text(7, `<!-- library-unlink x -->`)]
  r.state.pulls = [{ number: 12, headRefOid: `0`, state: `closed` }]
  await r.pass()
  await expectNothing(r)
})

Deno.test(`an issue closed for the same commits is not filed again, and new commits get one`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained = new Set([A, C])
  r.state.closed = [text(5, `<!-- agent -->\n<!-- library-unlink ts-libs@${A} -->\n## In short`)]
  await r.pass()
  await expectNothing(r)
  await r.link(`ts-libs ${C}\n`)
  await r.pass()
  expect(r.state.created).toHaveLength(1)
})

Deno.test(`an issue in progress, freshly claimed or closed by another pull request gets no push`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  const marker = `<!-- library-unlink ts-libs@${A} -->`
  r.state.open = [text(7, marker, [`in-progress`])]
  await r.pass()
  await expectNothing(r)
  r.state.open = [text(7, marker)]
  const at = new Date(r.state.now).toISOString()
  r.state.comments = [{ at, author: `acme`, body: `<!-- agent -->\nWorking on it.` }]
  await r.pass()
  await expectNothing(r)
  r.state.comments = []
  const old = `2026-11-01T00:00:00Z`
  r.state.closing = [
    { ref: `${APP}#9`, open: true, author: `acme`, updatedAt: old, createdAt: old },
  ]
  await r.pass()
  await expectNothing(r)
  // Each hour would otherwise spend minutes on installs for nothing.
  expect(r.state.runs).toEqual([])
  r.state.closing = []
  await r.pass()
  expect(r.state.created).toHaveLength(1)
})

Deno.test(`an issue a lead takes while the app unlinks gets no push`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.unlink = () => {
    r.state.open = [{ ...r.state.open[0], labels: [`in-progress`] }]
    return result(true)
  }
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.created).toEqual([])
})

Deno.test(`a failed unlink pushes nothing, and the next pass tries again`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.unlink = () => result(false, `deno install failed`)
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.logs.at(-1)).toContain(`unlinking failed: deno install failed`)
  r.state.unlink = () => result(true)
  await r.pass()
  expect(r.state.created).toHaveLength(1)
  expect(r.state.filed).toHaveLength(1)
})

Deno.test(`starting returns at once, and no second step runs beside the first`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.unlink = () => {
    r.state.now += HOUR
    r.step.start()
    return result(true)
  }
  r.step.start()
  expect(r.state.filed).toEqual([])
  await r.step.idle()
  expect(r.state.runs.filter((run) => run.includes(`unlink`))).toHaveLength(1)
  expect(r.state.created).toHaveLength(1)
})

Deno.test(`a stop while the app unlinks pushes and opens nothing`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  r.state.contained.add(A)
  r.state.unlink = () => {
    r.stop.abort()
    return result(true)
  }
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.created).toEqual([])
})

Deno.test(`a Bun app unlinks with bun install, bun run unlink and frozen lockfile check`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.remove(join(r.main, `deno.jsonc`))
  await Deno.writeTextFile(join(r.main, `package.json`), `{"name":"shop","workspaces":["apps/*"]}`)
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `bun app`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  await r.pass()
  expect(r.state.runs).toEqual([
    `sh infra/scripts/linked.sh fetch`,
    `bun install --ignore-scripts --frozen-lockfile`,
    `bun run unlink ts-libs=1.5.0`,
    `bun install --lockfile-only --ignore-scripts --frozen-lockfile`,
  ])
  expect(await r.show(`linked.txt`)).toBeNull()
  expect(r.state.created[0].body).toContain(`with \`bun run unlink\``)
})

Deno.test(`a dual Deno and Bun app checks both locks when unlinking`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.writeTextFile(join(r.main, `deno.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `package.json`), `{"name":"shop"}`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `dual app`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  await r.pass()
  expect(r.state.runs).toEqual([
    `sh infra/scripts/linked.sh fetch`,
    `bun install --ignore-scripts --frozen-lockfile`,
    `deno task unlink ts-libs=1.5.0`,
    `deno install --frozen`,
    `bun install --lockfile-only --ignore-scripts --frozen-lockfile`,
  ])
  expect(r.state.created[0].body).toContain(`with \`deno task unlink\``)
})

Deno.test(`a Bun app with an escaping workspace in package.json stops before running bun`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.remove(join(r.main, `deno.jsonc`))
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `package.json`), `{"workspaces":["../outside"]}`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `escape workspace`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.runs).toEqual([])
  expect(r.state.logs.at(-1)).toContain(`"package.json" has a workspace outside the repository`)
})

Deno.test(`a Bun app with an unchanged workspace node_modules symlink stops before running bun`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.remove(join(r.main, `deno.jsonc`))
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `package.json`), `{"workspaces":["packages/*"]}`)
  const blob = join(r.main, `..`, `link`)
  await Deno.writeTextFile(blob, `../../outside`)
  const oid = await git(r.main, `hash-object`, `-w`, blob)
  await git(r.main, `update-index`, `--add`, `--cacheinfo`, `120000,${oid},packages/a/node_modules`)
  await git(r.main, `checkout`, `--`, `packages/a/node_modules`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `workspace node_modules symlink`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.runs).toEqual([])
  expect(r.state.logs.at(-1)).toContain(`"packages/a/node_modules" is no regular file`)
})

Deno.test(`a Bun app with a base-branch symlink at a workspace directory stops before running bun`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.remove(join(r.main, `deno.jsonc`))
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `package.json`), `{"workspaces":["packages/*"]}`)
  const blob = join(r.main, `..`, `ws-link`)
  await Deno.writeTextFile(blob, `../outside`)
  const oid = await git(r.main, `hash-object`, `-w`, blob)
  await git(r.main, `update-index`, `--add`, `--cacheinfo`, `120000,${oid},packages/a`)
  await git(r.main, `checkout`, `--`, `packages/a`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `workspace symlink`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.runs).toEqual([])
  expect(r.state.logs.at(-1)).toContain(`"packages/a" is no regular file`)
})

Deno.test(`bun run unlink that leaves linked.txt stops and pushes nothing`, async () => {
  await using r = await rig(`ts-libs ${A}\n`)
  await Deno.remove(join(r.main, `deno.jsonc`))
  await Deno.writeTextFile(join(r.main, `bun.lock`), `{}`)
  await Deno.writeTextFile(join(r.main, `package.json`), `{"name":"shop"}`)
  await git(r.main, `add`, `-A`)
  await git(r.main, `commit`, `-q`, `-m`, `bun app`)
  await git(r.main, `push`, `-q`, `origin`, `main`)
  r.state.contained.add(A)
  r.state.leaveLinked = true
  await r.pass()
  expect(await r.tip()).toBeNull()
  expect(r.state.logs.at(-1)).toContain(`bun run unlink left linked.txt; nothing pushed`)
})
