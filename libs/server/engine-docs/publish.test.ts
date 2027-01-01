import { TEST_INSTALL } from "@server/engine-settings/testing.ts"
import { codeProject, setInstall } from "@server/engine-settings/+lib.ts"
import { expect } from "@std/expect"
import { guideProblems } from "../../../infra/scripts/early-guards.ts"
import { dirname, join } from "@std/path"
import { runCommand } from "@spy4x/platform/server/run-command"
import { runtimeScratchFiles, type ScratchRun } from "@server/engine-queue/scratch-tree.ts"
import { copyDir, docsGit, docsRepo, hasOwnOrigin, type OpenDocs } from "./publish.ts"

/**
 * The copy and the push of a docs run (`publish.ts`), on real git in a temporary home with a bare
 * `origin`. `deno` is faked. Needs `--allow-read --allow-write --allow-run=git,timeout`
 * (`infra/scripts/test.ts`).
 */

const REPO = `acme/shop`
const IDENTITY = [
  ...[`-c`, `user.name=Test`, `-c`, `user.email=test@example.com`],
  ...[`-c`, `commit.gpgsign=false`],
]

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await runCommand([`git`, `-C`, dir, ...IDENTITY, ...args])
  if (!out.success) throw new Error(`git ${args.join(` `)}: ${out.stderr}`)
  return out.stdout.trim()
}

type Files = Record<string, string | null>

/** A checkout of `shop` whose `main` holds a guide and a module, and a bare `origin`. */
async function withRig(
  test: (made: Awaited<ReturnType<typeof rig>>) => Promise<void>,
): Promise<void> {
  const made = await rig()
  try {
    await test(made)
  } finally {
    await Deno.remove(made.home, { recursive: true })
  }
}

