import { expect } from "@std/expect"
import { dirname, fromFileUrl, join } from "@std/path"
import {
  affectedBy,
  affectedSince,
  neededSteps,
  stepsFor,
  type Target,
  tiersFor,
} from "./affected.ts"
import { type Git, gitAt } from "./git-at.ts"

const ALL: Target[] = [`api`, `spa`, `admin`, `mpa`, `engine`]

/** One path of each table row's kind, and what a change to it affects. */
const ROWS: [string, Target[]][] = [
  [`apps/api/+main.ts`, [`api`]],
  [`apps/worker/+main.ts`, [`api`]],
  [`apps/healthcheck.ts`, [`api`, `mpa`]],
  [`apps/spa/src/main.tsx`, [`spa`]],
  [`apps/admin/src/main.tsx`, [`admin`]],
  [`apps/mpa/main.ts`, [`mpa`]],
  [`apps/mpa/post-figures.tsx`, [`admin`, `mpa`]],
  [`apps/mpa/components/post-figure.tsx`, [`admin`, `mpa`]],
  [`apps/mpa/islands/post/HostingCost.tsx`, [`admin`, `mpa`]],
  [`libs/domain/engine/machine-names.ts`, ALL],
  [`libs/platform/i18n.ts`, [`api`, `spa`, `admin`, `mpa`]],
  [`libs/ui/brand.css`, [`api`, `spa`, `admin`, `mpa`]],
  [`libs/server/db/host-sql.ts`, [`api`, `engine`]],
  [`libs/server/engine-mirror/x.ts`, [`engine`]],
  [`libs/server/engine-projects/x.ts`, [`engine`]],
  [`libs/server/blog/seed-posts/x.md`, [`api`, `mpa`]],
  [`i18n/app/x.ts`, ALL],
  [`i18n/errors/x.ts`, ALL],
  [`i18n/mail/x.ts`, [`api`, `engine`]],
  [`i18n/admin/x.ts`, [`api`, `spa`, `admin`, `mpa`]],
  [`i18n/site/x.ts`, [`spa`, `admin`, `mpa`]],
  [`media/demo/x.mp4`, [`mpa`]],
  [`infra/scripts/engine-tick.ts`, [`engine`]],
  [`infra/systemd/x.service`, [`engine`]],
  [`infra/scripts/db-migrate.ts`, [`api`]],
  [`infra/scripts/migration-run.ts`, [`api`]],
  [`infra/scripts/seed-data.ts`, [`api`]],
  [`docs/handoff.md`, []],
  [`docs/deploy.md`, [`mpa`]],
  [`docs/certificates.md`, [`mpa`]],
  [`docs/operator-access.md`, [`mpa`]],
  [`docs/releases.md`, [`mpa`]],
  [`docs/backups.md`, [`mpa`]],
  [`docs/restore.md`, [`mpa`]],
  [`docs/settings.md`, [`mpa`]],
  [`docs/api-errors.md`, [`mpa`]],
  [`docs/security-headers.md`, [`mpa`]],
  [`docs/start-with-issuemill.md`, [`mpa`]],
  [`tests/layer-boundary.test.ts`, []],
  [`e2e/notes.e2e.ts`, []],
  [`infra/scripts/test.ts`, []],
]

Deno.test(`no changed path affects nothing`, () => {
  expect(affectedBy([])).toEqual(new Set())
})

for (const [path, targets] of ROWS) {
  Deno.test(`${path} affects ${targets.join(`, `) || `nothing`}`, () => {
    expect(affectedBy([path])).toEqual(new Set(targets))
  })
}

for (const path of [`infra/scripts/enginex.ts`, `apps/apiary/x.ts`]) {
  Deno.test(`${path} only looks like a known prefix, so it affects everything`, () => {
    expect(affectedBy([path])).toEqual(new Set(ALL))
  })
}

Deno.test(`paths of different targets affect the union of them`, () => {
  expect(affectedBy([`apps/spa/src/main.tsx`, `infra/systemd/x.service`]))
    .toEqual(new Set([`spa`, `engine`]))
})

Deno.test(`one unknown path beside a known one affects everything`, () => {
  expect(affectedBy([`apps/spa/src/main.tsx`, `new-folder/x.ts`])).toEqual(new Set(ALL))
})

for (
  const path of [
    `libs/domain/notes/deno.json`,
    `apps/spa/deno.jsonc`,
    `deno.jsonc`,
    `deno.lock`,
    `Dockerfile.base`,
    `.dockerignore`,
    `.woodpecker/ci.yml`,
    `infra/compose/compose.prod.yml`,
    `infra/scripts/deploy.ts`,
    `package.json`,
    `infra/scripts/affected.ts`,
  ]
) {
  Deno.test(`a change to ${path} affects everything`, () => {
    expect(affectedBy([path])).toEqual(new Set(ALL))
  })
}

interface Repository {
  git: Git
  write(path: string, text?: string): Promise<void>
  /** Commits the whole tree and answers the commit's sha. */
  commit(): Promise<string>
  dir: string
}