async function rig() {
  const home = await Deno.makeTempDir()
  setInstall({ ...TEST_INSTALL, codeRoot: join(home, `code`) })
  const main = join(home, `code`, `shop`)
  const bare = join(home, `origin.git`)
  await Deno.mkdir(main, { recursive: true })
  await git(home, `init`, `-q`, `--bare`, `-b`, `main`, bare)
  await git(main, `init`, `-q`, `-b`, `main`)
  await git(main, `remote`, `add`, `origin`, bare)
  /** Writes `files` in `dir`; null deletes. */
  const write = async (dir: string, files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(dir, path)
      await Deno.mkdir(dirname(file), { recursive: true })
      if (text === null) await Deno.remove(file)
      else await Deno.writeTextFile(file, text)
    }
  }
  const onMain = async (files: Files) => {
    await write(main, files)
    await git(main, `add`, `-A`)
    await git(main, `commit`, `-q`, `-m`, `change`)
    await git(main, `push`, `-q`, `origin`, `main`)
    return await git(main, `rev-parse`, `HEAD`)
  }
  const first = await onMain({
    "docs/guide.md": `# Guide\n\nThe the shop opens at nine.\n`,
    "src/shop.ts": `// Opens the the shop.\nexport const open = 9\n`,
  })
  const own = `git@github.com:acme/shop.git`
  const origin = { fetch: own, push: own, readable: true, pushInTree: null as string | null }
  const run: ScratchRun = (argv, options) => {
    if (argv.includes(`ls-tree`) && !guardReadable) {
      return Promise.resolve({ success: false, code: 2, stdout: ``, stderr: `read failed` })
    }
    if (argv.includes(`push`) && !argv.includes(`get-url`) && hook) {
      return git(argv[argv.indexOf(`-C`) + 1], `show`, `HEAD:docs/guide.md`).then((text) => {
        const errors = guideProblems(`docs/guide.md`, text)
        if (errors.length) throw new Error(`push refused: ${errors[0]}`)
        return runCommand(argv, options)
      })
    }
    if (argv.includes(`grep`) && !readable) {
      return Promise.resolve({ success: false, code: 2, stdout: ``, stderr: `read failed` })
    }
    if (argv.includes(`deno`)) {
      return Promise.resolve({ success: true, code: 0, stdout: ``, stderr: `` })
    }
    if (argv.includes(`get-url`)) {
      const inTree = argv[2] !== main
      const push = inTree ? origin.pushInTree ?? origin.push : origin.push
      const stdout = `${argv.includes(`--push`) ? push : origin.fetch}\n`
      return Promise.resolve({ success: origin.readable, code: 0, stdout, stderr: `` })
    }
    if (argv[0] !== `git`) return runCommand(argv, options)
    return runCommand([argv[0], ...IDENTITY, ...argv.slice(1)], options)
  }
  let readable = true
  let hook = false
  let guardReadable = true
  let clean = true
  const scanned: string[] = []
  const docs = docsGit(
    { run, files: runtimeScratchFiles, home },
    (patch) => (scanned.push(patch), Promise.resolve(clean)),
    guideProblems,
  )
  return {
    home,
    first,
    onMain,
    refuseGuard: () => void (guardReadable = false),
    async guard() {
      await onMain({
        ".githooks/pre-push": `deno run infra/scripts/early-guards.ts || exit 1\n`,
        "infra/scripts/early-guards.ts":
          `// wrap prose at 100 columns.\nproblems.push(...guideProblems(path, text))\n`,
      })
      hook = true
    },
    docs,
    scanned,
    origin,
    refuseScan: () => void (clean = false),
    refuseGrep: () => void (readable = false),
    async addCode(branch: string) {
      await git(main, `fetch`, `-q`, `origin`, branch)
      await git(main, `checkout`, `-q`, `--detach`, `FETCH_HEAD`)
      await write(main, { "src/shop.ts": `export const open = 0\n` })
      await git(main, `commit`, `-q`, `-a`, `-m`, `code`)
      await git(main, `push`, `-q`, `origin`, `HEAD:${branch}`)
      return await git(main, `rev-parse`, `HEAD`)
    },
    /** Copies for run `id`, edits the copy, and publishes. */
    async night(id: string, edits: Files, open: OpenDocs | null = null) {
      const copy = await docs.copy(id, REPO, open, `material`)
      await write(copy.dir, edits)
      return await docs.publish(id, REPO, copy.tree, open)
    },
    edit: (id: string, edits: Files) => write(copyDir(id, REPO), edits),
    /** `path` on origin's `branch`. */
    at: (branch: string, path: string) => git(bare, `show`, `${branch}:${path}`),
    branches: async () =>
      (await git(bare, `branch`, `--format=%(refname:short)`)).split(`\n`).filter(Boolean),
    /** The files a pull request of `branch` would change. */
    changed: async (branch: string) =>
      (await git(bare, `diff`, `--name-only`, `main...${branch}`)).split(`\n`).filter(Boolean),
    refs: () => git(main, `for-each-ref`, `--format=%(refname)`, `refs/ringmaster-next`),
  }
}

const GUIDE = `# Guide\n\nThe shop opens at nine.\n`

const prose = `${`word `.repeat(16)}[our guide](shop.md).`

Deno.test(`the guide hook accepts 101 columns of prose wrapped before push and review`, async () => {
  await withRig(async ({ guard, night, at, docs, scanned }) => {
    await guard()
    expect(prose.length).toBe(101)
    const result = await night(`n1`, { "docs/guide.md": `${GUIDE}\n${prose}\n` })
    const expected = `${GUIDE}\n${prose.replace(` [`, `\n[`)}`
    expect(await at(result.branch, `docs/guide.md`)).toBe(expected)
    const review = await docs.copyForReview(`r1`, REPO, {
      branch: result.branch,
      head: result.head!,
    })
    expect(await Deno.readTextFile(join(review.dir, `docs/guide.md`))).toBe(expected + `\n`)
    expect(scanned[0]).toContain(`\n+[our guide](shop.md).`)
    expect(scanned[1]).toBe(scanned[0])
  })
})

Deno.test(`guide wrapping preserves inline code, initial links, numbers and hard breaks`, async () => {
  await withRig(async ({ guard, night, at }) => {
    await guard()
    const lines = [
      `[read this](shop.md) ${prose}`,
      `2026 ${prose}`,
      `${`word `.repeat(19)}\`two words\`  `,
    ]
    const text = `${lines.join(`\n\n`)}\nNext line.`
    const { branch } = await night(`n1`, { "docs/guide.md": text })
    const result = await at(branch, `docs/guide.md`)
    expect(result.replaceAll(/(?<!\n| {2})\n(?!\n)/g, ` `)).toBe(text)
    expect(result).toContain(`\n\`two words\`  \nNext line.`)
  })
})

Deno.test(`a guide hook leaves short lines, tables, fences, URLs and root Markdown alone`, async () => {
  await withRig(async ({ guard, night, at, onMain }) => {
    const fence = `~~~\n${prose}\n~~~\n`
    await onMain({ "docs/guide.md": fence + `\nOriginal\n`, "README.md": GUIDE })
    await guard()
    const text = `${fence}\n${prose.slice(1)}\n\n| ${prose} |\n\nhttps://github.com/${
      `a`.repeat(110)
    }`
    const { branch } = await night(`n1`, { "docs/guide.md": text, "README.md": prose })
    expect(await at(branch, `docs/guide.md`)).toBe(text)
    expect(await at(branch, `README.md`)).toBe(prose)
  })
})

Deno.test(`a repository without the guide hook keeps long prose unchanged`, async () => {
  await withRig(async ({ night, at }) => {
    const { branch } = await night(`n1`, { "docs/guide.md": prose })
    expect(await at(branch, `docs/guide.md`)).toBe(prose)
  })
})

Deno.test(`an unreadable guide policy prevents publication`, async () => {
  await withRig(async ({ docs, edit, guard, branches, refuseGuard }) => {
    refuseGuard()
    await guard()
    const { tree } = await docs.copy(`n1`, REPO, null, `material`)
    await edit(`n1`, { "docs/guide.md": GUIDE })
    await expect(docs.publish(`n1`, REPO, tree, null)).rejects.toThrow(`reading the guide check`)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`unsafe guide edits stop with their location before approval withdrawal`, async () => {
  await withRig(async ({ guard, docs, edit, branches }) => {
    await guard()
    const { tree } = await docs.copy(`n1`, REPO, null, `material`)
    for (
      const line of [
        `# ${prose}`,
        `- ${prose}`,
        `${`a`.repeat(101)} end`,
        `${`a`.repeat(99)} # Title`,
        `word `.repeat(27000),
      ]
    ) {
      await edit(`n1`, { "docs/guide.md": `${GUIDE}\n${line}\n` })
      const publish = docs.publish(`n1`, REPO, tree, null, () => {
        throw new Error(`approval withdrawn`)
      })
      await expect(publish).rejects.toThrow(`docs/guide.md:5: wrap prose at 100 columns`)
    }
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`the final guide check covers earlier edits on an open branch after main adds the hook`, async () => {
  await withRig(async ({ guard, night }) => {
    const { branch, head } = await night(`n1`, { "docs/guide.md": prose })
    await guard()
    await expect(night(`n2`, {}, { branch, head: head! })).rejects.toThrow(
      `not pushed: docs/guide.md:1`,
    )
  })
})

Deno.test(`a run's copy is the plain files of main and the material, with no git in it`, async () => {
  await withRig(async ({ docs, first }) => {
    const copy = await docs.copy(`n1`, REPO, null, `read this`)
    expect(copy).toEqual({ dir: copyDir(`n1`, REPO), tree: first })
    const names = (await runtimeScratchFiles.readDir(copy.dir)).map(({ name }) => name).sort()
    expect(names).toEqual([`.docs-run`, `docs`, `src`])
    expect(await Deno.readTextFile(join(copy.dir, `.docs-run/material.md`))).toBe(`read this`)
    await docs.drop(`n1`, copy.dir)
    expect(await runtimeScratchFiles.readDir(copy.dir)).toEqual([])
  })
})

Deno.test(`only a run's own copy is ever removed`, async () => {
  await withRig(async ({ docs, home }) => {
    const { dir } = await docs.copy(`n1`, REPO, null, `read this`)
    const kept = async (id: string, path: string) => {
      await expect(docs.drop(id, path)).rejects.toThrow(`of run ${id}`)
      expect((await Deno.stat(path)).isDirectory).toBe(true)
    }
    await kept(`n2`, dir)
    const outside = join(home, `docs-nightly`, `n1`)
    await Deno.mkdir(outside, { recursive: true })
    await kept(`n1`, outside)
    await Deno.symlink(home, join(home, `code`, `worktrees`, `linked`))
    await kept(`n1`, join(home, `code`, `worktrees`, `linked`, `docs-nightly`, `n1`))
    await kept(`n1`, `${dir}/../n1`)
    const worktrees = join(home, `code`, `worktrees`)
    await Deno.rename(worktrees, join(home, `elsewhere`))
    await Deno.symlink(join(home, `elsewhere`), worktrees)
    await kept(`n1`, dir)
  })
})

Deno.test(`corrected documentation and comments are pushed to a branch of the run's own`, async () => {
  await withRig(async ({ night, at, changed, refs }) => {
    const done = await night(`n1`, {
      "docs/guide.md": GUIDE,
      "src/shop.ts": `// Opens the shop.\nexport const open = 9\n`,
    })
    expect(done).toEqual({
      head: expect.stringMatching(/^[0-9a-f]{40}$/),
      branch: `docs/nightly-n1`,
      files: [`docs/guide.md`, `src/shop.ts`],
      leftOut: [],
    })
    expect(await at(`docs/nightly-n1`, `docs/guide.md`)).toBe(GUIDE.trim())
    expect(await changed(`docs/nightly-n1`)).toEqual([`docs/guide.md`, `src/shop.ts`])
    expect(await refs()).toBe(``)
  })
})

Deno.test(`a file whose code changed, a new file and a deleted one are left out and named`, async () => {
  await withRig(async ({ night, changed }) => {
    const done = await night(`n1`, {
      "docs/guide.md": GUIDE,
      "src/shop.ts": `// Opens the shop.\nexport const open = 10\n`,
      "docs/new.md": `# New\n`,
    })
    expect(done.files).toEqual([`docs/guide.md`])
    expect(done.leftOut).toEqual([expect.stringMatching(/^src\/shop\.ts /)])
    expect(await changed(`docs/nightly-n1`)).toEqual([`docs/guide.md`])
  })
  await withRig(async ({ night, branches }) => {
    const done = await night(`n1`, { "docs/guide.md": null })
    expect(done).toMatchObject({ head: null, files: [] })
    expect(done.leftOut).toEqual([`docs/guide.md is added, deleted or changed in kind`])
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`a run that corrected nothing pushes nothing`, async () => {
  await withRig(async ({ night, branches }) => {
    expect(await night(`n1`, {})).toMatchObject({ head: null, files: [], leftOut: [] })
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`changes the secret scan refuses are not pushed`, async () => {
  await withRig(async ({ night, refuseScan, branches }) => {
    refuseScan()
    await expect(night(`n1`, { "docs/guide.md": GUIDE })).rejects.toThrow(/secret scan/)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`the open pull request is corrected on its own branch, with main merged in`, async () => {
  await withRig(async ({ night, onMain, at, branches, changed }) => {
    const { head, branch } = await night(`n1`, { "docs/guide.md": GUIDE })
    await onMain({ "docs/other.md": `The the second page.\n` })
    const open = { branch, head: head! }
    const next = await night(`n2`, { "docs/other.md": `The second page.\n` }, open)
    expect(next).toMatchObject({ branch, files: [`docs/other.md`] })
    expect(await branches()).toEqual([branch, `main`])
    expect(await changed(branch)).toEqual([`docs/guide.md`, `docs/other.md`])
    expect(await at(branch, `docs/guide.md`)).toBe(GUIDE.trim())
  })
})

Deno.test(`where main and the open pull request changed the same place, main wins`, async () => {
  await withRig(async ({ night, onMain, at, changed }) => {
    const { head, branch } = await night(`n1`, {
      "docs/guide.md": GUIDE,
      "src/shop.ts": `// Opens the shop.\nexport const open = 9\n`,
    })
    await onMain({
      "docs/guide.md": `# Guide\n\nThe shop opens at ten.\n`,
      "src/shop.ts": null,
    })
    const next = await night(`n2`, {}, { branch, head: head! })
    expect(next).toMatchObject({ files: [], head: expect.any(String) })
    expect(await at(branch, `docs/guide.md`)).toBe(`# Guide\n\nThe shop opens at ten.`)
    expect(await changed(branch)).toEqual([])
  })
})

Deno.test(`a branch that holds anything but documentation is not pushed to`, async () => {
  await withRig(async ({ home, night, docs, edit, addCode }) => {
    const { branch } = await night(`n1`, { "docs/guide.md": GUIDE })
    const checkout = join(home, `code`, `shop`)
    const head = await addCode(branch)
    const copy = await docs.copy(`n2`, REPO, { branch, head }, ``)
    await edit(`n2`, { "docs/guide.md": `# Guide\n\nThe shop opens early.\n` })
    await expect(docs.publish(`n2`, REPO, copy.tree, { branch, head }))
      .rejects.toThrow(/not pushed: src\/shop\.ts/)
    expect(await git(checkout, `ls-remote`, `origin`, `refs/heads/${branch}`)).toContain(head)
  })
})

Deno.test(`a branch that moved while the run worked is not overwritten`, async () => {
  await withRig(async ({ night, docs, edit }) => {
    const { head, branch } = await night(`n1`, { "docs/guide.md": GUIDE })
    const open = { branch, head: head! }
    const copy = await docs.copy(`n2`, REPO, open, ``)
    await night(`n3`, { "src/shop.ts": `// Opens the shop.\nexport const open = 9\n` }, open)
    await edit(`n2`, { "docs/guide.md": `# Guide\n\nThe shop opens early.\n` })
    await expect(docs.publish(`n2`, REPO, copy.tree, open)).rejects.toThrow(/pushing/)
  })
})

Deno.test(`a pull request that merged while the run worked gets a new branch from main`, async () => {
  await withRig(async ({ night, onMain, docs, edit, changed, at }) => {
    const { head, branch } = await night(`n1`, { "docs/guide.md": GUIDE })
    const copy = await docs.copy(`n2`, REPO, { branch, head: head! }, ``)
    await onMain({ "docs/guide.md": GUIDE })
    await edit(`n2`, { "src/shop.ts": `// Opens the shop.\nexport const open = 9\n` })
    const done = await docs.publish(`n2`, REPO, copy.tree, null)
    expect(await changed(done.branch)).toEqual([`src/shop.ts`])
    expect(await at(done.branch, `docs/guide.md`)).toBe(GUIDE.trim())
  })
})

Deno.test(`a review gets the pull request's files and its scanned diff`, async () => {
  await withRig(async ({ night, docs, scanned }) => {
    const { head, branch } = await night(`n1`, { "docs/guide.md": GUIDE })
    const copy = await docs.copyForReview(`n2`, REPO, { branch, head: head! })
    expect(copy.tree).toBe(head)
    expect(await Deno.readTextFile(join(copy.dir, `docs/guide.md`))).toBe(GUIDE)
    const diff = await Deno.readTextFile(join(copy.dir, `.docs-run/changes.diff`))
    expect(diff).toContain(`-The the shop opens at nine.\n+The shop opens at nine.`)
    expect(scanned).toEqual([diff, diff])
  })
})

for (const reason of [`code`, `code after a no-op`, `protected document`, `failed scan`]) {
  Deno.test(`a review exports nothing for ${reason}`, async () => {
    await withRig(async ({ night, docs, addCode, onMain, refuseScan, refs }) => {
      const { branch, head } = await night(`n1`, { "docs/guide.md": GUIDE })
      const open = { branch, head: head! }
      if (reason.startsWith(`code`)) {
        open.head = await addCode(branch)
        if (reason === `code after a no-op`) expect((await night(`n2`, {}, open)).head).toBeNull()
      } else if (reason === `protected document`) {
        await onMain({ "AGENTS.md": `Follow docs/guide.md.\n` })
      } else refuseScan()
      await expect(docs.copyForReview(`n3`, REPO, open))
        .rejects.toThrow(/changes code|agents follow|secret scan/)
      await expect(Deno.stat(copyDir(`n3`, REPO))).rejects.toThrow(Deno.errors.NotFound)
      expect(await refs()).toBe(``)
    })
  })
}

Deno.test(`a pull request on a branch of another name is never touched`, async () => {
  await withRig(async ({ docs, first }) => {
    const open = { branch: `feat/mine`, head: first }
    await expect((async () => await docs.copy(`n1`, REPO, open, ``))())
      .rejects.toThrow(/someone else/)
  })
})

Deno.test(`a checkout counts as the repository's own only when its origin is that GitHub repository`, async () => {
  const origin = (stdout: string, success = true): ScratchRun => () =>
    Promise.resolve({ success, code: success ? 0 : 1, stdout: `${stdout}\n`, stderr: `` })
  const own = [
    `git@github.com:acme/shop.git`,
    `git@github.com:Acme/Shop`,
    `https://github.com/acme/shop.git`,
    `ssh://git@github.com/acme/shop`,
  ]
  for (const url of own) expect([url, await hasOwnOrigin(origin(url), REPO)]).toEqual([url, true])
  const foreign = [
    `git@github.com:other/shop.git`,
    `https://github.com/acme/shop-two`,
    `git@elsewhere.example:acme/shop.git`,
    `https://github.com.example/acme/shop`,
    `/srv/acme/shop`,
    `git@github.com:acme/shop.git\ngit@github.com:other/shop.git`,
    ``,
  ]
  for (const url of foreign) {
    expect([url, await hasOwnOrigin(origin(url), REPO)]).toEqual([url, false])
  }
  expect(await hasOwnOrigin(origin(`git@github.com:acme/shop.git`, false), REPO)).toBeNull()
  expect(await hasOwnOrigin(() => Promise.reject(new Error(`no git`)), REPO)).toBeNull()
})

Deno.test(`a project's repository is the one its checkout names, under its new name after a rename`, async () => {
  const origin = (fetch: string, push = fetch): ScratchRun => (argv) =>
    Promise.resolve({
      success: true,
      code: 0,
      stdout: `${argv.includes(`--push`) ? push : fetch}\n`,
      stderr: ``,
    })
  const shop = `git@github.com:acme/shop.git`
  const cases: [ScratchRun, string | null][] = [
    [origin(shop), `acme/shop`],
    [origin(`https://github.com/Acme/new.shop`), `acme/new.shop`],
    [origin(`ssh://git@github.com/acme/store.git`), `acme/store`],
    [origin(`git@github.com:other/shop.git`), null],
    [origin(`git@elsewhere.example:acme/shop.git`), null],
    [origin(`https://github.com/acme/shop/extra`), null],
    [origin(`/srv/acme/shop`), null],
    [origin(shop, `git@github.com:other/shop.git`), null],
    // Its work stops at the origin check, so the owner hears of it.
    [() => Promise.reject(new Error(`no git`)), `acme/shop`],
  ]
  for (const [at, [run, repo]] of cases.entries()) {
    expect([at, await docsRepo(run, `shop`)]).toEqual([at, repo])
  }
})

Deno.test(`nothing is copied or pushed while the origin is another repository or cannot be read`, async () => {
  const other = `git@github.com:other/shop.git`
  for (const wrong of [{ fetch: other }, { push: other }, { readable: false }]) {
    await withRig(async ({ docs, edit, origin, branches }) => {
      const copy = await docs.copy(`n1`, REPO, null, ``)
      await edit(`n1`, { "docs/guide.md": GUIDE })
      Object.assign(origin, wrong)
      await expect(docs.publish(`n1`, REPO, copy.tree, null)).rejects.toThrow(/origin/)
      await expect(docs.copy(`n2`, REPO, null, ``)).rejects.toThrow(/origin/)
      expect(await branches()).toEqual([`main`])
    })
  }
})

Deno.test(`nothing is pushed when only the worktree's own git settings name another repository`, async () => {
  await withRig(async ({ docs, edit, origin, branches }) => {
    const copy = await docs.copy(`n1`, REPO, null, ``)
    await edit(`n1`, { "docs/guide.md": GUIDE })
    // Settings may change while the last word is asked for, so the check comes after it.
    const lastWord = () => {
      origin.pushInTree = `git@github.com:other/shop.git`
      return Promise.resolve()
    }
    await expect(docs.publish(`n1`, REPO, copy.tree, null, lastWord)).rejects.toThrow(/origin/)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`an instruction read failure stops the push`, async () => {
  await withRig(async ({ night, refuseGrep, branches }) => {
    refuseGrep()
    await expect(night(`n1`, { "docs/guide.md": GUIDE })).rejects.toThrow(/instructions/)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`instructions protect document names with percent-encoded dots and paths`, async () => {
  await withRig(async ({ night, onMain, branches }) => {
    await onMain({
      "AGENTS.md": `Read docs/guide%2Emd, docs%2Fother%2emd and docs/page.%6D%64.`,
      "docs/page.md": `Old`,
      "docs/other.md": `Old`,
    })
    const done = await night(`n1`, {
      "docs/guide.md": GUIDE,
      "docs/other.md": `New`,
      "docs/page.md": `New`,
    })
    expect(done.files).toEqual([])
    expect(done.leftOut).toHaveLength(3)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`a document that main tells agents to follow is left out, and never pushed`, async () => {
  await withRig(async ({ home, night, onMain, docs, at }) => {
    await onMain({
      "docs/steps.md": `The the steps.\n`,
      "docs/own.md": `The the page.\n`,
      "docs/a-b.md": `The the names.\n`,
      "AGENTS.md": `Follow [the steps](docs/steps.md) and [the names](docs/a%2Db.md).\n`,
      "README.md": `See docs/own.md.\n`,
    })
    const done = await night(`n1`, {
      "docs/steps.md": `The steps.\n`,
      "docs/a-b.md": `The names.\n`,
      "docs/own.md": `The page.\n`,
    })
    expect(done.files).toEqual([`docs/own.md`])
    expect(done.leftOut).toEqual([
      expect.stringMatching(/^docs\/a-b\.md .*agents/),
      expect.stringMatching(/^docs\/steps\.md .*agents/),
    ])
    expect(await at(done.branch, `docs/steps.md`)).toBe(`The the steps.`)

    const checkout = join(home, `code`, `shop`)
    await git(checkout, `fetch`, `-q`, `origin`, done.branch)
    await git(checkout, `checkout`, `-q`, `--detach`, `FETCH_HEAD`)
    await Deno.writeTextFile(join(checkout, `docs/steps.md`), `Other steps.\n`)
    await git(checkout, `commit`, `-q`, `-a`, `-m`, `steps`)
    await git(checkout, `push`, `-q`, `origin`, `HEAD:${done.branch}`)
    const open = { branch: done.branch, head: await git(checkout, `rev-parse`, `HEAD`) }
    const copy = await docs.copy(`n2`, REPO, open, ``)
    await Deno.writeTextFile(join(copy.dir, `docs/own.md`), `A page.\n`)
    await expect(docs.publish(`n2`, REPO, copy.tree, open))
      .rejects.toThrow(/not pushed: docs\/steps\.md/)
  })
})

Deno.test(`the last word before the push can still stop it, and is not asked without one`, async () => {
  await withRig(async ({ docs, edit, branches }) => {
    let asked = 0
    const stop = () => (asked++, Promise.reject(new Error(`merged meanwhile`)))
    const copy = await docs.copy(`n1`, REPO, null, ``)
    expect((await docs.publish(`n1`, REPO, copy.tree, null, stop)).head).toBeNull()
    expect(asked).toBe(0)
    await edit(`n1`, { "docs/guide.md": GUIDE })
    await expect(docs.publish(`n1`, REPO, copy.tree, null, stop))
      .rejects.toThrow(/merged meanwhile/)
    expect(asked).toBe(1)
    expect(await branches()).toEqual([`main`])
  })
})

Deno.test(`a copy counts as work of its repository, so its account and limits hold`, () => {
  expect(codeProject(null, copyDir(`n1`, REPO))).toBe(`shop`)
})