/** Runs `run` in a temporary git repository that is removed afterwards. */
async function inRepository(run: (repository: Repository) => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir()
  try {
    const git = gitAt(dir)
    await git([`init`, `-q`])
    await run({
      dir,
      git,
      async write(path, text = path) {
        await Deno.mkdir(dirname(join(dir, path)), { recursive: true })
        await Deno.writeTextFile(join(dir, path), text)
      },
      async commit() {
        await git([`add`, `-A`])
        await git([
          ...[`-c`, `user.name=Fixture`, `-c`, `user.email=test@example.com`],
          ...[`-c`, `commit.gpgSign=false`, `commit`, `-q`, `--allow-empty`, `-m`, `change`],
        ])
        return (await git([`rev-parse`, `HEAD`])).trim()
      },
    })
  } finally {
    await Deno.remove(dir, { recursive: true })
  }
}

for (
  const [name, base] of [
    [`a missing`, undefined],
    [`an empty`, ``],
    [`an unknown`, `0123456789012345678901234567890123456789`],
    [`an option-like`, `--all`],
  ] as const
) {
  Deno.test(`${name} base affects everything and says why`, () =>
    inRepository(async ({ git, write, commit }) => {
      await write(`docs/handoff.md`)
      await commit()
      const calls: string[][] = []
      const result = await affectedSince(base, (args) => {
        calls.push(args)
        return git(args)
      })
      expect(result.targets).toEqual(new Set(ALL))
      expect(result.reason).toContain(`base`)
      // git reads an argument after --end-of-options as a revision, never as an option.
      for (const args of calls) {
        const at = args.findIndex((arg) => base && arg.startsWith(base))
        if (at >= 0) expect(args.slice(0, at)).toContain(`--end-of-options`)
      }
    }))
}

Deno.test(`a base that is not an ancestor of HEAD affects everything and says why`, () =>
  inRepository(async ({ git, write, commit }) => {
    await write(`docs/a.md`)
    const root = await commit()
    await write(`docs/b.md`)
    const side = await commit()
    await git([`checkout`, `-q`, root])
    await write(`docs/c.md`)
    await commit()
    const result = await affectedSince(side, git)
    expect(result.targets).toEqual(new Set(ALL))
    expect(result.reason).toContain(`ancestor`)
  }))

Deno.test(`a base equal to HEAD affects nothing`, () =>
  inRepository(async ({ git, write, commit }) => {
    await write(`apps/spa/x.ts`)
    const head = await commit()
    expect(await affectedSince(head, git)).toEqual({ targets: new Set() })
  }))

Deno.test(`a deleted file affects its target`, () =>
  inRepository(async ({ dir, git, write, commit }) => {
    await write(`apps/admin/x.ts`)
    const base = await commit()
    await Deno.remove(join(dir, `apps/admin/x.ts`))
    await commit()
    expect((await affectedSince(base, git)).targets).toEqual(new Set([`admin`]))
  }))

Deno.test(`a file renamed between two targets affects both`, () =>
  inRepository(async ({ dir, git, write, commit }) => {
    await write(`apps/admin/x.ts`)
    await write(`apps/spa/keep.ts`)
    const base = await commit()
    await Deno.rename(join(dir, `apps/admin/x.ts`), join(dir, `apps/spa/x.ts`))
    await commit()
    expect((await affectedSince(base, git)).targets).toEqual(new Set([`admin`, `spa`]))
  }))

for (const name of [`a b.ts`, `a"b.ts`, `ü.ts`]) {
  Deno.test(`the changed file ${name} is mapped to its target`, () =>
    inRepository(async ({ git, write, commit }) => {
      const base = await commit()
      await write(`apps/spa/${name}`)
      await commit()
      expect(await affectedSince(base, git)).toEqual({ targets: new Set([`spa`]) })
    }))
}

Deno.test(`a git diff that fails affects everything and says why`, () =>
  inRepository(async ({ git, commit }) => {
    const base = await commit()
    const result = await affectedSince(base, (args) => {
      if (args[0] === `diff`) return Promise.reject(new Error(`disk on fire`))
      return git(args)
    })
    expect(result.targets).toEqual(new Set(ALL))
    expect(result.reason).toContain(`disk on fire`)
  }))

/** Runs the task itself, so it has no more than the permissions the task grants. */
async function task(...args: string[]) {
  const { code, stdout, stderr } = await new Deno.Command(Deno.execPath(), {
    args: [`task`, `-q`, `affected`, ...args],
    cwd: fromFileUrl(new URL(`../../`, import.meta.url)),
  }).output()
  const decoder = new TextDecoder()
  return { code, stdout: decoder.decode(stdout), stderr: decoder.decode(stderr) }
}

Deno.test(`the task prints every target in order and why, without a base`, async () => {
  const { code, stdout, stderr } = await task()
  expect(stdout).toBe(`api\nspa\nadmin\nmpa\nengine\n`)
  expect(stderr).toContain(`--base <commit>`)
  expect(code).toBe(0)
})

Deno.test(`the task prints nothing when the base is HEAD`, async () => {
  expect(await task(`--base`, `HEAD`)).toEqual({ code: 0, stdout: ``, stderr: `` })
})

const ALWAYS = [`check`, `secrets`, `integration`]
const EVERY_STEP = [
  ...ALWAYS,
  `runtimes`,
  `image-api`,
  `image-spa-prod`,
  `image-admin-prod`,
  `image-mpa-prod`,
  `browser`,
  `lighthouse`,
  `e2e-full`,
  `ready`,
]

const EVERY_TIER = [`issuemill`, `core`, `seed-hidden`]
const LIMITS_PAGE = `apps/spa/src/views/LimitsView.tsx`

/** A changed path and the steps it needs beside the ones that always run. */
const STEP_ROWS: [string, string[]][] = [
  [`infra/scripts/engine-update.ts`, []],
  [`docs/handoff.md`, []],
  [`tests/x.test.ts`, []],
  [`tests/runtimes/check.ts`, [`runtimes`]],
  [`tests/stack-database.ts`, [`runtimes`, `browser`, `e2e-full`, `ready`]],
  [`apps/api/x.ts`, [`runtimes`, `image-api`, `browser`, `e2e-full`, `ready`]],
  [`apps/spa/x.ts`, [`image-spa-prod`, `browser`, `e2e-full`, `ready`]],
  [`apps/admin/x.ts`, [`image-admin-prod`, `e2e-full`, `ready`]],
  [`apps/mpa/x.ts`, [`runtimes`, `image-mpa-prod`, `browser`, `lighthouse`, `ready`]],
  [`e2e/x.e2e.ts`, [`browser`, `e2e-full`, `ready`]],
]

for (const [path, extra] of STEP_ROWS) {
  Deno.test(`a change to ${path} needs ${extra.join(`, `) || `only the steps that always run`}`, () => {
    expect(stepsFor([path])).toEqual(new Set([...ALWAYS, ...extra]))
  })
}

for (
  const path of [
    `.woodpecker/ci.yml`,
    `infra/scripts/affected.ts`,
    `deno.lock`,
    `deno.jsonc`,
    `new-folder/x.ts`,
  ]
) {
  Deno.test(`a change to ${path} needs every step`, () => {
    expect(stepsFor([path])).toEqual(new Set(EVERY_STEP))
  })
}

Deno.test(`the needed steps are those of the changes from the base to the named head`, () =>
  inRepository(async ({ git, write, commit }) => {
    const base = await commit()
    await write(`infra/scripts/engine-x.ts`)
    const head = await commit()
    await write(`apps/spa/x.ts`)
    await commit()
    const needed = await neededSteps(base, git, head)
    expect(needed.steps).toEqual(new Set(ALWAYS))
    expect(needed.reason).toBeUndefined()
    expect((await affectedSince(base, git, head)).targets).toEqual(new Set([`engine`]))
    expect((await neededSteps(base, git)).steps.has(`browser`)).toBe(true)
  }))

Deno.test(`a base that cannot be used needs every step and says why`, () =>
  inRepository(async ({ git, commit }) => {
    await commit()
    for (const base of [undefined, ``, `--all`]) {
      const needed = await neededSteps(base, git)
      expect(needed.steps).toEqual(new Set(EVERY_STEP))
      expect(needed.tiers).toEqual(new Set(EVERY_TIER))
      expect(needed.reason).toContain(`base`)
    }
  }))

for (
  const paths of [
    [LIMITS_PAGE, `libs/ui/limits-screen.tsx`, `libs/ui/limits-screen.test.tsx`],
    [`e2e/limits.e2e.ts`, `e2e/sessions.e2e.ts`],
    [LIMITS_PAGE, `docs/handoff.md`, `infra/scripts/engine-update.ts`, `apps/mpa/x.ts`],
  ]
) {
  Deno.test(`#3409 a change to ${paths.join(`, `)} leaves out the hidden pages' specs`, () => {
    expect(tiersFor(paths)).toEqual(new Set([`issuemill`, `core`]))
  })
}

for (
  const path of [
    `new-folder/x.ts`,
    `.woodpecker/e2e-nightly.yml`,
    `infra/scripts/e2e-local-plan.ts`,
    `apps/spa/src/views/AppShell.tsx`,
    `apps/spa/src/views/NotesView.tsx`,
    `apps/spa/src/views/NewView.tsx`,
    `apps/admin/src/app.tsx`,
    `apps/api/x.ts`,
    `i18n/app/en.ts`,
    `e2e/notes.e2e.ts`,
    `e2e/new.e2e.ts`,
    `e2e/fixtures/app.ts`,
    `tests/stack-database.ts`,
  ]
) {
  Deno.test(`#3409 a change to ${path} beside an engine page needs every spec`, () => {
    expect(tiersFor([LIMITS_PAGE, path])).toEqual(new Set(EVERY_TIER))
  })
}
